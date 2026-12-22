// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * Draws the models of the model tiles (`ImmersiveMapSettings.modelArchive`),
 * a port of the Swift `ModelTileRenderSubsystem` and `ModelTileDrawer`: each
 * frame it names the model tiles in and around the view
 * (`wantedModelTiles`), takes the ones the store has on the GPU, and draws
 * each in the scene models' layer and in the shadow casters'. A tile's
 * models are one mesh in the tile's space, so a tile is one draw under the
 * matrix the map's own buildings of that tile take, and the models lie on
 * the flat map as the buildings do. Like the buildings, they draw on the
 * flat map only.
 *
 * Which tiles those are follows the map's rings: each piece of ground shows
 * the model tile of the zoom the map gives it, so the models far from the
 * camera are the light ones of the coarse tiles. Which tiles draw while some
 * are on their way is the planner's answer (`planModelTiles`).
 *
 * A tile draws from the models' zoom on (`ModelArchiveSettings.minimumZoom`),
 * coming up out of the ground whole (`ExtrusionRise`); a tile taking over
 * the ground of standing models, another zoom's, or of standing buildings
 * keeps their height. The ids of the models of a drawn tile go into the
 * frame (`SceneModelFrameState.drawnModelIDs`), and the buildings' drawer
 * leaves out the buildings that name them, in the same frame. The models of
 * a tile not yet loaded are not there, and their buildings stand.
 *
 * Updates after the scene models' subsystem, which starts the frame's
 * model state over, and after the buildings', whose height the models
 * coming in over them take. Each drawn tile casts into
 * the shadow map as a static caster, one key a tile and world copy in the
 * map's caster set: the shadow map renders again when the set changes. Not
 * in Swift, both for the GPU budget (a tile of the Kremlin is over a
 * million triangles): a tile casts once it has risen, not while it rises,
 * and the far window leaves out the tiles inside its caster hole, as it
 * leaves out the buildings' quarters there (`ShadowCasterPassPlan.hole`).
 *
 * Also not in Swift, for the same budget: the world pass draws only the
 * models of a tile in view whose outline holds a sample
 * (`visibleModelRuns`), and of a standing tile only the triangles that
 * draw a sample, when GPU triangle culling is active
 * (`ModelTileTriangleCuller`). The casters use their own runs, bounded by
 * the light's window and the rectangle being updated in it.
 *
 * The models the app has hidden (`ModelTileCuts`) are left out of both: the
 * tile draws and casts what is left of it, as another caster, and its
 * buildings stay left out for all of its models, the hidden ones too, since
 * the app stands a model of its own there. A tile a refresh of the store
 * swaps is the same tile of the ground and does not rise again, and neither
 * does one it filled that was known empty.
 */

import { Frustum } from "../../camera/frustum.ts";
import type { ModelLightingSettings } from "../../configuration/model-lighting-settings.ts";
import { type Mat4, mat4Multiply } from "../../math/matrix.ts";
import type { Vec3 } from "../../math/vec.ts";
import type { RenderLayer } from "../../render/core/render-layer.ts";
import type { SceneModelFrameState } from "../../render/core/scene-model-frame-state.ts";
import type { FrameContext, RenderSubsystem } from "../../render/frame-engine.ts";
import { ShadowCascadeAtlas, type ShadowCascadeSlot } from "../../shadows/shadow-cascade-atlas.ts";
import { ShadowFrameState } from "../../shadows/shadow-frame-state.ts";
import { type ShadowCasterKeyPlacement, ShadowMapReuseController } from "../../shadows/shadow-map-reuse-controller.ts";
import { TileSourceStencilPriority } from "../../tile/drawers/depth-rank.ts";
import type { VersionedTileStore } from "../../tile/loading/versioned/versioned-tile-store.ts";
import { type VisibleTile, visibleTileKey } from "../../tile/placement/place-tile.ts";
import { squaresOverlap, type StandingFrame } from "../../tile/subsystems/standing-frame.ts";
import { quartersAll } from "../../tile/tile-quarters.ts";
import { type Tile, tileKey } from "../../tile/tile.ts";
import { ExtrusionRise } from "../../utils/extrusion-rise.ts";
import type { FlatRenderState } from "../../presentation/resolved-presentation-state.ts";
import type { ViewMode } from "../../camera/view-mode.ts";
import type { ModelPipelines } from "../pipelines/model-pipelines.ts";
import { ModelTileLightingUniform } from "./lighting/model-tile-lighting-uniform.ts";
import { type ModelTileCut, ModelTileCuts } from "./model-tile-hiding.ts";
import type { ModelTileMesh, ModelTileUploader } from "./model-tile-mesh.ts";
import { type ModelTileCoverage, modelTilePlacement, wantedModelTiles } from "./model-tile-placement.ts";
import { planModelTiles } from "./model-tile-planner.ts";
import { intersectShadowRuns, modelShadowRuns } from "./model-shadow-runs.ts";
import { runTriangleCount, type SampleGrid, sampleGrid, visibleModelRuns } from "./model-tile-culling.ts";
import type { ModelTileTriangleCuller, TriangleCullJob } from "./model-tile-triangle-culler.ts";

