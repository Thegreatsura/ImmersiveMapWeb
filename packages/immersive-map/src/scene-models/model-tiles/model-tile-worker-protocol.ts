// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The messages between the main thread and the model tile worker
 * (`model-tile-worker.ts`). A decoded tile crosses as its blocks,
 * transferred, and its metadata as a plain object.
 */

import type { LocalTile } from "../../tile/loading/local-tiles.ts";
import type { TileAddresses } from "../../tile/loading/tile-address-client.ts";
import type { HeldVersionedTile } from "../../tile/loading/versioned/versioned-tile-source.ts";
import type { Tile } from "../../tile/tile.ts";

/** The database the model tiles are kept in, apart from the prepared map tiles' and their quota. */
export const modelTileDatabaseName = "immersive-map-model-tiles";

/** How the worker prepares a tile's textures: the ASTC blocks as stored, or decoded to RGBA8 for a GPU without `texture-compression-astc`. */
export type ModelTileTextureMode = "astc" | "rgba8";

export interface ModelTileWorkerConfig {
  /** The tiles by address, or the absolute URL of the archive they are read out of. */
  readonly source: { readonly addresses: TileAddresses } | { readonly archiveURL: string };
  readonly requestHeaders: Readonly<Record<string, string>>;
  /** Names the source on disk (`versionedTileSourceIdentity`). */
  readonly identity: string;
  /** The byte quota of the tiles kept on disk, 0 for none. */
  readonly diskCacheSizeInBytes: number;
  /** Clear the tiles kept on disk before the first load (`TileCacheSettings.clearDiskCachesOnLaunch`). */
  readonly clearsDiskCache: boolean;
  readonly textureMode: ModelTileTextureMode;
}

/** How a tile's blocks lie: version 6 of the format, or version 7 (`CompactTile` in the core), which has no texture and whose indices are 16 bits wide and count from their model's first vertex. */
export function isCompactModelTile(meta: Pick<ModelTileMeta, "texture">): boolean {
  return meta.texture === undefined;
}

/** One mip level of a decoded tile's texture: its size, how `writeTexture` reads it, and where its layer 0 starts (the layers of a level follow one another). */
export interface ModelTileTextureLevel {
  readonly width: number;
  readonly height: number;
  readonly bytesPerRow: number;
  readonly rowsPerImage: number;
  readonly layerByteCount: number;
  readonly byteOffset: number;
}

/** A decoded tile's texture array and how `writeTexture` reads it. */
export interface ModelTileTexture {
  readonly format: ModelTileTextureMode;
  readonly width: number;
  readonly height: number;
  readonly mipLevelCount: number;
  readonly layerCount: number;
  readonly blockEdge: number;
  readonly levels: readonly ModelTileTextureLevel[];
}

/** A decoded tile's metadata, as the model Wasm module's `DecodedModelTile.meta` writes it. */
export interface ModelTileMeta {
  readonly zoom: number;
  readonly x: number;
  readonly y: number;
  readonly vertexCount: number;
  readonly indexCount: number;
  readonly boundsMinimum: readonly [number, number, number];
  readonly boundsMaximum: readonly [number, number, number];
  /** The stored positions into tile space, column-major (`ModelTileContents.positionMatrix`). */
  readonly positionMatrix: readonly number[];
  /** `undefined` for a tile of version 7, whose vertices carry their colours. */
  readonly texture?: ModelTileTexture;
  readonly models: readonly {
    readonly id: string;
    /** What the model's indices count from, 0 without it. */
    readonly firstVertex?: number;
    readonly firstIndex: number;
    readonly indexCount: number;
    readonly boundsMinimum: readonly [number, number, number];
    readonly boundsMaximum: readonly [number, number, number];
    readonly latitude: number;
    readonly longitude: number;
    readonly altitudeMeters: number;
  }[];
}

/** A tile ready for the GPU: its metadata and its blocks. */
export interface DecodedModelTile {
  readonly meta: ModelTileMeta;
  /** The ETag it came with, what it is asked for again by (`HeldVersionedTile`), `undefined` when its source sent none. */
  readonly sourceETag: string | undefined;
  readonly vertices: Uint8Array<ArrayBuffer>;
  /** Whole words: 32-bit indices, or the 16-bit ones of a tile of version 7. */
  readonly indices: Uint8Array<ArrayBuffer>;
  /** `undefined` for a tile of version 7. */
  readonly texture: Uint8Array<ArrayBuffer> | undefined;
}

export type ToModelTileWorker =
  | { readonly type: "init"; readonly config: ModelTileWorkerConfig }
  /** The source may have changed: the loads after this ask it again, by the headers of this configuration. The source itself is the one the worker was started with. */
  | { readonly type: "refresh"; readonly config: ModelTileWorkerConfig }
  /** `held` for a tile on the GPU already, asked for again, and `local` for one the app gave, decoded in place of the source's. */
  | { readonly type: "load"; readonly id: number; readonly tile: Tile; readonly held?: HeldVersionedTile | undefined; readonly local?: LocalTile | undefined };

export type FromModelTileWorker =
  | { readonly type: "ready" }
  | { readonly type: "init-error"; readonly message: string }
  /** `isConfirmed` is false for a copy on disk the source could not be asked about. */
  | { readonly type: "tile"; readonly id: number; readonly tile: DecodedModelTile; readonly decodeMilliseconds: number; readonly isConfirmed: boolean }
  /** The tile held is still the source's. */
  | { readonly type: "unchanged"; readonly id: number }
  | { readonly type: "missing"; readonly id: number }
  /** The source holds no tiles of the tile's zoom at all. */
  | { readonly type: "zoom-missing"; readonly id: number }
  | { readonly type: "failed"; readonly id: number; readonly kind: "unreadable" | "unavailable"; readonly reason: string; readonly retryAfter?: number | undefined };
