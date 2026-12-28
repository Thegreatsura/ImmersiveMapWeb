// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The main thread's side of a layer's tile worker
 * (`serveVersionedTiles`): a tile is requested apart from the map's own
 * tiles, by a worker of the layer's own with its own client, its own Wasm
 * and its own disk cache. What comes back is the tile decoded and checked,
 * ready for the GPU, or why there is none (`VersionedTileAnswer`). A
 * failure is a `VersionedTileLoadFailure`.
 */

import type { LocalTile } from "../local-tiles.ts";
import type { Tile } from "../../tile.ts";
import { workerFailure } from "../../../worker/worker-failure.ts";
import type { HeldVersionedTile } from "./versioned-tile-source.ts";
import { VersionedTileLoadFailure } from "./versioned-tile-store.ts";
import type { FromVersionedTileWorker, ToVersionedTileWorker, VersionedTileAnswer, VersionedTileWorkerConfig } from "./versioned-tile-worker-protocol.ts";

interface Waiting<Decoded> {
  readonly resolve: (answer: VersionedTileAnswer<Decoded>) => void;
  readonly reject: (error: Error) => void;
}

export class VersionedTileWorkerClient<Config extends VersionedTileWorkerConfig, Decoded> {
  private readonly pending = new Map<number, Waiting<Decoded>>();
  private nextId = 1;
  private failure: Error | undefined;
  private destroyed = false;

  /**
   * `worker` is the layer's worker, started by the layer so its bundler
   * finds the script, and `layer` what its tiles are called in a message
   * ("road tile").
   */
  constructor(
    private readonly worker: Worker,
    private readonly layer: string,
    config: Config,
  ) {
    worker.addEventListener("message", (event: MessageEvent<FromVersionedTileWorker<Decoded>>) => this.receive(event.data));
    worker.addEventListener("error", (event) => this.fail(workerFailure(`${layer} worker`, event)));
    this.post({ type: "init", config });
  }

  /** The loads from here on ask the source again, by the headers of `config`, which is of the same source (`versionedTileSourceKey`). */
  refresh(config: Config): void {
    this.post({ type: "refresh", config });
  }

  /** The tile decoded, the app's own when it gave one (`local`), or why there is none. Rejects with a `VersionedTileLoadFailure`. */
  load(tile: Tile, held?: HeldVersionedTile, local?: LocalTile): Promise<VersionedTileAnswer<Decoded>> {
    if (this.failure !== undefined) return Promise.reject(new VersionedTileLoadFailure("unavailable", this.failure.message));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.post({ type: "load", id, tile, held, local });
    });
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.worker.terminate();
    this.fail(new Error(`the ${this.layer} source was destroyed`));
  }

  private post(message: ToVersionedTileWorker<Config>): void {
    this.worker.postMessage(message);
  }

  private receive(message: FromVersionedTileWorker<Decoded>): void {
    switch (message.type) {
      case "ready":
        return;
      case "init-error":
        this.fail(new Error(`the ${this.layer} worker could not start: ${message.message}`));
        return;
      case "tile":
        this.settle(message.id)?.resolve({ kind: "tile", tile: message.tile, isConfirmed: message.isConfirmed });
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

  private settle(id: number): Waiting<Decoded> | undefined {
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