/** What the model tiles read of the frame being drawn. */
export interface ModelTileFrameInput {
  readonly renderSurfaceMode: ViewMode;
  readonly planningZoom: number;
  /** The frame's coverage, what the model tiles are asked for by. */
  readonly visibleContent: ModelTileCoverage;
  readonly flatRenderState: FlatRenderState;
  /** The eye in the flat render world: the models far from it come from coarser tiles. */
  readonly cameraEye: Vec3;
  readonly projectionView: Mat4;
  readonly timeSeconds: number;
  /** The building tiles standing this frame, and since when (`BuildingExtrusionSubsystem.standing`). */
  readonly standingBuildings: readonly StandingBuildings[];
  /** The light's windows before the shadow gate (`ShadowFrameRuntime.resolvedFrameState`): what the casters are culled by. */
  readonly shadowFrameState: ShadowFrameState | undefined;
}

/** How the models draw, read each frame so a change of the bias, of the zoom or of the hour applies live. */
export interface ModelTileDrawSettings {
  /** The camera zoom the models draw from (`ModelArchiveSettings.minimumZoom`). */
  readonly minimumZoom: number;
  /** `ModelArchiveSettings.distanceZoomDrop`. */
  readonly distanceZoomDrop: number;
  /** `ExtrusionSettings.riseSeconds`. */
  readonly riseSeconds: number;
  /** `modelDepthBias` at a camera zoom. */
  depthBias(zoom: number): number;
  /** What the models look like at each darkness (`SceneSettings.modelLighting`). */
  readonly modelLighting: ModelLightingSettings;
  /** How dark it is: the app's darkness, or the style's. */
  readonly darkness: number;
}

/** The buildings of one square of the ground, and the time they began to rise at. */
export interface StandingBuildings {
  readonly placeIn: VisibleTile;
  readonly since: number;
}

const noModelIDs: ReadonlySet<string> = new Set();

interface DrawItem {
  readonly mesh: ModelTileMesh;
  /** The stored positions into the flat world, lowered while the tile comes up out of the ground. */
  readonly model: Mat4;
  /** Whether the tile is still partly under the ground, coming up: what is below the ground is not drawn. */
  readonly isRising: boolean;
  readonly caster: ShadowCasterKeyPlacement;
  /** The tile's bounds on the flat world's plane: x, y of the minimum, x, y of the maximum. */
  readonly footprint: readonly [number, number, number, number];
  /** What is left of the tile when the app has hidden some of its models. */
  readonly cut: ModelTileCut | undefined;
  /** The world pass's triangles: runs of first triangle and count, the models in view and large enough (`visibleModelRuns`). */
  runs: readonly number[];
  /** Whether the world pass draws the tile's culled index buffer (`ModelTileTriangleCuller`), its `triangleCount` triangles, rather than the runs of the tile's own. */
  drawsCulled: boolean;
  triangleCount: number;
}

