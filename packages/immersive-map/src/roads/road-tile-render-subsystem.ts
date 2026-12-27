// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * Draws the roads of the road tiles (`ImmersiveMapSettings.roadArchive`):
 * each frame it names the road tiles in and around the view, takes the ones
 * the store has on the GPU, and draws each in the scene models' layer, one
 * draw a tile, under the depth, the light and the shadows the buildings and
 * the models draw under. The roads draw on the flat map only.
 *
 * Which tiles those are follows the map's rings as the model tiles do, and
 * which draw while some are on their way is the same planner's answer
 * (`planModelTiles`): a tile on its way is drawn as the loaded tile of
 * another zoom over its ground, or not at all.
 *
 * The tiles a frame draws are named for the map's own flat roads
 * (`drawnTiles`), which are left out inside those squares in the same frame
 * (`hiddenRoadCells`). A tile that is not drawn (not loaded yet, missing,
 * unreadable, let go of, or the roads turned off) is not named, and the
 * flat roads draw there.
 *
 * An object of a drawn tile can stand in for buildings, a bridge's tower
 * for the box the map has there: its id joins the ids of the models the
 * frame draws and of the ones whose buildings cast nothing
 * (`SceneModelFrameState.drawnModelIDs`, `hiddenDrawnModelIDs`), so a
 * building that names it is left out of the frame, and casts no shadow, the
 * tile's shadow mesh casting in its place. The building is back in the
 * frame the tile is not drawn.
 *
 * A tile's shadow mesh casts into the shadow map, depth alone, in the
 * camera's view or not. The map keeps its slices while the casters are the
 * same ones (`shadowCasterSignature`).
 */

import { Frustum } from "../camera/frustum.ts";
import type { ViewMode } from "../camera/view-mode.ts";
import type { ModelLightingSettings } from "../configuration/model-lighting-settings.ts";
import type { RoadArchiveSettings } from "../configuration/road-archive-settings.ts";
import { ImmersiveMapProjection } from "../geo/immersive-map-projection.ts";
import { type Mat4, mat4Multiply } from "../math/matrix.ts";
import type { Vec3 } from "../math/vec.ts";
import type { FlatRenderState } from "../presentation/resolved-presentation-state.ts";
import type { RenderLayer } from "../render/core/render-layer.ts";
import type { SceneModelFrameState } from "../render/core/scene-model-frame-state.ts";
import type { FrameContext, RenderSubsystem } from "../render/frame-engine.ts";
import { ModelTileLightingUniform } from "../scene-models/model-tiles/lighting/model-tile-lighting-uniform.ts";
import { type ModelTileCoverage, wantedModelTiles } from "../scene-models/model-tiles/model-tile-placement.ts";
import { planStoredTiles } from "../scene-models/model-tiles/stored-tile-plan.ts";
import { ShadowCascadeAtlas } from "../shadows/shadow-cascade-atlas.ts";
import { ShadowFrameState } from "../shadows/shadow-frame-state.ts";
import { TileSourceStencilPriority } from "../tile/drawers/depth-rank.ts";
import type { VersionedTileStore } from "../tile/loading/versioned/versioned-tile-store.ts";
import { type VisibleTile, visibleTileKey } from "../tile/placement/place-tile.ts";
import type { StandingFrame } from "../tile/subsystems/standing-frame.ts";
import { type Tile, tileKey } from "../tile/tile.ts";
import { type RoadPipelines, RoadStyleUniform, writeRoadStyle } from "./road-pipelines.ts";
import { coveredRoadSquares } from "./road-tile-hiding.ts";
import { type RoadTileMesh, type RoadTilePiece, roadTileGrid } from "./road-tile-mesh.ts";
import { roadTileZooms } from "./road-tile-zooms.ts";

/** What the road tiles read of the frame being drawn. */
export interface RoadTileFrameInput {
  readonly renderSurfaceMode: ViewMode;
  /** The frame's coverage, what the road tiles are asked for by. */
  readonly visibleContent: ModelTileCoverage;
  readonly flatRenderState: FlatRenderState;
  /** The eye in the flat render world: the roads far from it come from coarser tiles. */
  readonly cameraEye: Vec3;
  readonly projectionView: Mat4;
}

/** How the roads draw, read each frame so a change applies live. */
export interface RoadTileDrawSettings {
  readonly roads: RoadArchiveSettings;
  /** What the models look like at each darkness: the roads darken with their walls. */
  readonly modelLighting: ModelLightingSettings;
  /** How dark it is: the app's darkness, or the style's. */
  readonly darkness: number;
}

