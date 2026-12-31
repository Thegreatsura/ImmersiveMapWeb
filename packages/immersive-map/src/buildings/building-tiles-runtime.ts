// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The map's side of its buildings. The ones of the map's own tiles come with
 * them, and are put on the GPU here (`upload`, the Swift
 * `MapTileBuildings`). The closer ones, a zoom past the map's deepest, have
 * tiles of their own, whose store is the settings' source's (`store`, the
 * Swift `BuildingTileStore`), loaded by the tile workers. A change of the
 * source on the open map is another store, and workers started again for
 * another style too, whose store takes over the tiles drawn so far, so the
 * buildings stand until their own are in.
 *
 * A tile carries the models of its place, decoded in the tile's own load
 * and kept with it (`BuildingTile.models`), so the models have no store, no
 * request and no planner of their own. The tile's blocks are written to the
 * GPU a share a frame (`uploads`), and the tile lands once they are. The
 * parts of a tile's houses are taken within the limits of a tile
 * (`ModelPartLimits`) as the tile loads, so other limits of a tile load the
 * tiles again: the closer ones by another store, the map's by what they were
 * put together with (`contentsTag`). The limits of a frame are the frame's to
 * read (`ModelTileRenderSubsystem`).
 *
 * A closer tile is kept with its ETag and asked for by it after a refresh
 * (`refresh`), and other request headers alone ask the same source again. The
 * map's own tiles are not asked about again, as their ground is not.
 */

import { buildingTileSource } from "../configuration/building-tiles-settings.ts";
import type { ImmersiveMapSettings } from "../configuration/immersive-map-settings.ts";
import { GpuUploadQueue } from "../render/core/gpu-upload-queue.ts";
import type { ModelPartTileLimits } from "../scene-models/model-tiles/model-tile-mesh.ts";
import { isLocalTag, type LocalTile, type LocalTilesSource } from "../tile/loading/local-tiles.ts";
import { type HeldVersionedTile, versionedTileSourceIdentity } from "../tile/loading/versioned/versioned-tile-source.ts";
import { VersionedTileLoadFailure, type VersionedTileLoad, type VersionedTileRefreshOutcome, VersionedTileStore } from "../tile/loading/versioned/versioned-tile-store.ts";
import type { Tile } from "../tile/tile.ts";
import { BuildingTile } from "./building-tile.ts";
import type { PreparedBuildingTile } from "./building-tile-format.ts";
import type { BuildingTileAnswer, BuildingTileWorkerSource } from "./building-tile-loader.ts";
import { coarsestBuildingZoom } from "./building-tile-zooms.ts";

/** The tile workers, as far as the buildings use them (`WorkerTilePipeline`). */
export interface BuildingTileWorkers {
  /** `revalidates` for a source that may have changed: it is asked past what was answered before. */
  setBuildingSource(source: BuildingTileWorkerSource | undefined, revalidates?: boolean): void;
  loadBuilding(tile: Tile, held?: HeldVersionedTile, local?: LocalTile): Promise<BuildingTileAnswer>;
}

/** More than a store's default: a view takes eight closer tiles at once, and six ahead of it (`CloserBuildingTiles`). */
const concurrentBuildingLoads = 8;

