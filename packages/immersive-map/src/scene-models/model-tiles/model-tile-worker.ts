// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/// <reference lib="webworker" />

/**
 * The model tile worker, the Swift `ModelTileSource` and the decoding half
 * of `ModelTileStore`'s load: a tile comes from the disk cache, or from its
 * source and is then kept on disk, and is decoded and checked in the
 * worker's own Wasm (crates/model-wasm, the port of `ModelTileFormat`).
 * What goes back is the tile as the GPU takes it: its vertex and index
 * blocks and, for a tile that has one, its texture, the ASTC blocks as
 * stored, or decoded to RGBA8 on a GPU without ASTC, each transferred.
 *
 * Where a tile comes from and when its copy on disk still serves is the
 * versioned tiles' own rule (`VersionedTileSource`): tiles by address are
 * files a CDN keeps close to whoever asks, and an archive is a PMTiles file
 * like the map's, read by the same client: the header and the directory
 * once, then one range request per tile. A tile the directory does not list
 * costs no request, which matters here because most of the map has no
 * models.
 *
 * The disk cache (IndexedDB) is a database of its own, under the source's
 * identity, with its own quota. A tile on disk whose bytes do not decode is
 * dropped, so the next request asks the source again.
 *
 * When the source may have changed (`refresh`), what the worker knows of it
 * is forgotten, the archive's directory and the tiles it has asked for, and
 * the disk cache stays: a tile on it is asked for by its ETag.
 */

import init, { Archive, decodeModelTile, LocateKind } from "../../wasm/model_wasm/model_wasm.js";
import { type ArchiveModule, PMTilesArchiveClient } from "../../tile/loading/archive-client.ts";
import type { LocalTile } from "../../tile/loading/local-tiles.ts";
import { TileAddressClient } from "../../tile/loading/tile-address-client.ts";
import { clearPreparedTileDatabase, openPreparedTileDatabase, PreparedTileDiskCache } from "../../tile/loading/prepared-tile-cache.ts";
import { type HeldVersionedTile, type HeldVersionedTileOutcome, VersionedTileSource, versionedTileFailure } from "../../tile/loading/versioned/versioned-tile-source.ts";
import type { Tile } from "../../tile/tile.ts";
import { type FromModelTileWorker, type ModelTileMeta, modelTileDatabaseName, type ModelTileWorkerConfig, type ToModelTileWorker } from "./model-tile-worker-protocol.ts";
import { modelTileZooms } from "./model-tile-zooms.ts";

declare const self: DedicatedWorkerGlobalScope;

interface State {
  readonly source: VersionedTileSource<null>;
  readonly textureMode: 0 | 1;
  /** The database of the disk cache, `undefined` for none. */
  readonly db: IDBDatabase | undefined;
}

let state: Promise<State> | undefined;

function post(message: FromModelTileWorker, transfer: Transferable[] = []): void {
  self.postMessage(message, transfer);
}

async function initialize(config: ModelTileWorkerConfig): Promise<State> {
  await init({ module_or_path: new URL("../../wasm/model_wasm/model_wasm_bg.wasm", import.meta.url) });
  let db: IDBDatabase | undefined;
  if (config.diskCacheSizeInBytes > 0) {
    try {
      if (config.clearsDiskCache) await clearPreparedTileDatabase(modelTileDatabaseName);
      db = await openPreparedTileDatabase(modelTileDatabaseName);
    } catch {
      // The cache is an optimisation: without it every tile comes from its source.
      db = undefined;
    }
  }
  post({ type: "ready" });
  return { source: makeSource(config, db, false), textureMode: config.textureMode === "astc" ? 0 : 1, db };
}

