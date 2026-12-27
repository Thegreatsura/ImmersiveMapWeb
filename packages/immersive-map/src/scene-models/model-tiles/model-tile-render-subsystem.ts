// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * Draws the models of the model tiles (`ImmersiveMapSettings.modelArchive`),
 * a port of the Swift `ModelTileRenderSubsystem` and `ModelTileDrawer`: each
 * frame it names the model tiles in and around the view
 * (`wantedModelTiles`), takes the ones the store has on the GPU, and draws
 * each in the scene models' layer. A tile's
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
 * coming in over them take. Once a tile stands, the models of it that stand
 * in for no building cast by the shadow meshes the tile carries for them.
 * The others cast nothing: their buildings cast for them
 * (`BuildingExtrusionSubsystem`), and not the ones of a model the app has
 * hidden (`SceneModelFrameState.hiddenDrawnModelIDs`). The map keeps its
 * slices while the casters stay the same (`shadowCasterSignature`).
 *
 * The models the app has hidden (`ModelTileCuts`) are left out: the tile
 * draws what is left of it, and its buildings stay left out for all of its
 * models, the hidden ones too, since the app stands a model of its own there.
 * A tile replaced on refresh does not rise again. A tile the store knew
 * was empty before the refresh also stands at once.
 */

import { Frustum } from "../../camera/frustum.ts";
import type { SceneSettings } from "../../configuration/scene-settings.ts";
import { type Mat4, mat4Multiply } from "../../math/matrix.ts";
import type { Vec3 } from "../../math/vec.ts";
import type { RenderLayer } from "../../render/core/render-layer.ts";
import type { SceneModelFrameState } from "../../render/core/scene-model-frame-state.ts";
import type { FrameContext, RenderSubsystem } from "../../render/frame-engine.ts";
import { TileSourceStencilPriority } from "../../tile/drawers/depth-rank.ts";
import type { VersionedTileStore } from "../../tile/loading/versioned/versioned-tile-store.ts";
import { type VisibleTile, visibleTileKey } from "../../tile/placement/place-tile.ts";
import { squaresOverlap, type StandingFrame } from "../../tile/subsystems/standing-frame.ts";
import { tileKey } from "../../tile/tile.ts";
import { ExtrusionRise } from "../../utils/extrusion-rise.ts";
import type { FlatRenderState } from "../../presentation/resolved-presentation-state.ts";
import type { ViewMode } from "../../camera/view-mode.ts";
import type { ModelPipelines } from "../pipelines/model-pipelines.ts";
import { ModelTileFrameLighting } from "./lighting/model-tile-frame-lighting.ts";
import { type ModelTileCut, ModelTileCuts } from "./model-tile-hiding.ts";
import type { ModelTileMesh, ModelTileUploader } from "./model-tile-mesh.ts";
import { ShadowCascadeAtlas } from "../../shadows/shadow-cascade-atlas.ts";
import { ShadowFrameState } from "../../shadows/shadow-frame-state.ts";
import { type ModelTileCoverage, modelTilePlacement, wantedModelTiles } from "./model-tile-placement.ts";
import { drawRecordBits, modelRuns, modelShadowRuns, runDrawHeight, runFirstVertex, runStride } from "./model-tile-culling.ts";
import { planStoredTiles } from "./stored-tile-plan.ts";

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
  /** The models' lighting, the sun and the colours of the sky. */
  readonly scene: Pick<SceneSettings, "modelLighting" | "light" | "fog">;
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
  /** What is left of the tile when the app has hidden some of its models. */
  readonly cut: ModelTileCut | undefined;
  /** The world pass's triangles: runs (`runStride`) of the models left of the tile (`modelRuns`). */
  runs: readonly number[];
}

/** The tile's bounds are in tile space, its vertices relative to the box. */
interface CasterItem {
  readonly mesh: ModelTileMesh;
  readonly cut: ModelTileCut | undefined;
  readonly tileToWorld: Mat4;
  readonly model: Mat4;
}

/** A tile's shadow meshes in the window being rendered: their runs under the draw's record. */
interface CasterDraw {
  readonly shadow: NonNullable<ModelTileMesh["shadow"]>;
  readonly runs: readonly number[];
  readonly record: number;
}