export class ModelTileRenderSubsystem implements RenderSubsystem {
  readonly name = "ModelTiles";
  readonly layers: readonly RenderLayer[] = ["sceneModels", "shadowCasters", "farShadowCasters"];
  private readonly rise = new ExtrusionRise<VisibleTile>(visibleTileKey);
  private drawItems: DrawItem[] = [];
  private casterItems: DrawItem[] = [];
  private readonly frustum = new Frustum();
  private readonly shadowFrustum = new Frustum();
  private readonly composed: Mat4 = new Float64Array(16);
  /** The frame's camera matrix, what the triangle culling is for. */
  private projectionView: Mat4 = new Float64Array(16);
  /** The world pass's record of each draw item, written in `prepareGPU`. */
  private records: number[] = [];
  /** The frame's depth bias, the settings' at the camera's zoom (read each frame, so a change applies live): the draws and the culling take the same. */
  private depthBias = 0;
  /** The frame's hour as the shader takes it, written in `prepareGPU`. */
  private readonly lighting = new Float32Array(ModelTileLightingUniform.byteLength / 4);
  /** How many model tiles the last frame waited for (`FrameEvent.pendingSceneModelMeshes` adds them). */
  pendingCount = 0;
  /** The tiles the last frame drew, which stay on screen while the tiles in their place load (`planModelTiles`). */
  private shownTiles: VisibleTile[] = [];
  /** The tiles the last frame wanted (`wantedModelTiles`). */
  private wantedTiles: VisibleTile[] = [];
  private readonly cuts = new ModelTileCuts();
  /** The models' ids of the meshes last drawn (`modelIDs`). */
  private namedModels: { readonly meshes: ReadonlySet<ModelTileMesh>; readonly ids: ReadonlySet<string> } = { meshes: new Set(), ids: new Set() };

  constructor(
    private readonly pipelines: ModelPipelines,
    private readonly frame: StandingFrame,
    /** `undefined` for a map without a source of model tiles: the subsystem then does nothing. */
    private store: VersionedTileStore<ModelTileMesh> | undefined,
    private uploader: ModelTileUploader | undefined,
    private readonly settings: () => ModelTileDrawSettings,
    private readonly input: () => ModelTileFrameInput,
    private readonly sceneModelState: SceneModelFrameState,
    /** `undefined` draws every model of a tile in view, every triangle. */
    private readonly culler: ModelTileTriangleCuller | undefined,
    private readonly sampleCount: number,
    /** The ids of the models the app has hidden, read each frame. */
    private readonly hiddenModelIDs: () => ReadonlySet<string> = () => noModelIDs,
  ) {}

  /** Whether a tile is still rising or being written: the frames keep coming. */
  get isActive(): boolean {
    return this.rise.isAnimating || (this.uploader?.isUploading ?? false);
  }