/** What the workers read the settings' closer building tiles by, `undefined` for a map without a source of them. */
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
 * Names what the closer building tiles come from and how they are kept, the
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
  /** Writes the buildings and the models of the tiles on their way to the GPU, pumped once a frame by the renderer. */
  readonly uploads: GpuUploadQueue;
  private current: VersionedTileStore<BuildingTile> | undefined;
  private workers: BuildingTileWorkers | undefined;
  /** What the workers read the tiles by (`buildingTileWorkerSource`), `undefined` for a map without a source of buildings. */
  private source: BuildingTileWorkerSource | undefined;
  /** The limits a tile takes its parts within, and which ones they are of those the map has had. */
  private partLimits: ModelPartTileLimits | undefined;
  private partLimitsRevision = 0;

  constructor(
    private readonly device: GPUDevice,
    private readonly requestFrame: () => void,
    /** The page's URL, which the settings' relative ones are resolved against. */
    private readonly page: string,
    /** The building tiles the app gave the map (`ImmersiveMap.setLocalTiles`). */
    private readonly localTiles?: LocalTilesSource,
  ) {
    this.uploads = new GpuUploadQueue(device, requestFrame);
  }

  /** The closer tiles' store, `undefined` for a map without a source of buildings. */
  get store(): VersionedTileStore<BuildingTile> | undefined {
    return this.current;
  }

  /** The tiles the app gave in place of what stands in the map's own, as the workers' pool asks for them. */
  readonly localMapTiles: LocalTilesSource = {
    tile: (tile) => (this.source === undefined || tile.z < coarsestBuildingZoom ? undefined : this.localTiles?.tile(tile)),
  };

  /**
   * What the buildings of a map tile are put together with now: the tile the
   * app gave in their place, and the limits its parts are taken within. A
   * tile put together with another is made again. Empty for a tile with none.
   */
  contentsTag(tile: Tile): string {
    if (this.source === undefined || tile.z < coarsestBuildingZoom) return "";
    return this.tagWith(this.localMapTiles.tile(tile)?.tag);
  }

  /** Whether the app gave what stands in a map tile, or had given what is drawn there with `drawnTag`. */
  hasLocalContents(tile: Tile, drawnTag: string | undefined): boolean {
    return this.localMapTiles.tile(tile) !== undefined || (drawnTag !== undefined && isLocalTag(drawnTag.slice(drawnTag.indexOf("|") + 1)));
  }

  /** The tag of buildings put together now with the app's tile of `localTag`, `undefined` for the tile's own (`contentsTag`). */
  private tagWith(localTag: string | undefined): string {
    return `${this.partLimitsRevision}|${localTag ?? ""}`;
  }

  /**
   * The buildings and the models of a map tile on the GPU, and what they were
   * put together with (`contentsTag`). `undefined` buildings for a tile with
   * none, and for ones that cannot be read. Rejects once `signal` aborts.
   */
  async upload(tile: Tile, prepared: PreparedBuildingTile | undefined, localTag: string | undefined, signal: AbortSignal): Promise<{ readonly buildings: BuildingTile | undefined; readonly tag: string }> {
    const tag = this.source === undefined || tile.z < coarsestBuildingZoom ? "" : this.tagWith(localTag);
    const job = prepared === undefined || this.source === undefined ? undefined : BuildingTile.upload(this.device, tile, prepared, this.partLimits);
    return { buildings: job === undefined ? undefined : await this.uploads.run(job, signal), tag };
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
   * meanwhile (`refresh`). Whether the map stands buildings at all is in
   * its own tiles, which are prepared again for it (`planSettingsApplication`).
   * Answers whether the map's tiles may be put together with something else
   * now (`contentsTag`).
   */
  applySettings(settings: ImmersiveMapSettings): boolean {
    const source = buildingTileWorkerSource(settings, this.page);
    const sameLimits = source === undefined || JSON.stringify(partTileLimits(settings)) === JSON.stringify(this.partLimits);
    if (sourceKey(source) !== sourceKey(this.source) || !sameLimits) {
      this.replaceStore(settings);
      this.requestFrame();
      return true;
    }
    this.current?.setCostLimit(settings.data.buildingTiles.memoryBudgetInBytes);
    if (JSON.stringify(source?.requestHeaders) === JSON.stringify(this.source?.requestHeaders)) return false;
    this.source = source;
    void this.refresh();
    return false;
  }

  /**
   * The closer building tiles, and the models they carry, asked for again, each
   * drawn as it is until its new contents are on the GPU
   * (`VersionedTileStore.refresh`). A map without a source of them has
   * nothing to ask for.
   */
  refresh(): Promise<VersionedTileRefreshOutcome> {
    if (this.current === undefined || this.source === undefined) return Promise.resolve("current");
    this.workers?.setBuildingSource(this.source, true);
    return this.current.refresh();
  }

  /** The closer building tiles at these addresses asked for again, alone: the app gave other ones for them, or took its own back. */
  localTilesDidChange(tiles: readonly Tile[]): Promise<VersionedTileRefreshOutcome> {
    return this.current?.refreshTiles(tiles) ?? Promise.resolve("current");
  }

  /** The network is back after being away: the closer building tiles that failed without it are asked again. */
  networkDidReturn(): void {
    this.current?.networkDidReturn();
  }

  destroy(): void {
    this.uploads.destroy();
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
    if (JSON.stringify(partLimits) !== JSON.stringify(this.partLimits)) this.partLimitsRevision++;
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
    const job = BuildingTile.upload(this.device, tile, answer.tile, partLimits);
    if (job === undefined) throw new VersionedTileLoadFailure("unreadable", "the prepared tile is not whole");
    return { kind: "contents", contents: await this.uploads.run(job), isConfirmed: answer.isConfirmed };
  }
}