export class ModelTileRenderSubsystem implements RenderSubsystem {
  readonly name = "ModelTiles";
  readonly layers: readonly RenderLayer[] = ["sceneModels", "shadowCasters", "farShadowCasters", "groundShadeCasters"];
  private casterItems: CasterItem[] = [];
  /** Just the shadow window being rendered. */
  private readonly casterDraws: CasterDraw[] = [];
  /** What the casters of the last frame were, and the number that names them (`shadowCasterSignature`). */
  private casterKeys = new Set<string>();
  private casterSignature = 0;
  private readonly meshIdentities = new WeakMap<ModelTileMesh | ModelTileCut, number>();
  private nextMeshIdentity = 1;
  private readonly rise = new ExtrusionRise<VisibleTile>(visibleTileKey);
  private drawItems: DrawItem[] = [];
  private readonly frustum = new Frustum();
  private readonly composed: Mat4 = new Float64Array(16);
  /** The world pass's record of each draw item, written in `prepareGPU`. */
  private records: number[] = [];
  /** The frame's depth bias, the settings' at the camera's zoom (read each frame, so a change applies live). */
  private depthBias = 0;
  /** The frame's hour as the shader takes it, written in `prepareGPU`. */
  private readonly lighting = new Float32Array(ModelTileFrameLighting.byteLength / 4);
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
    /** The ids of the models the app has hidden, read each frame. */
    private readonly hiddenModelIDs: () => ReadonlySet<string> = () => noModelIDs,
  ) {}

  /** Whether a tile is still rising or being written: the frames keep coming. */
  get isActive(): boolean {
    return this.rise.isAnimating || (this.uploader?.isUploading ?? false);
  }

  /**
   * Names the models' own shadows as they stand this frame, 0 for none: the
   * tiles that cast, each in its copy of the world, without the models the
   * app has hidden. The shadow map draws its slices again when the number
   * changes, and keeps them while it stays (`ShadowCasterFrame`).
   */
  get shadowCasterSignature(): number {
    return this.casterItems.length === 0 ? 0 : this.casterSignature;
  }

  update(context: FrameContext): void {
    const keys = new Set<string>();
    this.updateDraws(context, keys);
    if (keys.size !== this.casterKeys.size || [...keys].some((key) => !this.casterKeys.has(key))) {
      this.casterKeys = keys;
      this.casterSignature += 1;
    }
  }

  private updateDraws(context: FrameContext, casterKeys: Set<string>): void {
    this.drawItems = [];
    this.casterItems = [];
    this.casterDraws.length = 0;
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
    const plan = planStoredTiles(store, wanted, this.shownTiles);
    this.pendingCount = plan.pendingCount;
    const meshesByTile = plan.contents;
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
    const center: [number, number, number] = [0, 0, 0];
    this.depthBias = settings.depthBias(context.planningZoom);
    const hiddenModelIDs = this.hiddenModelIDs();
    this.cuts.update(hiddenModelIDs);
    // Drawn, in view or not: their buildings go.
    state.drawnModelIDs = this.modelIDs(drawn.flatMap((tile) => meshesByTile.get(tileKey(tile.tile)) ?? []));
    state.hiddenDrawnModelIDs = hiddenModelIDs.size === 0 ? noModelIDs : new Set([...hiddenModelIDs].filter((id) => state.drawnModelIDs.has(id)));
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
      const isRising = heightScale < 1;
      const cut = this.cuts.cut(mesh);
      if (cut?.models.length === 0) continue;
      const item: DrawItem = { mesh, model, isRising, cut, runs: [] };
      // A standing tile's shadow meshes cast, in the camera's view or not: a
      // shadow falls where its model is not. The models without one stand in
      // for buildings, which cast for them (`BuildingExtrusionSubsystem`).
      if (!isRising && mesh.shadow !== undefined && (cut?.models ?? mesh.models).some((m) => m.shadow !== undefined)) {
        this.casterItems.push({ mesh, cut, tileToWorld: placement.modelMatrix, model });
        casterKeys.add(`${this.meshIdentity(cut ?? mesh)}|${worldWrap}`);
      }
      if (this.frustum.isSphereVisible(center, radius)) this.addDrawItem(item);
    }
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

  /** A tile in the world pass: every model left of it, every triangle of a tile with no model table. */
  private addDrawItem(item: DrawItem): void {
    const { mesh } = item;
    item.runs = mesh.models.length === 0 ? [0, Math.floor(mesh.indexCount / 3), 0] : modelRuns(item.cut?.models ?? mesh.models);
    if (item.runs.length === 0) return;
    this.drawItems.push(item);
  }

  /** The models' hour and the world pass's records. */
  prepareGPU(context: FrameContext): void {
    if (this.drawItems.length > 0) {
      const { scene, darkness } = this.settings();
      ModelTileFrameLighting.write(this.lighting, scene, darkness, context.planningZoom, this.input().flatRenderState);
      this.pipelines.writeModelTileLighting(this.lighting);
    }
    this.records = this.drawItems.map((item) => this.writeRecord(context, item.model, this.depthBias));
  }

  contributeAvailability(availability: { sceneModelsEnabled: boolean }): void {
    availability.sceneModelsEnabled ||= this.drawItems.length > 0;
  }

  encode(layer: RenderLayer, pass: GPURenderPassEncoder, context: FrameContext): void {
    if (layer === "sceneModels") this.drawModels(pass, context);
    else this.drawCasters(pass, context);
  }

  private meshIdentity(mesh: ModelTileMesh | ModelTileCut): number {
    let identity = this.meshIdentities.get(mesh);
    if (identity === undefined) {
      identity = this.nextMeshIdentity++;
      this.meshIdentities.set(mesh, identity);
    }
    return identity;
  }

  /**
   * The models' own shadows in a window of the shadow map: their shadow
   * meshes depth-only from the light's camera, both faces, with no fragment
   * stage. A pass that only adds casters over the slice it keeps has these
   * in it already (a change of them clears the slice), and a pass that
   * draws a region again draws them over it.
   */
  prepareShadowGPU(layer: RenderLayer, context: FrameContext): void {
    this.casterDraws.length = 0;
    if (this.casterItems.length === 0) return;
    const slot = ShadowCascadeAtlas.slotOfCasterLayer(layer);
    const shadows = this.frame.shadows.frameState;
    if (slot === undefined || shadows === undefined) return;
    const lightProjectionView = ShadowFrameState.lightProjectionView(shadows, slot);
    if (lightProjectionView === undefined) return;
    const plan = ShadowFrameState.casterPass(shadows, slot);
    if (plan?.added !== undefined && plan.region === undefined) return;
    const culling = plan?.region?.cullingProjectionView ?? lightProjectionView;
    for (const { mesh, cut, tileToWorld, model } of this.casterItems) {
      if (mesh.isDestroyed || mesh.shadow === undefined) continue;
      const runs = modelShadowRuns(cut?.models ?? mesh.models, mat4Multiply(this.composed, culling, tileToWorld), tileToWorld, plan?.hole);
      if (runs.length === 0) continue;
      const matrix = mat4Multiply(new Float64Array(16), lightProjectionView, model);
      this.casterDraws.push({ shadow: mesh.shadow, runs, record: this.writeRecord(context, matrix, 0) });
    }
  }

  private drawCasters(pass: GPURenderPassEncoder, context: FrameContext): void {
    if (this.casterDraws.length === 0) return;
    pass.setPipeline(this.pipelines.pipelines.modelTileCaster);
    pass.setBindGroup(0, this.pipelines.emptyGroup);
    pass.setBindGroup(1, context.drawParameters.bindGroup(this.pipelines.standingDrawLayout));
    for (const { shadow, runs, record } of this.casterDraws) {
      pass.setVertexBuffer(0, shadow.vertexBuffer);
      pass.setIndexBuffer(shadow.indexBuffer, "uint32");
      for (let i = 0; i < runs.length; i += runStride) pass.drawIndexed(runs[i + 1]! * 3, 1, runs[i]! * 3, runFirstVertex(runs[i + 2]!), record);
    }
  }

  /**
   * The models in the world pass: opaque, depth tested and written, raising
   * the surface mask bit where they land, nearer in depth than they stand by
   * the bias at the camera's zoom, lit by the frame's hour. A tile binds its
   * buffers and its texture array, if it has one, once and draws its culled
   * triangles in one indirect call, or its runs of models one call each.
   */
  private drawModels(pass: GPURenderPassEncoder, context: FrameContext): void {
    if (this.drawItems.length === 0) return;
    const p = this.pipelines.pipelines;
    const records = this.records;
    pass.setBindGroup(0, this.frame.bindGroup());
    pass.setBindGroup(1, context.drawParameters.bindGroup(this.pipelines.standingDrawLayout));
    pass.setBindGroup(3, this.pipelines.modelTileLightingGroup);
    pass.setStencilReference(TileSourceStencilPriority.surfaceMaskBit);
    // The tiles of a pipeline together: the standing ones, then the rising ones with what is below the ground dropped.
    for (const pipeline of [p.modelTile, p.compactModelTile, p.modelTileClipped, p.compactModelTileClipped]) {
      let selected = false;
      this.drawItems.forEach((item, i) => {
        const { isCompact, textureGroup } = item.mesh;
        const own = item.isRising ? (isCompact ? p.compactModelTileClipped : p.modelTileClipped) : isCompact ? p.compactModelTile : p.modelTile;
        if (own !== pipeline) return;
        if (!selected) {
          pass.setPipeline(pipeline);
          selected = true;
        }
        pass.setBindGroup(2, textureGroup ?? this.pipelines.emptyGroup);
        pass.setVertexBuffer(0, item.mesh.vertexBuffer);
        pass.setIndexBuffer(item.mesh.indexBuffer, item.mesh.indexFormat);
        for (let run = 0; run < item.runs.length; run += runStride) {
          const third = item.runs[run + 2]!;
          // The model's height rides above the record in the instance index: a draw of a model says how tall it is.
          pass.drawIndexed(item.runs[run + 1]! * 3, 1, item.runs[run]! * 3, runFirstVertex(third), records[i]! + runDrawHeight(third) * 2 ** drawRecordBits);
        }
      });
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
   * let go and the rise started again, the pipelines kept.
   */
  replaceArchive(store: VersionedTileStore<ModelTileMesh> | undefined, uploader: ModelTileUploader | undefined): void {
    this.uploader?.destroy();
    this.store?.destroy();
    this.store = store;
    this.uploader = uploader;
    this.drawItems = [];
    this.casterItems = [];
    this.casterDraws.length = 0;
    this.rise.reset();
  }

  /** Lets go of every loaded tile and restarts the rise. */
  destroy(): void {
    this.uploader?.destroy();
    this.store?.destroy();
    this.rise.reset();
  }
}