/** A piece of a drawn tile: a draw of the world pass, and one of the casters if it casts. */
interface DrawItem {
  readonly mesh: RoadTileMesh;
  readonly piece: RoadTilePiece;
  /** The piece's grid steps and centimetres into the flat world. */
  readonly model: Mat4;
  readonly inView: boolean;
}

/** The latitude, in radians, of the middle of a tile. */
function tileMiddleLatitude(tile: Tile): number {
  return Math.atan(Math.sinh(Math.PI * (1 - (2 * (tile.y + 0.5)) / 2 ** tile.z)));
}

/**
 * The matrix of a road tile, column-major: a place in steps of the tile's
 * grid, x east and y north from the tile's south-west corner, and a height
 * in centimetres over `baseHeight` metres, into the frame's flat world.
 */
export function roadTileMatrix(tile: Tile, worldWrap: number, flatRenderState: Pick<FlatRenderState, "pan" | "renderMapSize">, baseHeight: number): { matrix: Float64Array; origin: [number, number]; size: number; unitsPerMetre: number } {
  const [ox, oy, size] = ImmersiveMapProjection.flatTileOriginAndSize(tile.x, tile.y, tile.z, worldWrap, flatRenderState.pan, flatRenderState.renderMapSize);
  const unitsPerMetre = ImmersiveMapProjection.worldUnitsPerMeter(tileMiddleLatitude(tile), flatRenderState.renderMapSize);
  const step = size / roadTileGrid.tile;
  const matrix = new Float64Array(16);
  matrix[0] = step;
  matrix[5] = step;
  matrix[10] = unitsPerMetre / 100;
  matrix[12] = ox - roadTileGrid.origin * step;
  matrix[13] = oy - roadTileGrid.origin * step;
  matrix[14] = baseHeight * unitsPerMetre;
  matrix[15] = 1;
  return { matrix, origin: [ox, oy], size, unitsPerMetre };
}

const noTiles: readonly VisibleTile[] = Object.freeze([]);

export class RoadTileRenderSubsystem implements RenderSubsystem {
  readonly name = "RoadTiles";
  readonly layers: readonly RenderLayer[] = ["sceneModels", "shadowCasters", "farShadowCasters"];
  private drawItems: DrawItem[] = [];
  private drawn: readonly VisibleTile[] = noTiles;
  /** The tiles the last frame wanted and the ones it drew, which stay on screen while the tiles in their place load. */
  private wantedTiles: VisibleTile[] = [];
  private shownTiles: VisibleTile[] = [];
  private readonly frustum = new Frustum();
  private readonly composed: Mat4 = new Float64Array(16);
  private records: number[] = [];
  private readonly style = new Float32Array(RoadStyleUniform.floatCount);
  private readonly lighting = new Float32Array(ModelTileLightingUniform.byteLength / 4);
  /** What the casters of the last frame were, and the number that names them. */
  private casterKey = "";
  private casterSignature = 0;
  private readonly meshIdentities = new WeakMap<RoadTileMesh, number>();
  private nextMeshIdentity = 1;
  /** The road tiles, the models they joined and the resulting set of replacements. */
  private standIns: { meshes: ReadonlySet<RoadTileMesh>; drawn: ReadonlySet<string>; hidden: ReadonlySet<string>; allDrawn: ReadonlySet<string>; allHidden: ReadonlySet<string> } = { meshes: new Set(), drawn: new Set(), hidden: new Set(), allDrawn: new Set(), allHidden: new Set() };
  /** How many road tiles the last frame waited for. */
  pendingCount = 0;

  constructor(
    private readonly pipelines: RoadPipelines,
    private readonly frame: StandingFrame,
    /** `undefined` for a map without a source of road tiles, or with the roads off: the subsystem then does nothing. */
    private store: VersionedTileStore<RoadTileMesh> | undefined,
    private readonly settings: () => RoadTileDrawSettings,
    private readonly input: () => RoadTileFrameInput,
    /** The frame's model state, which the model tiles have written by the time the roads update. */
    private readonly models: SceneModelFrameState,
  ) {}

  /**
   * The squares the road tiles this frame draws as meshes hold every road
   * of, each in its copy of the world: a drawn tile, or the cells its
   * pieces cover (`coveredRoadSquares`). The map's own flat roads are left
   * out inside them. Valid after `update`.
   */
  get drawnTiles(): readonly VisibleTile[] {
    return this.drawn;
  }

  /**
   * Names the roads' shadows as they stand this frame, 0 for none: the
   * shadow map draws its slices again when the number changes.
   */
  get shadowCasterSignature(): number {
    return this.casterKey === "" ? 0 : this.casterSignature;
  }

