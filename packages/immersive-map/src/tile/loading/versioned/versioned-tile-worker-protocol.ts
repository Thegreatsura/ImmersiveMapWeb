// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * What a layer of versioned tiles (the road tiles) and its
 * worker say to each other, and what the worker reads its tiles by. The
 * layers differ in what a decoded tile is and in nothing else here.
 */

import type { LocalTile } from "../local-tiles.ts";
import type { TileAddresses } from "../tile-address-client.ts";
import type { Tile } from "../../tile.ts";
import { type HeldVersionedTile, versionedTileSourceIdentity } from "./versioned-tile-source.ts";

export interface VersionedTileWorkerConfig {
  /** The tiles by address, or the absolute URL of the archive they are read out of. */
  readonly source: { readonly addresses: TileAddresses } | { readonly archiveURL: string };
  readonly requestHeaders: Readonly<Record<string, string>>;
  /** Names the source on disk (`versionedTileSourceIdentity`). */
  readonly identity: string;
  /** The byte quota of the tiles kept on disk, 0 for none. */
  readonly diskCacheSizeInBytes: number;
  /** Clear the tiles kept on disk before the first load (`TileCacheSettings.clearDiskCachesOnLaunch`). */
  readonly clearsDiskCache: boolean;
}

/** What the settings say of a layer's tiles: where they are and how many bytes of them the disk keeps. */
export interface VersionedTileArchive {
  readonly archiveURL: string | null;
  readonly tileURLTemplate: string | null;
  readonly requestHeaders: Readonly<Record<string, string>>;
  readonly diskCacheSizeInBytes: number;
}

/**
 * What a worker reads a layer's tiles by, the archive before the addresses,
 * `undefined` for a layer without a source. A relative URL is resolved
 * against `page`.
 */
export function versionedTileWorkerConfig(archive: VersionedTileArchive, cache: { readonly preparedTileCacheEnabled: boolean; readonly clearDiskCachesOnLaunch: boolean }, page: string): VersionedTileWorkerConfig | undefined {
  const { archiveURL, tileURLTemplate, requestHeaders, diskCacheSizeInBytes } = archive;
  const named = archiveURL ?? tileURLTemplate;
  if (named === null) return undefined;
  const url = new URL(named, page).href;
  return {
    // An address is resolved once its tile is written in: a resolved template has its braces encoded.
    source: archiveURL !== null ? { archiveURL: url } : { addresses: { template: named, base: page, maximumZoom: Infinity } },
    requestHeaders: { ...requestHeaders },
    identity: versionedTileSourceIdentity(url, requestHeaders),
    diskCacheSizeInBytes: cache.preparedTileCacheEnabled ? diskCacheSizeInBytes : 0,
    clearsDiskCache: cache.clearDiskCachesOnLaunch,
  };
}

/**
 * Names what a layer's tiles come from and how they are kept, the headers
 * aside: another value of it is another source, whose store starts over,
 * and other headers ask the same source again
 * (`VersionedTileWorkerClient.refresh`).
 */
export function versionedTileSourceKey(config: VersionedTileWorkerConfig | undefined): string {
  if (config === undefined) return "";
  const { requestHeaders: _headers, identity: _identity, ...source } = config;
  return JSON.stringify(source);
}

export type ToVersionedTileWorker<Config extends VersionedTileWorkerConfig> =
  | { readonly type: "init"; readonly config: Config }
  /** The source may have changed: the loads after this ask it again, by the headers of this configuration. The source itself is the one the worker was started with. */
  | { readonly type: "refresh"; readonly config: Config }
  /** `held` for a tile on the GPU already, asked for again, and `local` for one the app gave, decoded in place of the source's. */
  | { readonly type: "load"; readonly id: number; readonly tile: Tile; readonly held?: HeldVersionedTile | undefined; readonly local?: LocalTile | undefined };

export type FromVersionedTileWorker<Decoded> =
  | { readonly type: "ready" }
  | { readonly type: "init-error"; readonly message: string }
  /** `isConfirmed` is false for a copy on disk the source could not be asked about. */
  | { readonly type: "tile"; readonly id: number; readonly tile: Decoded; readonly isConfirmed: boolean }
  /** The tile held is still the source's. */
  | { readonly type: "unchanged"; readonly id: number }
  | { readonly type: "missing"; readonly id: number }
  /** The source holds no tiles of the tile's zoom at all. */
  | { readonly type: "zoom-missing"; readonly id: number }
  | { readonly type: "failed"; readonly id: number; readonly kind: "unreadable" | "unavailable"; readonly reason: string; readonly retryAfter?: number | undefined };

/** What a load comes to: the tile decoded, `unchanged` for one held that is still the source's, `missing`, or `zoomMissing` for a zoom the source holds no tiles of. */
export type VersionedTileAnswer<Decoded> = { readonly kind: "tile"; readonly tile: Decoded; readonly isConfirmed: boolean } | { readonly kind: "unchanged" } | { readonly kind: "missing" } | { readonly kind: "zoomMissing" };
