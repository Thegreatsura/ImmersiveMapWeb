// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The map's side of its building tiles: the store of the settings' source
 * (the Swift `BuildingTileStore`), loaded by the tile workers. A change of
 * the source on the open map is another store, and workers started again
 * for another style too, whose store takes over the tiles drawn so far, so
 * the buildings stand until their own are in.
 *
 * A tile carries the models of its place, decoded in the tile's own load
 * and kept with it (`BuildingTile.models`), so the models have no store, no
 * request and no planner of their own. Their blocks are written to the GPU a
 * share a frame (`modelUploads`), and the tile lands once they are. The
 * parts of a tile's houses are taken within the limits of a tile
 * (`ModelPartLimits`) as the tile loads, so other limits of a tile are
 * another store, whose tiles load again. The limits of a frame are the
 * frame's to read (`ModelTileRenderSubsystem`).
 *
 * A tile is kept with its ETag and asked for by it after a refresh
 * (`refresh`), and other request headers alone ask the same source again.
 */

import { buildingTileSource } from "../configuration/building-tiles-settings.ts";
import type { ImmersiveMapSettings } from "../configuration/immersive-map-settings.ts";
import { type ModelPartTileLimits, ModelTileUploader } from "../scene-models/model-tiles/model-tile-mesh.ts";
import { isLocalTag, type LocalTile, type LocalTilesSource } from "../tile/loading/local-tiles.ts";
import { type HeldVersionedTile, versionedTileSourceIdentity } from "../tile/loading/versioned/versioned-tile-source.ts";
import { VersionedTileLoadFailure, type VersionedTileLoad, type VersionedTileRefreshOutcome, VersionedTileStore } from "../tile/loading/versioned/versioned-tile-store.ts";
import type { Tile } from "../tile/tile.ts";
import { BuildingTile } from "./building-tile.ts";
import type { BuildingTileAnswer, BuildingTileWorkerSource } from "./building-tile-loader.ts";

/** The tile workers, as far as the buildings use them (`WorkerTilePipeline`). */
export interface BuildingTileWorkers {
  /** `revalidates` for a source that may have changed: it is asked past what was answered before. */
  setBuildingSource(source: BuildingTileWorkerSource | undefined, revalidates?: boolean): void;
  loadBuilding(tile: Tile, held?: HeldVersionedTile, local?: LocalTile): Promise<BuildingTileAnswer>;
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

/**
 * Names what the building tiles come from and how they are kept, the
 * headers aside: another value of it is another source, whose store starts
 * over, and other headers ask the same source again (`refresh`).
 */
function sourceKey(source: BuildingTileWorkerSource | undefined): string {
  if (source === undefined) return "";
  const { requestHeaders: _headers, identity: _identity, ...named } = source;
  return JSON.stringify(named);
}

/** The limits of a tile's parts in the settings, the ones a store's tiles are loaded by. */
function partTileLimits(settings: ImmersiveMapSettings): ModelPartTileLimits {
  const { tileTriangles, tilePlacements, tileShapes, tileBytes } = settings.data.buildingTiles.partLimits;
  return { tileTriangles, tilePlacements, tileShapes, tileBytes };
}

export class BuildingTilesRuntime {
  /** Writes the models of the tiles on their way to the GPU, pumped once a frame by the renderer. */
  readonly modelUploads: ModelTileUploader;
  private current: VersionedTileStore<BuildingTile> | undefined;
  private workers: BuildingTileWorkers | undefined;
  /** What the workers read the tiles by (`buildingTileWorkerSource`), `undefined` for a map without a source of buildings. */
  private source: BuildingTileWorkerSource | undefined;
  /** The limits the current store's tiles take their parts within. */
  private partLimits: ModelPartTileLimits | undefined;

  constructor(
    private readonly device: GPUDevice,
    private readonly requestFrame: () => void,
    /** The page's URL, which the settings' relative ones are resolved against. */
    private readonly page: string,
    /** The building tiles the app gave the map (`ImmersiveMap.setLocalTiles`). */
    private readonly localTiles?: LocalTilesSource,
  ) {
    this.modelUploads = new ModelTileUploader(device, requestFrame);
  }

  /** The source's store, `undefined` for a map without a source of buildings. */
  get store(): VersionedTileStore<BuildingTile> | undefined {
    return this.current;
  }