  update(context: FrameContext): void {
    this.drawItems = [];
    this.records = [];
    this.drawn = noTiles;
    this.pendingCount = 0;
    const casterKey = this.store === undefined ? "" : this.planDraws(context, this.store);
    if (casterKey !== this.casterKey) {
      this.casterKey = casterKey;
      this.casterSignature += 1;
    }
  }

  /** The frame's draws, of the tiles `store` has of the ones the view wants. Returns what names their casters. */
  private planDraws(context: FrameContext, store: VersionedTileStore<RoadTileMesh>): string {
    const input = this.input();
    const { roads } = this.settings();
    const draws = roads.isEnabled && input.renderSurfaceMode === "flat" && context.planningZoom >= roads.minimumZoom;
    const distance = { eye: input.cameraEye, flatRenderState: input.flatRenderState, zoomDrop: roads.distanceZoomDrop };
    const wanted = draws ? wantedModelTiles(input.visibleContent, context.planningZoom, distance, this.wantedTiles, roadTileZooms) : [];
    this.wantedTiles = wanted;
    const plan = planStoredTiles(store, wanted, this.shownTiles, roadTileZooms);
    this.pendingCount = plan.pendingCount;
    this.shownTiles = plan.drawn;
    if (plan.drawn.length === 0) return "";

    this.frustum.update(input.projectionView);
    let casterKey = "";
    const drawn: VisibleTile[] = [];
    const drawnKeys = new Set<string>();
    for (const placeIn of plan.drawn) {
      const mesh = plan.contents.get(tileKey(placeIn.tile));
      // A tile is named once in each copy of the world.
      const key = visibleTileKey(placeIn);
      if (mesh === undefined || mesh.isDestroyed || drawnKeys.has(key)) continue;
      drawnKeys.add(key);
      for (const tile of coveredRoadSquares(mesh.tile, mesh.cells)) drawn.push({ tile, worldWrap: placeIn.worldWrap });
      for (const piece of mesh.pieces) {
        const { matrix, origin, size, unitsPerMetre } = roadTileMatrix(mesh.tile, placeIn.worldWrap, input.flatRenderState, piece.baseHeight);
        // The tile's square and the sixth of it the grid runs past every edge, from its lowest height to its highest.
        const low = Math.min(piece.baseHeight, 0) * unitsPerMetre;
        const high = Math.max(piece.topHeight, 0) * unitsPerMetre;
        const reach = size / 6;
        const inView = this.frustum.isBoxVisibleXYZ(origin[0] - reach, origin[1] - reach, low, origin[0] + size + reach, origin[1] + size + reach, high);
        this.drawItems.push({ mesh, piece, model: matrix, inView });
      }
      if (mesh.casts) casterKey += `${this.meshIdentity(mesh)}|${placeIn.worldWrap};`;
    }
    this.drawn = drawn;
    this.nameStandIns();
    return casterKey;
  }

  /** The frame's colours and the world pass's records. */
  prepareGPU(context: FrameContext): void {
    if (this.drawItems.length === 0) return;
    const { roads, modelLighting, darkness } = this.settings();
    // The night darkens the roads as it does the models' walls.
    ModelTileLightingUniform.write(this.lighting, modelLighting, darkness, context.planningZoom);
    writeRoadStyle(this.style, roads, [this.lighting[0]!, this.lighting[1]!, this.lighting[2]!]);
    this.pipelines.writeStyle(this.style);
    this.records = this.drawItems.map((item) => (item.inView ? this.writeRecord(context, item.model) : -1));
  }

  contributeAvailability(availability: { sceneModelsEnabled: boolean }): void {
    availability.sceneModelsEnabled ||= this.drawItems.some((item) => item.inView);
  }

  encode(layer: RenderLayer, pass: GPURenderPassEncoder, context: FrameContext): void {
    if (this.drawItems.length === 0) return;
    if (layer === "sceneModels") this.drawRoads(pass, context);
    else this.drawCasters(layer, pass, context);
  }

