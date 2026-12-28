// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/// <reference lib="webworker" />

/**
 * The worker's side of a layer of versioned tiles (the road
 * tiles): a tile comes from the disk cache, or from its source and is
 * then kept on disk, and is decoded and checked by the layer's own decoder.
 * What goes back is the tile as the GPU takes it, its blocks transferred.
 *
 * Where a tile comes from and when its copy on disk still serves is the
 * versioned tiles' own rule (`VersionedTileSource`): tiles by address are
 * files a CDN keeps close to whoever asks, and an archive is a PMTiles file
 * like the map's, read by the same client: the header and the directory
 * once, then one range request per tile. A tile the directory does not list
 * costs no request.
 *
 * The disk cache (IndexedDB) is a database of the layer's own, under the
 * source's identity, with its own quota. A tile whose bytes do not decode
 * (another version, a damaged file) is answered as unreadable and dropped
 * from the disk, so the next request asks the source again.
 *
 * When the source may have changed (`refresh`), what the worker knows of it
 * is forgotten, the archive's directory and the tiles it has asked for, and
 * the disk cache stays: a tile on it is asked for by its ETag.
 */

import { type ArchiveModule, PMTilesArchiveClient } from "../archive-client.ts";
import { clearPreparedTileDatabase, openPreparedTileDatabase, PreparedTileDiskCache } from "../prepared-tile-cache.ts";
import { TileAddressClient } from "../tile-address-client.ts";
import type { PyramidZooms } from "../../placement/pyramid-coverage.ts";
import type { Tile } from "../../tile.ts";
import { type HeldVersionedTileOutcome, VersionedTileSource, versionedTileFailure } from "./versioned-tile-source.ts";
import type { FromVersionedTileWorker, ToVersionedTileWorker, VersionedTileWorkerConfig } from "./versioned-tile-worker-protocol.ts";

declare const self: DedicatedWorkerGlobalScope;

export interface VersionedTileWorkerLayer<Config extends VersionedTileWorkerConfig, Decoded> {
  /** The database the layer's tiles are kept in, apart from the other tiles' and their quotas. */
  readonly databaseName: string;
  /** The zooms there are tiles at: tiles by address are asked for at no other. */
  readonly zooms: PyramidZooms;
  /** Loads the layer's Wasm, once, before the first tile. */
  readonly start: () => Promise<unknown>;
  /** The Wasm's reader of archives, read after `start`. */
  readonly archive: () => ArchiveModule;
  /**
   * A tile's bytes decoded and checked, under the configuration the worker
   * was started with, and the buffers of the result to transfer. Throws for
   * bytes that are no tile of the layer's.
   */
  readonly decode: (bytes: Uint8Array, tile: Tile, sourceETag: string | undefined, config: Config) => { readonly tile: Decoded; readonly transfer: Transferable[] };
}

interface State<Config> {
  readonly source: VersionedTileSource<null>;
  /** The configuration the worker was started with. */
  readonly config: Config;
  /** The database of the disk cache, `undefined` for none. */
  readonly db: IDBDatabase | undefined;
}