/** The tiles' source, knowing nothing yet of what it holds. `revalidates` asks it past the browser's HTTP cache. */
function makeSource(config: ModelTileWorkerConfig, db: IDBDatabase | undefined, revalidates: boolean): VersionedTileSource<null> {
  // No time to live: an entry goes by the quota, or when its source has another upload.
  const cache = db === undefined ? undefined : new PreparedTileDiskCache<null>(db, config.identity, { byteQuota: config.diskCacheSizeInBytes, timeToLive: Infinity });
  const module: ArchiveModule = { Archive, LocateKind, tileId: (z, x, y) => Archive.tileId(z, x, y) };
  const origin =
    "archiveURL" in config.source
      ? { archive: new PMTilesArchiveClient(module, config.source.archiveURL, config.requestHeaders) }
      : { addresses: new TileAddressClient(config.source.addresses, config.requestHeaders, revalidates), hasZoom: (zoom: number) => zoom >= modelTileZooms.coarsest && zoom <= modelTileZooms.deepest };
  return new VersionedTileSource(origin, cache);
}

async function load(id: number, tile: Tile, held: HeldVersionedTile | undefined, local: LocalTile | undefined): Promise<void> {
  // The source as it is now: a refresh puts another in its place for the loads after it.
  const { source, textureMode } = await state!;
  if (local !== undefined) {
    if (local.bytes.byteLength === 0) post({ type: "missing", id });
    // Not kept on disk, nor a copy there dropped for it: it is not the source's.
    else decode(id, tile, local.bytes, local.tag, textureMode, true);
    return;
  }
  let found: HeldVersionedTileOutcome<null>;
  try {
    found = await source.tile(tile, held);
  } catch (error) {
    post({ type: "failed", id, kind: "unavailable", ...versionedTileFailure(error) });
    return;
  }
  if (found.kind === "missing") {
    post({ type: "missing", id });
    return;
  }
  if (found.kind === "zoomMissing") {
    post({ type: "zoom-missing", id });
    return;
  }
  if (found.kind === "unchanged") {
    post({ type: "unchanged", id });
    return;
  }
  // Kept as it came: a tile that does not decode is dropped below.
  if (found.kind === "fresh") void source.keep(tile, { arena: found.bytes.slice().buffer, meta: null, sourceETag: found.sourceETag });
  const bytes = found.kind === "fresh" ? found.bytes : new Uint8Array(found.entry.arena);
  const sourceETag = (found.kind === "fresh" ? found.sourceETag : found.entry.sourceETag) || undefined;
  // The bytes may be a cached file gone bad: without it the next request asks the source again.
  if (!decode(id, tile, bytes, sourceETag, textureMode, found.kind === "fresh" || found.isConfirmed !== false)) await source.discard(tile);
}

/** The tile's bytes decoded and sent back, or word that they cannot be: `false`. */
function decode(id: number, tile: Tile, bytes: Uint8Array, sourceETag: string | undefined, textureMode: 0 | 1, isConfirmed: boolean): boolean {
  const start = performance.now();
  let decoded: ReturnType<typeof decodeModelTile>;
  try {
    decoded = decodeModelTile(bytes, tile.z, tile.x, tile.y, textureMode);
  } catch (error) {
    post({ type: "failed", id, kind: "unreadable", reason: error instanceof Error ? error.message : String(error) });
    return false;
  }
  try {
    const meta = JSON.parse(decoded.meta) as ModelTileMeta;
    const vertices = decoded.takeVertices() as Uint8Array<ArrayBuffer>;
    const indices = decoded.takeIndices() as Uint8Array<ArrayBuffer>;
    const texture = decoded.takeTexture() as Uint8Array<ArrayBuffer> | undefined;
    const decodeMilliseconds = performance.now() - start;
    post({ type: "tile", id, tile: { meta, sourceETag, vertices, indices, texture }, decodeMilliseconds, isConfirmed }, texture === undefined ? [vertices.buffer, indices.buffer] : [vertices.buffer, indices.buffer, texture.buffer]);
    return true;
  } finally {
    decoded.free();
  }
}

self.onmessage = (event: MessageEvent<ToModelTileWorker>) => {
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
      load(message.id, message.tile, message.held, message.local).catch((error: unknown) => post({ type: "failed", id: message.id, kind: "unavailable", reason: String(error) }));
      break;
  }
};