  update(context: FrameContext): void {
    this.drawItems = [];
    this.casterItems = [];
    this.records = [];
    this.pendingCount = 0;
    const store = this.store;
    if (store === undefined) return;
    this.uploader?.pump();
    const input = this.input();
    const settings = this.settings();
    const isRaised = input.renderSurfaceMode === "flat" && context.planningZoom >= settings.minimumZoom;
    // Below the models' zoom nothing is loaded ahead.
    const distance = { eye: input.cameraEye, flatRenderState: input.flatRenderState, zoomDrop: settings.distanceZoomDrop };
    const wanted = isRaised ? wantedModelTiles(input.visibleContent, context.planningZoom, distance, this.wantedTiles) : [];
    this.wantedTiles = wanted;
    const tiles: Tile[] = [];
    const seenTiles = new Set<string>();
    for (const w of wanted) {
      const key = tileKey(w.tile);
      if (seenTiles.has(key)) continue;
      seenTiles.add(key);
      tiles.push(w.tile);
    }
    const { ready, pending } = store.contents(tiles);
    this.pendingCount = pending.length;
    const meshesByTile = new Map<string, ModelTileMesh>();
    for (const mesh of ready) meshesByTile.set(tileKey(mesh.tile), mesh);
    const readyTiles = new Set(meshesByTile.keys());
    const pendingTiles = new Set(pending.map(tileKey));
    const plan = planModelTiles(
      wanted,
      (tile) => {
        const key = tileKey(tile);
        return readyTiles.has(key) ? "ready" : pendingTiles.has(key) ? "pending" : "absent";
      },
      (tile) => {
        const mesh = store.heldContents(tile);
        if (mesh === undefined) return false;
        meshesByTile.set(tileKey(tile), mesh);
        return true;
      },
      this.shownTiles,
    );
    const state = this.sceneModelState;
    // Below their zoom no tile is wanted, so none draws or stands in for a
    // building: the buildings, if they draw there, stay whole.
    const { drawn } = plan;
    this.shownTiles = drawn;
    const time = input.timeSeconds;
    // A tile takes the height of the tiles of another zoom it comes in over. A
    // model coming in over standing buildings replaces them at their height,
    // at once.
    this.rise.advance(drawn, time, settings.riseSeconds, squaresOverlap, (tile) => {
      // Not a tile coming into view: the source has had something here since a refresh.
      if (store.isNewlyFilled(tile.tile)) return -Infinity;
      let since: number | undefined;
      for (const buildings of input.standingBuildings) {
        if (squaresOverlap(buildings.placeIn, tile) && (since === undefined || buildings.since < since)) since = buildings.since;
      }
      return since;
    });
    state.isRising ||= this.rise.isAnimating;
    if (drawn.length === 0) return;

    this.frustum.update(input.projectionView);
    this.projectionView = input.projectionView;
    const shadowState = input.shadowFrameState;
    if (shadowState !== undefined) this.shadowFrustum.update(ShadowFrameState.casterCullingProjectionView(shadowState), "clamp");
    const center: [number, number, number] = [0, 0, 0];
    const grid = sampleGrid(this.sampleCount);
    this.depthBias = settings.depthBias(context.planningZoom);
    const culledMeshes = new Set<ModelTileMesh>();
    this.cuts.update(this.hiddenModelIDs());
    // Drawn, in view or not: their buildings go.
    state.drawnModelIDs = this.modelIDs(drawn.flatMap((tile) => meshesByTile.get(tileKey(tile.tile)) ?? []));
    for (const placeIn of drawn) {
      const mesh = meshesByTile.get(tileKey(placeIn.tile));
      if (mesh === undefined) continue;
      const worldWrap = placeIn.worldWrap;
      const placement = modelTilePlacement(mesh.tile, worldWrap, input.flatRenderState);
      // Coming up out of the ground whole: the tile is lowered by what is
      // left of its tallest model's height, so its models keep their shape
      // and the tallest tops come out first.
      const heightScale = this.rise.heightScale(placeIn, time);
      const depth = (1 - heightScale) * Math.max(mesh.boundsMaximum[2], 0) * placement.scale;
      const model = new Float64Array(16);
      mat4Multiply(model, placement.modelMatrix, mesh.positionMatrix);
      model[14] = model[14]! - depth;
      const radius = (Math.hypot(mesh.boundsMaximum[0] - mesh.boundsMinimum[0], mesh.boundsMaximum[1] - mesh.boundsMinimum[1], mesh.boundsMaximum[2] - mesh.boundsMinimum[2]) / 2) * placement.scale;
      if (!(radius > 0)) continue;
      for (let axis = 0; axis < 3; axis++) center[axis] = placement.origin[axis]! + ((mesh.boundsMinimum[axis]! + mesh.boundsMaximum[axis]!) / 2) * placement.scale;
      center[2] -= depth;
      const footprint = [
        placement.origin[0] + mesh.boundsMinimum[0] * placement.scale,
        placement.origin[1] + mesh.boundsMinimum[1] * placement.scale,
        placement.origin[0] + mesh.boundsMaximum[0] * placement.scale,
        placement.origin[1] + mesh.boundsMaximum[1] * placement.scale,
      ] as const;
      const isRising = heightScale < 1;
      const cut = this.cuts.cut(mesh);
      if (cut?.models.length === 0) continue;
      const bounds = { min: mesh.boundsMinimum, max: mesh.boundsMaximum };
      const caster = { resident: cut ?? mesh, placeIn, quarters: quartersAll, bounds };
      const item: DrawItem = { mesh, model, isRising, cut, caster, footprint, runs: [], drawsCulled: false, triangleCount: 0 };
      // A tile casts once it has risen.
      if (!isRising && shadowState !== undefined && this.shadowFrustum.isSphereVisible(center, radius)) {
        this.casterItems.push(item);
        state.staticShadowCasters.push(item.caster);
      }
      if (this.frustum.isSphereVisible(center, radius)) this.addDrawItem(item, input.projectionView, context, grid, culledMeshes);
    }
    state.hasShadowCasters ||= this.casterItems.length > 0;
    state.hasDrawnModels ||= this.drawItems.length > 0;
  }

  /** The ids of every model in `meshes`, joined once and kept while the same tiles draw. */
  private modelIDs(meshes: readonly ModelTileMesh[]): ReadonlySet<string> {
    const unique = new Set(meshes);
    const last = this.namedModels;
    if (unique.size !== last.meshes.size || [...unique].some((mesh) => !last.meshes.has(mesh))) {
      const ids = new Set<string>();
      for (const mesh of unique) for (const id of mesh.modelIDs) ids.add(id);
      this.namedModels = { meshes: unique, ids };
    }
    return this.namedModels.ids;
  }