  /** Workers started on `settings`, the first or others in place of the last: what is drawn stays until they have it again. */
  connect(workers: BuildingTileWorkers, settings: ImmersiveMapSettings): void {
    this.workers = workers;
    this.replaceStore(settings);
  }

  /**
   * Settings applied to the open map: another source or other limits of a
   * tile's parts replace the store, another budget trims it, and other
   * headers alone ask the same source again, the tiles drawn staying
   * meanwhile (`refresh`).
   */
  applySettings(settings: ImmersiveMapSettings): void {
    const source = buildingTileWorkerSource(settings, this.page);
    const sameLimits = source === undefined || JSON.stringify(partTileLimits(settings)) === JSON.stringify(this.partLimits);
    if (sourceKey(source) !== sourceKey(this.source) || !sameLimits) {
      this.replaceStore(settings);
      this.requestFrame();
      return;
    }
    this.current?.setCostLimit(settings.data.buildingTiles.memoryBudgetInBytes);
    if (JSON.stringify(source?.requestHeaders) === JSON.stringify(this.source?.requestHeaders)) return;
    this.source = source;
    void this.refresh();
  }

  /**
   * The building tiles, and the models they carry, asked for again, each
   * drawn as it is until its new contents are on the GPU
   * (`VersionedTileStore.refresh`). A map without a source of them has
   * nothing to ask for.
   */
  refresh(): Promise<VersionedTileRefreshOutcome> {
    if (this.current === undefined || this.source === undefined) return Promise.resolve("current");
    this.workers?.setBuildingSource(this.source, true);
    return this.current.refresh();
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
    this.modelUploads.destroy();
    this.current?.destroy();
    this.current = undefined;
  }

  private replaceStore(settings: ImmersiveMapSettings): void {
    const { workers } = this;
    if (workers === undefined) return;
    const source = buildingTileWorkerSource(settings, this.page);
    const predecessor = this.current;
    const partLimits = partTileLimits(settings);
    this.source = source;
    this.partLimits = partLimits;
    workers.setBuildingSource(source);
    this.current =
      source === undefined
        ? undefined
        : new VersionedTileStore<BuildingTile>({
            costLimitBytes: settings.data.buildingTiles.memoryBudgetInBytes,
            concurrentLoads: concurrentBuildingLoads,
            predecessor,
            invalidate: this.requestFrame,
            load: (tile, held) => this.load(workers, tile, held, partLimits),
            notice: ({ z, x, y }, { kind, reason }) =>
              kind === "unreadable"
                ? `ImmersiveMap: building tile ${z}/${x}/${y} cannot be read (${reason}). Its buildings are not drawn.`
                : `ImmersiveMap: the building tiles could not be read (${reason}). The map stands without them until they are. Check that buildingTiles points at building tiles.`,
          });
    predecessor?.destroy();
  }

  private async load(workers: BuildingTileWorkers, tile: Tile, held: BuildingTile | undefined, partLimits: ModelPartTileLimits): ReturnType<VersionedTileLoad<BuildingTile>> {
    // A tile the app gave is parsed in place of the source's.
    const local = this.localTiles?.tile(tile);
    if (local !== undefined) {
      if (held?.sourceETag === local.tag) return { kind: "unchanged" };
      if (local.bytes.byteLength === 0) return { kind: "missing" };
    }
    // The source is not asked by the tag of a tile the app gave before.
    const heldTile = held === undefined ? undefined : { sourceETag: isLocalTag(held.sourceETag) ? undefined : held.sourceETag };
    const answer = await workers.loadBuilding(tile, heldTile, local);
    if (answer.kind === "failed") throw new VersionedTileLoadFailure(answer.failure, answer.reason, answer.retryAfter);
    if (answer.kind !== "tile") return answer;
    const { buildings, models: decoded, sourceETag } = answer.tile;
    const models = decoded === undefined ? undefined : await this.modelUploads.upload(decoded, partLimits);
    const contents = BuildingTile.make(this.device, tile, buildings, models, sourceETag);
    if (contents === undefined) {
      models?.destroy();
      throw new VersionedTileLoadFailure("unreadable", "the prepared tile is not whole");
    }
    return { kind: "contents", contents, isConfirmed: answer.isConfirmed };
  }
}