  /** The roads in the world pass: opaque, depth tested and written, the surface mask bit raised where they land. */
  private drawRoads(pass: GPURenderPassEncoder, context: FrameContext): void {
    if (!this.drawItems.some((item) => item.inView)) return;
    pass.setPipeline(this.pipelines.pipelines.roadTile);
    pass.setBindGroup(0, this.frame.bindGroup());
    pass.setBindGroup(1, context.drawParameters.bindGroup(this.pipelines.drawLayout));
    pass.setBindGroup(3, this.pipelines.styleGroup);
    pass.setStencilReference(TileSourceStencilPriority.surfaceMaskBit);
    this.drawItems.forEach((item, i) => {
      const record = this.records[i];
      if (!item.inView || record === undefined || record < 0 || item.mesh.isDestroyed) return;
      pass.setBindGroup(2, item.piece.paintGroup);
      pass.setVertexBuffer(0, item.piece.vertexBuffer);
      pass.setIndexBuffer(item.piece.indexBuffer, "uint32");
      pass.drawIndexed(item.piece.indexCount, 1, 0, 0, record);
    });
  }

  /** The roads' shadows in a window of the shadow map: their shadow meshes depth-only from the light's camera, both faces. */
  private drawCasters(layer: RenderLayer, pass: GPURenderPassEncoder, context: FrameContext): void {
    const slot = ShadowCascadeAtlas.slotOfCasterLayer(layer);
    const shadows = this.frame.shadows.frameState;
    if (slot === undefined || shadows === undefined) return;
    const lightProjectionView = ShadowFrameState.lightProjectionView(shadows, slot);
    if (lightProjectionView === undefined) return;
    const plan = ShadowFrameState.casterPass(shadows, slot);
    if (plan?.added !== undefined && plan.region === undefined) return;
    let selected = false;
    for (const item of this.drawItems) {
      const shadow = item.piece.shadow;
      if (shadow === undefined || item.mesh.isDestroyed) continue;
      if (!selected) {
        selected = true;
        pass.setPipeline(this.pipelines.pipelines.roadTileCaster);
        pass.setBindGroup(0, this.pipelines.emptyGroup);
        pass.setBindGroup(1, context.drawParameters.bindGroup(this.pipelines.drawLayout));
      }
      const record = this.writeRecord(context, mat4Multiply(this.composed, lightProjectionView, item.model));
      pass.setVertexBuffer(0, shadow.vertexBuffer);
      pass.setIndexBuffer(shadow.indexBuffer, "uint32");
      pass.drawIndexed(shadow.indexCount, 1, 0, 0, record);
    }
  }

  /** One draw's record: the matrix, and no depth bias. */
  private writeRecord(context: FrameContext, matrix: Mat4): number {
    const record = context.drawParameters.allocate();
    const f = context.drawParameters.f32;
    for (let i = 0; i < 16; i++) f[record.index + i] = matrix[i]!;
    f[record.index + 16] = 0;
    return record.instance;
  }

  /**
   * Adds the ids of the drawn tiles' objects that stand in for buildings to
   * the frame's drawn models, and to the ones whose buildings cast nothing:
   * the tile's shadow mesh casts for them.
   */
  private nameStandIns(): void {
    const meshes = new Set<RoadTileMesh>();
    for (const item of this.drawItems) if (item.mesh.standInIDs.length > 0) meshes.add(item.mesh);
    if (meshes.size === 0) return;
    const last = this.standIns;
    // Joined once and kept while the same tiles and the same models draw: the buildings tell a change by the set itself.
    if (last.drawn !== this.models.drawnModelIDs || last.hidden !== this.models.hiddenDrawnModelIDs || meshes.size !== last.meshes.size || [...meshes].some((mesh) => !last.meshes.has(mesh))) {
      const ids = [...meshes].flatMap((mesh) => mesh.standInIDs);
      this.standIns = {
        meshes,
        drawn: this.models.drawnModelIDs,
        hidden: this.models.hiddenDrawnModelIDs,
        allDrawn: new Set([...this.models.drawnModelIDs, ...ids]),
        allHidden: new Set([...this.models.hiddenDrawnModelIDs, ...ids]),
      };
    }
    this.models.drawnModelIDs = this.standIns.allDrawn;
    this.models.hiddenDrawnModelIDs = this.standIns.allHidden;
  }

  private meshIdentity(mesh: RoadTileMesh): number {
    let identity = this.meshIdentities.get(mesh);
    if (identity === undefined) {
      identity = this.nextMeshIdentity++;
      this.meshIdentities.set(mesh, identity);
    }
    return identity;
  }

  /** Another archive in place of this one, or none: the tiles of the last let go, the pipelines kept. */
  replaceArchive(store: VersionedTileStore<RoadTileMesh> | undefined): void {
    this.store?.destroy();
    this.store = store;
    this.drawItems = [];
    this.drawn = noTiles;
    this.shownTiles = [];
    this.wantedTiles = [];
  }

  destroy(): void {
    this.store?.destroy();
    this.store = undefined;
  }
}