  /**
   * A tile in the world pass: the runs of its models in view and large
   * enough, and, for a standing tile, its triangles culled on the GPU into
   * its culled index buffer. A tile drawn twice in a frame (two world
   * copies in view) culls for its first copy and draws its runs for the
   * other, and a rising one draws its runs: the culled buffer is the
   * frame's for one matrix, and a rising tile is a few frames.
   */
  private addDrawItem(item: DrawItem, projectionView: Mat4, context: FrameContext, grid: SampleGrid, culledMeshes: Set<ModelTileMesh>): void {
    const { mesh } = item;
    if (mesh.models.length === 0) {
      item.runs = [0, Math.floor(mesh.indexCount / 3)];
      item.triangleCount = item.runs[1]!;
    } else {
      mat4Multiply(this.composed, projectionView, item.model);
      item.runs = visibleModelRuns(item.cut?.models ?? mesh.models, mesh.boundsMinimum, mesh.boundsMaximum, this.composed, context.drawWidth, context.drawHeight, grid);
      item.triangleCount = runTriangleCount(item.runs);
    }
    if (item.triangleCount === 0) return;
    if (this.culler !== undefined && mesh.models.length > 0 && !item.isRising && !culledMeshes.has(mesh)) {
      culledMeshes.add(mesh);
      item.drawsCulled = true;
    }
    this.drawItems.push(item);
  }

  /** The models' hour, the world pass's records, written now so the culled draws name theirs, and the triangle culling. */
  prepareGPU(context: FrameContext, encoder: GPUCommandEncoder, timestamps: (label: string) => { timestampWrites?: GPUComputePassTimestampWrites }): void {
    if (this.drawItems.length > 0) {
      const { modelLighting, darkness } = this.settings();
      ModelTileLightingUniform.write(this.lighting, modelLighting, darkness, context.planningZoom);
      this.pipelines.writeModelTileLighting(this.lighting);
    }
    this.records = this.drawItems.map((item) => this.writeRecord(context, item.model, this.depthBias));
    const culler = this.culler;
    if (culler === undefined) return;
    const jobs: TriangleCullJob[] = [];
    this.drawItems.forEach((item, i) => {
      if (item.drawsCulled) jobs.push({ mesh: item.mesh, projectionView: this.projectionView, model: item.model, depthBias: this.depthBias, runs: item.runs, triangleCount: item.triangleCount, record: this.records[i]! });
    });
    culler.encode(encoder, jobs, context.drawWidth, context.drawHeight, sampleGrid(this.sampleCount), timestamps);
  }

  contributeAvailability(availability: { sceneModelsEnabled: boolean }): void {
    availability.sceneModelsEnabled ||= this.drawItems.length > 0;
  }

  encode(layer: RenderLayer, pass: GPURenderPassEncoder, context: FrameContext): void {
    const slot = ShadowCascadeAtlas.slotOfCasterLayer(layer);
    if (slot !== undefined) {
      this.drawCasters(pass, context, slot);
      return;
    }
    if (layer === "sceneModels") this.drawModels(pass, context);
  }

  /**
   * The models in the world pass: opaque, depth tested and written, raising
   * the surface mask bit where they land, nearer in depth than they stand by
   * the bias at the camera's zoom, lit by the frame's hour. A tile binds its buffers and its texture
   * array once and draws its culled triangles in one indirect call, or its
   * runs of models one call each.
   */
  private drawModels(pass: GPURenderPassEncoder, context: FrameContext): void {
    if (this.drawItems.length === 0) return;
    const p = this.pipelines.pipelines;
    const records = this.records;
    pass.setBindGroup(0, this.frame.bindGroup());
    pass.setBindGroup(1, context.drawParameters.bindGroup(this.pipelines.standingDrawLayout));
    pass.setBindGroup(3, this.pipelines.modelTileLightingGroup);
    pass.setStencilReference(TileSourceStencilPriority.surfaceMaskBit);
    // Every standing tile under one pipeline, then the rising ones with what is below the ground dropped.
    for (const rising of [false, true]) {
      let selected = false;
      this.drawItems.forEach((item, i) => {
        if (item.isRising !== rising) return;
        if (!selected) {
          pass.setPipeline(rising ? p.modelTileClipped : p.modelTile);
          selected = true;
        }
        pass.setBindGroup(2, item.mesh.textureGroup);
        pass.setVertexBuffer(0, item.mesh.vertexBuffer);
        const culled = item.drawsCulled ? this.culler?.drawArguments(item.mesh) : undefined;
        if (culled !== undefined) {
          pass.setIndexBuffer(item.mesh.culledIndexBuffer, "uint32");
          pass.drawIndexedIndirect(culled, 0);
          return;
        }
        pass.setIndexBuffer(item.mesh.indexBuffer, "uint32");
        for (let run = 0; run < item.runs.length; run += 2) pass.drawIndexed(item.runs[run + 1]! * 3, 1, item.runs[run]! * 3, 0, records[i]!);
      });
    }
  }

