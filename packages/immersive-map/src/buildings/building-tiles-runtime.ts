// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The map's side of its building tiles: the store of the settings' source
 * (the Swift `BuildingTileStore`), loaded by the tile workers. A change of
 * the source on the open map is another store, and workers started again
 * for another style too, whose store takes over the tiles drawn so far, so
 * the buildings stand until their own are in.
 */

import { buildingTileSource } from "../configuration/building-tiles-settings.ts";
import type { ImmersiveMapSettings } from "../configuration/immersive-map-settings.ts";
import type { LocalTile, LocalTilesSource } from "../tile/loading/local-tiles.ts";
import { versionedTileSourceIdentity } from "../tile/loading/versioned/versioned-tile-source.ts";
import { VersionedTileLoadFailure, type VersionedTileRefreshOutcome, VersionedTileStore } from "../tile/loading/versioned/versioned-tile-store.ts";
import type { Tile } from "../tile/tile.ts";
import { BuildingTile } from "./building-tile.ts";
import type { BuildingTileAnswer, BuildingTileWorkerSource } from "./building-tile-loader.ts";

/** The tile workers, as far as the buildings use them (`WorkerTilePipeline`). */
export interface BuildingTileWorkers {
  setBuildingSource(source: BuildingTileWorkerSource | undefined): void;
  loadBuilding(tile: Tile, local?: LocalTile): Promise<BuildingTileAnswer>;
}

/** More than a store's default: a building tile is small, and a street view stands a few dozen of them. */
const concurrentBuildingLoads = 8;

/** What the workers read the settings' building tiles by, `undefined` for a map without a source of them. */
export function buildingTileWorkerSource(settings: ImmersiveMapSettings, page: string): BuildingTileWorkerSource | undefined {
  const { requestHeaders, diskCacheSizeInBytes } = settings.data.buildingTiles;
  const named = buildingTileSource(settings.data.buildingTiles);
  if (named === null) return undefined;
  const source = "archiveURL" in named ? { archiveURL: new URL(named.archiveURL, page).href } : named;
  const url = "archiveURL" in source ? source.archiveURL : new URL(source.tileURLTemplate, page).href;
  return {
    source,
    base: page,
    requestHeaders: { ...requestHeaders },
    identity: `b${versionedTileSourceIdentity(url, requestHeaders)}`,
    diskCacheSizeInBytes: settings.tiles.cache.preparedTileCacheEnabled ? diskCacheSizeInBytes : 0,
  };
}

export class BuildingTilesRuntime {
  private current: VersionedTileStore<BuildingTile> | undefined;
  private workers: BuildingTileWorkers | undefined;
  /** What the store was made of (`buildingTileWorkerSource`). */
  private madeOf = "";

  constructor(
    private readonly device: GPUDevice,
    private readonly requestFrame: () => void,
    /** The page's URL, which the settings' relative ones are resolved against. */
    private readonly page: string,
    /** The building tiles the app gave the map (`ImmersiveMap.setLocalTiles`). */
    private readonly localTiles?: LocalTilesSource,
  ) {}

  /** The source's store, `undefined` for a map without a source of buildings. */
  get store(): VersionedTileStore<BuildingTile> | undefined {
    return this.current;
  }

  /** Workers started on `settings`, the first or others in place of the last: what is drawn stays until they have it again. */
  connect(workers: BuildingTileWorkers, settings: ImmersiveMapSettings): void {
    this.workers = workers;
    this.replaceStore(settings);
  }

  /** Settings applied to the open map: another source replaces the store, and another budget trims it. */
  applySettings(settings: ImmersiveMapSettings): void {
    if (JSON.stringify(buildingTileWorkerSource(settings, this.page) ?? null) !== this.madeOf) {
      this.replaceStore(settings);
      this.requestFrame();
      return;
    }
    this.current?.setCostLimit(settings.data.buildingTiles.memoryBudgetInBytes);
  }

  /** The building tiles at these addresses asked for again, alone: the app gave other ones for them, or took its own back. */
  localTilesDidChange(tiles: readonly Tile[]): Promise<VersionedTileRefreshOutcome> {
    return this.current?.refreshTiles(tiles) ?? Promise.resolve("current");
  }

  /** The network is back after being away: the building tiles that failed without it are asked again. */
  networkDidReturn(): void {
    this.current?.networkDidReturn();
  }

  destroy(): void {
    this.current?.destroy();
    this.current = undefined;
  }

  private replaceStore(settings: ImmersiveMapSettings): void {
    const { workers } = this;
    if (workers === undefined) return;
    const source = buildingTileWorkerSource(settings, this.page);
    const predecessor = this.current;
    this.madeOf = JSON.stringify(source ?? null);
    workers.setBuildingSource(source);
    this.current =
      source === undefined
        ? undefined
        : new VersionedTileStore<BuildingTile>({
            costLimitBytes: settings.data.buildingTiles.memoryBudgetInBytes,
            concurrentLoads: concurrentBuildingLoads,
            predecessor,
            invalidate: this.requestFrame,
            load: (tile) => this.load(workers, tile),
            notice: ({ z, x, y }, { kind, reason }) =>
              kind === "unreadable"
                ? `ImmersiveMap: building tile ${z}/${x}/${y} cannot be read (${reason}). Its buildings are not drawn.`
                : `ImmersiveMap: the building tiles could not be read (${reason}). The map stands without them until they are. Check that buildingTiles points at building tiles.`,
          });
    predecessor?.destroy();
  }

  private ask(workers: BuildingTileWorkers, tile: Tile): Promise<BuildingTileAnswer> {
    const local = this.localTiles?.tile(tile);
    if (local === undefined) return workers.loadBuilding(tile);
    return local.bytes.byteLength === 0 ? Promise.resolve({ kind: "missing" }) : workers.loadBuilding(tile, local);
  }

  private async load(workers: BuildingTileWorkers, tile: Tile): Promise<{ kind: "contents"; contents: BuildingTile } | { kind: "missing" } | { kind: "zoomMissing" }> {
    const answer = await this.ask(workers, tile);
    if (answer.kind === "failed") throw new VersionedTileLoadFailure(answer.failure, answer.reason, answer.retryAfter);
    if (answer.kind !== "tile") return answer;
    const contents = BuildingTile.make(this.device, tile, answer.tile);
    if (contents === undefined) throw new VersionedTileLoadFailure("unreadable", "the prepared tile is not whole");
    return { kind: "contents", contents };
  }
}