/** Answers the layer's main thread (`VersionedTileWorkerClient`) from this worker. */
export function serveVersionedTiles<Config extends VersionedTileWorkerConfig, Decoded>(layer: VersionedTileWorkerLayer<Config, Decoded>): void {
  let state: Promise<State<Config>> | undefined;

  const post = (message: FromVersionedTileWorker<Decoded>, transfer: Transferable[] = []): void => self.postMessage(message, transfer);

  /** The tiles' source, knowing nothing yet of what it holds. `revalidates` asks it past the browser's HTTP cache. */
  const makeSource = (config: Config, db: IDBDatabase | undefined, revalidates: boolean): VersionedTileSource<null> => {
    // No time to live: an entry goes by the quota, or when its source has another upload.
    const cache = db === undefined ? undefined : new PreparedTileDiskCache<null>(db, config.identity, { byteQuota: config.diskCacheSizeInBytes, timeToLive: Infinity });
    const origin =
      "archiveURL" in config.source
        ? { archive: new PMTilesArchiveClient(layer.archive(), config.source.archiveURL, config.requestHeaders) }
        : { addresses: new TileAddressClient(config.source.addresses, config.requestHeaders, revalidates), hasZoom: (zoom: number) => zoom >= layer.zooms.coarsest && zoom <= layer.zooms.deepest };
    return new VersionedTileSource(origin, cache);
  };

  const initialize = async (config: Config): Promise<State<Config>> => {
    await layer.start();
    let db: IDBDatabase | undefined;
    if (config.diskCacheSizeInBytes > 0) {
      try {
        if (config.clearsDiskCache) await clearPreparedTileDatabase(layer.databaseName);
        db = await openPreparedTileDatabase(layer.databaseName);
      } catch {
        // The cache is an optimisation: without it every tile comes from its source.
        db = undefined;
      }
    }
    post({ type: "ready" });
    return { source: makeSource(config, db, false), config, db };
  };

  /** The tile's bytes decoded and sent back, or word that they cannot be: `false`. */
  const decode = (id: number, tile: Tile, bytes: Uint8Array, sourceETag: string | undefined, config: Config, isConfirmed: boolean): boolean => {
    let decoded: ReturnType<typeof layer.decode>;
    try {
      decoded = layer.decode(bytes, tile, sourceETag, config);
    } catch (error) {
      post({ type: "failed", id, kind: "unreadable", reason: error instanceof Error ? error.message : String(error) });
      return false;
    }
    post({ type: "tile", id, tile: decoded.tile, isConfirmed }, decoded.transfer);
    return true;
  };

  const load = async ({ id, tile, held, local }: Extract<ToVersionedTileWorker<Config>, { type: "load" }>): Promise<void> => {
    // The source as it is now: a refresh puts another in its place for the loads after it.
    const { source, config } = await state!;
    if (local !== undefined) {
      if (local.bytes.byteLength === 0) post({ type: "missing", id });
      // Not kept on disk, nor a copy there dropped for it: it is not the source's.
      else decode(id, tile, local.bytes, local.tag, config, true);
      return;
    }
    let found: HeldVersionedTileOutcome<null>;
    try {
      found = await source.tile(tile, held);
    } catch (error) {
      post({ type: "failed", id, kind: "unavailable", ...versionedTileFailure(error) });
      return;
    }
    if (found.kind === "missing") return post({ type: "missing", id });
    if (found.kind === "zoomMissing") return post({ type: "zoom-missing", id });
    if (found.kind === "unchanged") return post({ type: "unchanged", id });
    // Kept as it came: a tile that does not decode is dropped below.
    if (found.kind === "fresh") void source.keep(tile, { arena: found.bytes.slice().buffer, meta: null, sourceETag: found.sourceETag });
    const bytes = found.kind === "fresh" ? found.bytes : new Uint8Array(found.entry.arena);
    const sourceETag = (found.kind === "fresh" ? found.sourceETag : found.entry.sourceETag) || undefined;
    // The bytes may be a cached file gone bad: without it the next request asks the source again.
    if (!decode(id, tile, bytes, sourceETag, config, found.kind === "fresh" || found.isConfirmed !== false)) await source.discard(tile);
  };

  self.onmessage = (event: MessageEvent<ToVersionedTileWorker<Config>>) => {
    const message = event.data;
    switch (message.type) {
      case "init":
        state = initialize(message.config);
        state.catch((error: unknown) => post({ type: "init-error", message: String(error) }));
        break;
      case "refresh": {
        const { config } = message;
        state = state?.then((s) => ({ ...s, source: makeSource(config, s.db, true) }));
        // A start that failed has been told already.
        state?.catch(() => undefined);
        break;
      }
      case "load":
        load(message).catch((error: unknown) => post({ type: "failed", id: message.id, kind: "unavailable", reason: String(error) }));
        break;
    }
  };
}

/** The buffers of a decoded tile's blocks, the ones it has. */
export function blockBuffers(blocks: readonly (Uint8Array<ArrayBuffer> | undefined)[]): ArrayBuffer[] {
  return blocks.flatMap((block) => (block === undefined ? [] : [block.buffer]));
}