  /**
   * Depth-only replay from the light's camera, both faces. A pass
   * over a kept slice draws the casters it adds alone,
   * or every caster over the region it draws again.
   */
  private drawCasters(pass: GPURenderPassEncoder, context: FrameContext, slot: ShadowCascadeSlot): void {
    const shadows = this.frame.shadows.frameState;
    const lightProjectionView = shadows === undefined ? undefined : ShadowFrameState.lightProjectionView(shadows, slot);
    if (lightProjectionView === undefined || this.casterItems.length === 0) return;
    const plan = ShadowFrameState.casterPass(shadows!, slot);
    const added = plan?.region === undefined ? plan?.added : undefined;
    const hole = plan?.hole;
    let bound = false;
    for (const item of this.casterItems) {
      if (added !== undefined && !added.has(ShadowMapReuseController.casterKey(item.caster))) continue;
      // The hole holds the longest shadow on the plane: a tile whose whole footprint lies in it casts only where the near window is read.
      if (hole !== undefined && footprintInDisc(item.footprint, hole.x, hole.y, hole.radius)) continue;
      mat4Multiply(this.composed, plan?.region?.cullingProjectionView ?? lightProjectionView, item.model);
      this.shadowFrustum.update(this.composed, "clamp");
      const { mesh } = item;
      const visible = modelShadowRuns(this.shadowFrustum, mesh.models, mesh.boundsMinimum, mesh.boundsMaximum, mesh.indexCount);
      const runs = item.cut === undefined ? visible : intersectShadowRuns(visible, item.cut.runs);
      if (runs.length === 0) continue;
      if (!bound) {
        pass.setPipeline(this.pipelines.pipelines.modelTileCaster);
        pass.setBindGroup(0, this.pipelines.emptyGroup);
        bound = true;
      }
      if (plan?.region !== undefined) mat4Multiply(this.composed, lightProjectionView, item.model);
      const instance = this.writeRecord(context, this.composed, 0);
      pass.setBindGroup(1, context.drawParameters.bindGroup(this.pipelines.standingDrawLayout));
      pass.setVertexBuffer(0, item.mesh.vertexBuffer);
      pass.setIndexBuffer(item.mesh.indexBuffer, "uint32");
      for (let i = 0; i < runs.length; i += 2) pass.drawIndexed(runs[i + 1]!, 1, runs[i]!, 0, instance);
    }
  }

  /** One draw's record: the matrix and the bias. */
  private writeRecord(context: FrameContext, matrix: Mat4, depthBias: number): number {
    const record = context.drawParameters.allocate();
    const f = context.drawParameters.f32;
    for (let i = 0; i < 16; i++) f[record.index + i] = matrix[i]!;
    f[record.index + 16] = depthBias;
    return record.instance;
  }

  /**
   * Another archive in place of this one, or none: the tiles of the last
   * let go and the rise started again, the pipelines and the culling kept.
   */
  replaceArchive(store: VersionedTileStore<ModelTileMesh> | undefined, uploader: ModelTileUploader | undefined): void {
    this.uploader?.destroy();
    this.store?.destroy();
    this.store = store;
    this.uploader = uploader;
    this.drawItems = [];
    this.rise.reset();
  }

  /** Lets go of every loaded tile and restarts the rise. */
  destroy(): void {
    this.culler?.destroy();
    this.uploader?.destroy();
    this.store?.destroy();
    this.rise.reset();
  }
}

/** Whether a footprint (minimum x, y, maximum x, y) lies wholly inside a disc. */
function footprintInDisc(footprint: readonly [number, number, number, number], x: number, y: number, radius: number): boolean {
  const dx = Math.max(Math.abs(footprint[0] - x), Math.abs(footprint[2] - x));
  const dy = Math.max(Math.abs(footprint[1] - y), Math.abs(footprint[3] - y));
  return dx * dx + dy * dy <= radius * radius;
}
