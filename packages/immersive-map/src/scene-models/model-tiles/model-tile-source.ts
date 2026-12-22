// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * Where model tiles come from, the main thread's side of the model tile
 * worker (`model-tile-worker.ts`, the Swift `ModelTileSource`): a tile is
 * requested apart from the map's own tiles, by a worker of its own with its
 * own client, its own Wasm and its own disk cache. What comes back
 * is the tile decoded and checked, ready for the GPU, `unchanged` for a tile
 * held that is still the source's, `missing` for a
 * tile the source does not hold, or `zoomMissing` for a tile of a zoom the
 * source holds none of. A failure is a `VersionedTileLoadFailure`.
 */

import type { ImmersiveMapSettings } from "../../configuration/immersive-map-settings.ts";
import type { LocalTile } from "../../tile/loading/local-tiles.ts";
import { type HeldVersionedTile, versionedTileSourceIdentity } from "../../tile/loading/versioned/versioned-tile-source.ts";
import { VersionedTileLoadFailure } from "../../tile/loading/versioned/versioned-tile-store.ts";
import type { Tile } from "../../tile/tile.ts";
import { workerFailure } from "../../worker/worker-failure.ts";
import type { DecodedModelTile, FromModelTileWorker, ModelTileTextureMode, ModelTileWorkerConfig, ToModelTileWorker } from "./model-tile-worker-protocol.ts";

type Answer = { readonly kind: "tile"; readonly tile: DecodedModelTile; readonly decodeMilliseconds: number; readonly isConfirmed: boolean } | { readonly kind: "unchanged" } | { readonly kind: "missing" } | { readonly kind: "zoomMissing" };

/**
 * What the worker reads the settings' model tiles by, the archive before the
 * addresses, `undefined` for a map without a source of them. A relative URL
 * is resolved against `page`.
 */
export function modelTileWorkerConfig(settings: ImmersiveMapSettings, page: string, textureMode: ModelTileTextureMode): ModelTileWorkerConfig | undefined {
  const { archiveURL, tileURLTemplate, requestHeaders, diskCacheSizeInBytes } = settings.data.modelArchive;
  const named = archiveURL ?? tileURLTemplate;
  if (named === null) return undefined;
  const { cache } = settings.tiles;
  const url = new URL(named, page).href;
  return {
    // An address is resolved once its tile is written in: a resolved template has its braces encoded.
    source: archiveURL !== null ? { archiveURL: url } : { addresses: { template: named, base: page, maximumZoom: Infinity } },
    requestHeaders: { ...requestHeaders },
    identity: versionedTileSourceIdentity(url, requestHeaders),
    diskCacheSizeInBytes: cache.preparedTileCacheEnabled ? diskCacheSizeInBytes : 0,
    clearsDiskCache: cache.clearDiskCachesOnLaunch,
    textureMode,
  };
}

/**
 * Names what the model tiles come from and how they are kept, the headers
 * aside: another value of it is another source, whose store starts over,
 * and other headers ask the same source again (`ModelTileSource.refresh`).
 */
export function modelTileSourceKey(config: ModelTileWorkerConfig | undefined): string {
  if (config === undefined) return "";
  const { requestHeaders: _headers, identity: _identity, ...source } = config;
  return JSON.stringify(source);
}

export class ModelTileSource {
  private readonly worker: Worker;
  private readonly pending = new Map<number, { resolve: (answer: Answer) => void; reject: (error: Error) => void }>();
  private nextId = 1;
  private failure: Error | undefined;
  private destroyed = false;

  constructor(config: ModelTileWorkerConfig) {
    this.worker = new Worker(new URL("./model-tile-worker.ts", import.meta.url), { type: "module", name: "model-tiles" });
    this.worker.addEventListener("message", (event: MessageEvent<FromModelTileWorker>) => this.receive(event.data));
    this.worker.addEventListener("error", (event) => this.fail(workerFailure("model tile worker", event)));
    this.post({ type: "init", config });
  }

  /** The loads from here on ask the source again, by the headers of `config`, which is of the same source (`modelTileSourceKey`). */
  refresh(config: ModelTileWorkerConfig): void {
    this.post({ type: "refresh", config });
  }

  /** The tile decoded, the app's own when it gave one (`local`), `unchanged` for one `held`, `missing`, or `zoomMissing` for a zoom the source holds no tiles of. Rejects with a `VersionedTileLoadFailure`. */
  load(tile: Tile, held?: HeldVersionedTile, local?: LocalTile): Promise<Answer> {
    if (this.failure !== undefined) return Promise.reject(new VersionedTileLoadFailure("unavailable", this.failure.message));
    const id = this.nextId++;
    return new Promise<Answer>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.post({ type: "load", id, tile, held, local });
    });
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.worker.terminate();
    this.fail(new Error("the model tile source was destroyed"));
  }

  private post(message: ToModelTileWorker): void {
    this.worker.postMessage(message);
  }

  private receive(message: FromModelTileWorker): void {
    switch (message.type) {
      case "ready":
        return;
      case "init-error":
        this.fail(new Error(`the model tile worker could not start: ${message.message}`));
        return;
      case "tile":
        this.settle(message.id)?.resolve({ kind: "tile", tile: message.tile, decodeMilliseconds: message.decodeMilliseconds, isConfirmed: message.isConfirmed });
        return;
      case "unchanged":
        this.settle(message.id)?.resolve({ kind: "unchanged" });
        return;
      case "missing":
        this.settle(message.id)?.resolve({ kind: "missing" });
        return;
      case "zoom-missing":
        this.settle(message.id)?.resolve({ kind: "zoomMissing" });
        return;
      case "failed":
        this.settle(message.id)?.reject(new VersionedTileLoadFailure(message.kind, message.reason, message.retryAfter));
        return;
    }
  }

  private settle(id: number): { resolve: (answer: Answer) => void; reject: (error: Error) => void } | undefined {
    const entry = this.pending.get(id);
    this.pending.delete(id);
    return entry;
  }

  /** Every load on its way fails, and every later one at once. */
  private fail(error: Error): void {
    this.failure = error;
    for (const entry of this.pending.values()) entry.reject(new VersionedTileLoadFailure("unavailable", error.message));
    this.pending.clear();
  }
}
