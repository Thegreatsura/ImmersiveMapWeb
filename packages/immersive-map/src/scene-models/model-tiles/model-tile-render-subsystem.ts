// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * Draws the models of the map's tiles, a port of the Swift
 * `ModelTileRenderSubsystem` and `ModelTileDrawer`. The models of a place
 * come with its buildings (`BuildingTile.models`), so they have no tiles,
 * no store and no planner of their own: each frame the subsystem takes the
 * tiles the buildings' coverage placed
 * (`BuildingExtrusionSubsystem.placements`) and draws the models of each in
 * the scene models' layer, over the ground and in the cells its tile's
 * buildings draw in. Of the tiles beside the view it draws the models that
 * reach into it (`besidePlacements`). Like the buildings, they draw on the
 * flat map only.
 *
 * A tile's models are one mesh in the tile's space, so a tile is one draw
 * call under the matrix the map's own buildings of that tile take. No model
 * is drawn or culled by itself. A tile at the view's edge draws only the
 * cells of it the camera may see, and a tile partly under finer ones the
 * models of the ground they leave it, a call for every run of consecutive
 * ones (model-tile-cells.ts).
 *
 * The parts a tile's generated houses repeat (`ModelTileInstanceMesh`) draw
 * in place of those houses' painted pieces, a draw for every run of
 * placements of one shape, under the tile's own record: a house draws its
 * parts where the runs the frame draws hold its first index, so the cells,
 * the finer tiles and the hidden models choose the parts as they choose the
 * pieces. A frame takes the parts within its limits
 * (`ModelPartLimits`, `deferredParts`), the tiles in view first and the
 * nearest first. The houses of a tile past a limit are left out that frame,
 * and the buildings' boxes stand for them, as they do in a tile of a layered
 * zoom and in one finer than the camera's zoom.
 *
 * The models draw where the settings turn them on (`BuildingModelsSettings.isEnabled`), from
 * their zoom on (`BuildingModelsSettings.minimumZoom`). A tile comes up out of
 * the ground whole (`ExtrusionRise`), and one taking over the ground of
 * standing models, another zoom's, or of standing buildings keeps their
 * height. The ids of the models of a drawn tile go
 * into the frame (`SceneModelFrameState.drawnModelIDs`), and the buildings'
 * drawer leaves out the buildings that name them, in the same frame.
 *
 * Updates after the scene models' subsystem, which starts the frame's
 * model state over, and after the buildings', whose placements and height
 * the models take. Once a tile stands, the models of it that stand in for
 * no building cast by the shadow meshes the tile carries for them. The
 * others cast nothing: their buildings cast for them
 * (`BuildingExtrusionSubsystem`), and not the ones of a model the app has
 * hidden (`SceneModelFrameState.hiddenDrawnModelIDs`). The map keeps its
 * slices while the casters stay the same (`shadowCasterSignature`).
 *
 * The models the app has hidden (`ModelTileCuts`) are left out: the tile
 * draws what is left of it, and its buildings stay left out for all of its
 * models, the hidden ones too, since the app stands a model of its own there.
 */

import { Frustum } from "../../camera/frustum.ts";
import type { ViewMode } from "../../camera/view-mode.ts";
import { cellMaskUnion, type CellMask, cellMaskKey, maskHasCell } from "../../buildings/building-tile-cells.ts";
import { deepestLayeredBuildingZoom } from "../../buildings/building-tile-zooms.ts";
import type { ModelPartLimits } from "../../configuration/building-tiles-settings.ts";
import type { SceneSettings } from "../../configuration/scene-settings.ts";
import { type Mat4, mat4Multiply } from "../../math/matrix.ts";
import type { Vec3 } from "../../math/vec.ts";
import type { FlatRenderState } from "../../presentation/resolved-presentation-state.ts";
import type { RenderLayer } from "../../render/core/render-layer.ts";
import type { SceneModelFrameState } from "../../render/core/scene-model-frame-state.ts";
import type { FrameContext, RenderSubsystem } from "../../render/frame-engine.ts";
import { ShadowCascadeAtlas } from "../../shadows/shadow-cascade-atlas.ts";
import { ShadowFrameState } from "../../shadows/shadow-frame-state.ts";
import { TileSourceStencilPriority } from "../../tile/drawers/depth-rank.ts";
import { type VisibleTile, visibleTileKey } from "../../tile/placement/place-tile.ts";
import { squaresOverlap, type StandingFrame } from "../../tile/subsystems/standing-frame.ts";
import { boxMayShow } from "../../tile/visibility/quarter-frustum.ts";
import { ExtrusionRise } from "../../utils/extrusion-rise.ts";
import type { ModelPipelines } from "../pipelines/model-pipelines.ts";
import { ModelTileFrameLighting } from "./lighting/model-tile-frame-lighting.ts";
import { type ModelTileRun, buildingCellRuns, runIntersection, runsWithin, visibleCellRuns } from "./model-tile-cells.ts";
import { type ModelTileCut, ModelTileCuts } from "./model-tile-hiding.ts";
import type { ModelTileInstanceMesh, ModelTileMesh } from "./model-tile-mesh.ts";
import { deferredParts, type ModelPartBatch, type ModelPartCandidate } from "./model-tile-parts.ts";
import { modelTilePlacement } from "./model-tile-placement.ts";
import { modelShadowRuns } from "./model-tile-shadow-runs.ts";

/** A building tile as the models read it: the square it is drawn in, the cells of it that draw, and the models it carries. */
export interface ModelTilePlacement {
  readonly placeIn: VisibleTile;
  /** The cells the tile draws in (building-tile-cells.ts): fewer than all for a tile partly under finer ones. */
  readonly cells: CellMask;
  readonly tile: { readonly models: ModelTileMesh | undefined };
}

/** What the model tiles read of the frame being drawn. */
export interface ModelTileFrameInput {
  readonly renderSurfaceMode: ViewMode;
  readonly planningZoom: number;
  readonly flatRenderState: FlatRenderState;
  /** The eye in the flat render world. */
  readonly cameraEye: Vec3;
  readonly projectionView: Mat4;
  readonly timeSeconds: number;
  /** The building tiles the frame places, the models of each with it (`BuildingExtrusionSubsystem.placements`). */
  readonly placements: readonly ModelTilePlacement[];
  /** The tiles beside the view, drawn for the models that reach into it and the shadows they throw there (`BuildingExtrusionSubsystem.besidePlacements`). */
  readonly besidePlacements: readonly ModelTilePlacement[];
  /** The building tiles standing this frame, and since when (`BuildingExtrusionSubsystem.standing`). */
  readonly standingBuildings: readonly StandingBuildings[];
}

/** How the models draw, read each frame so a change of the bias, of the zoom or of the hour applies live. */
export interface ModelTileDrawSettings {
  /** Whether the models draw at all (`BuildingModelsSettings.isEnabled`). With them off every building stands as a plain box. */
  readonly isOn: boolean;
  /** The camera zoom the models draw from (`BuildingModelsSettings.minimumZoom`). */
  readonly minimumZoom: number;
  /** `ExtrusionSettings.riseSeconds`. */
  readonly riseSeconds: number;
  /** `modelDepthBias` at a camera zoom. */
  depthBias(zoom: number): number;
  /** The models' lighting, the sun and the colours of the sky. */
  readonly scene: Pick<SceneSettings, "modelLighting" | "light" | "fog">;
  /** How dark it is: the app's darkness, or the style's. */
  readonly darkness: number;
  /** The limits of a frame's parts (`BuildingTilesSettings.partLimits`). */
  readonly partLimits: Pick<ModelPartLimits, "frameTriangles" | "framePlacements" | "frameDrawCalls">;
}

/** The buildings of one square of the ground, and the time they began to rise at. */
export interface StandingBuildings {
  readonly placeIn: VisibleTile;
  readonly since: number;
}

const noModelIDs: ReadonlySet<string> = new Set();
const noMeshes: ReadonlySet<ModelTileMesh> = new Set();

function sameSet<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}

function sameCells(a: ReadonlyMap<ModelTileMesh, CellMask>, b: ReadonlyMap<ModelTileMesh, CellMask>): boolean {
  if (a.size !== b.size) return false;
  for (const [mesh, { low, high }] of a) {
    const other = b.get(mesh);
    if (other === undefined || other.low !== low || other.high !== high) return false;
  }
  return true;
}

interface DrawItem {
  readonly mesh: ModelTileMesh;
  /** The stored positions into the flat world, lowered while the tile comes up out of the ground. */
  readonly model: Mat4;
  /** Whether the tile is still partly under the ground, coming up: what is below the ground is not drawn. */
  readonly isRising: boolean;
  /** What is left of the tile when the app has hidden some of its models. */
  readonly cut: ModelTileCut | undefined;
  /** The world pass's runs of the tile's indices, `undefined` for the whole tile in one draw. */
  readonly runs: readonly ModelTileRun[] | undefined;
  /** The parts of the tile's houses the frame draws, `undefined` for a tile without any and for one whose parts the frame leaves out. */
  readonly parts: ModelTileInstanceMesh | undefined;
}

/** The tile's bounds are in tile space, its vertices relative to the box. */
interface CasterItem {
  readonly mesh: ModelTileMesh;
  /** The models of the tile that draw: without the hidden ones, in the cells the tile draws in. */
  readonly models: ModelTileMesh["models"];
  readonly tileToWorld: Mat4;
  readonly model: Mat4;
  /** The parts that cast for some of the tile's models, `undefined` for none. */
  readonly parts: ModelTileInstanceMesh | undefined;
}

/**
 * A tile's shadow meshes in the window being rendered: their runs under the
 * draw's record, and the draws of the parts that cast in place of some.
 */
interface CasterDraw {
  readonly shadow: NonNullable<ModelTileMesh["shadow"]>;
  readonly runs: readonly ModelTileRun[];
  readonly record: number;
  readonly parts: ModelTileInstanceMesh | undefined;
  readonly batches: readonly ModelPartBatch[];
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
  private readonly cuts = new ModelTileCuts();
  /** The models' ids of the meshes last drawn (`modelIDs`), each mesh with the cells it drew in. */
  private namedModels: { readonly cells: ReadonlyMap<ModelTileMesh, CellMask>; readonly deferred: ReadonlySet<ModelTileMesh>; readonly ids: ReadonlySet<string> } = { cells: new Map(), deferred: noMeshes, ids: new Set() };

  constructor(
    private readonly pipelines: ModelPipelines,
    private readonly frame: StandingFrame,
    private readonly settings: () => ModelTileDrawSettings,
    private readonly input: () => ModelTileFrameInput,
    private readonly sceneModelState: SceneModelFrameState,
    /** The ids of the models the app has hidden, read each frame. */
    private readonly hiddenModelIDs: () => ReadonlySet<string> = () => noModelIDs,
  ) {}

  /** Whether a tile is still rising: the frames keep coming. */
  get isActive(): boolean {
    return this.rise.isAnimating;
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
    const input = this.input();
    const settings = this.settings();
    // Below their zoom, and on a map with the models off, they draw nothing
    // and stand in for no building: the buildings stay whole.
    const isRaised = settings.isOn && input.renderSurfaceMode === "flat" && context.planningZoom >= settings.minimumZoom;
    const placed = isRaised ? [...input.placements, ...input.besidePlacements].flatMap(({ placeIn, cells, tile }) => (tile.models === undefined || tile.models.isDestroyed ? [] : [{ placeIn, cells, mesh: tile.models }])) : [];
    let drawn = placed;
    const hiddenModelIDs = this.hiddenModelIDs();
    const deferred = this.deferredParts(drawn, input, context.planningZoom, settings.partLimits, hiddenModelIDs);
    // A tile of houses with parts alone has nothing left to draw. A mixed
    // one keeps its other models and their shadows.
    if (deferred.size > 0) drawn = drawn.filter(({ mesh }) => !(deferred.has(mesh) && mesh.hasOnlyPartOwners));
    const drawnTiles = drawn.map((p) => p.placeIn);
    const state = this.sceneModelState;
    const time = input.timeSeconds;
    // A tile takes the height of the tiles of another zoom it comes in over. A
    // model coming in over standing buildings replaces them at their height,
    // at once.
    this.rise.advance(drawnTiles, time, settings.riseSeconds, squaresOverlap, (tile) => {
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
    this.cuts.update(hiddenModelIDs, deferred);
    // Drawn, in view or not: their buildings go. The houses whose parts
    // the frame leaves out keep theirs. A tile partly under finer ones
    // answers for the models of its own cells alone, or a building over a
    // finer tile without its model would go with nothing in its place.
    state.drawnModelIDs = this.modelIDs(drawn, deferred);
    state.hiddenDrawnModelIDs = hiddenModelIDs.size === 0 ? noModelIDs : new Set([...hiddenModelIDs].filter((id) => state.drawnModelIDs.has(id)));
    for (const { placeIn, cells, mesh } of drawn) {
      // Without the models the app has hidden, and not at all when those are all it holds.
      const cut = this.cuts.cut(mesh);
      if (cut?.models.length === 0) continue;
      // Of a tile partly under finer ones, the models in the cells the buildings draw in.
      const inCells = buildingCellRuns(mesh.models, cells);
      const own = runsWithin(cut?.runs, inCells);
      if (own?.length === 0) continue;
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
      // A standing tile's shadow meshes cast, in the camera's view or not: a
      // shadow falls where its model is not. The models without one stand in
      // for buildings, which cast for them (`BuildingExtrusionSubsystem`).
      // The parts a frame leaves out neither draw nor cast.
      const parts = deferred.has(mesh) ? undefined : mesh.instances;
      const left = cut?.models ?? mesh.models;
      const casting = inCells === undefined ? left : left.filter((m) => maskHasCell(cells, m.buildingCell));
      if (!isRising && mesh.shadow !== undefined && casting.some((m) => m.shadow !== undefined)) {
        this.casterItems.push({ mesh, models: casting, tileToWorld: placement.modelMatrix, model, parts: parts?.casts === true ? parts : undefined });
        casterKeys.add(`${this.meshIdentity(cut ?? mesh)}|${worldWrap}|${cellMaskKey(cells)}`);
      }
      if (!this.frustum.isSphereVisible(center, radius)) continue;
      // Of a tile at the view's edge, the cells the camera may see. The
      // depth is not tested, as for the buildings' quarters: a model is drawn
      // nearer than it stands (`depthBias`). A tile coming up out of the
      // ground stands lowered, so its cells are tested from there up to where
      // they will stand.
      const { origin, scale } = placement;
      const visible = visibleCellRuns(mesh.cells, ({ boundsMinimum: lo, boundsMaximum: hi }) =>
        boxMayShow(input.projectionView, origin[0] + lo[0] * scale, origin[1] + lo[1] * scale, lo[2] * scale - depth, origin[0] + hi[0] * scale, origin[1] + hi[1] * scale, hi[2] * scale),
      );
      const runs = runsWithin(own, visible);
      if (runs?.length === 0) continue;
      this.drawItems.push({ mesh, model, isRising, cut, runs, parts });
    }
    state.hasDrawnModels ||= this.drawItems.length > 0;
  }

  /**
   * The tiles whose houses with parts the frame leaves to the buildings'
   * boxes (`deferredParts`): the ones of a layered zoom, the ones finer than
   * the camera's zoom, and the ones past the frame's limits. A finer tile
   * may stand in for a coarser one on its way while the camera pulls back,
   * and its parts do not outlast the zoom they are made for.
   */
  private deferredParts(
    drawn: readonly { readonly placeIn: VisibleTile; readonly mesh: ModelTileMesh }[],
    input: ModelTileFrameInput,
    cameraZoom: number,
    limits: ModelTileDrawSettings["partLimits"],
    hidden: ReadonlySet<string>,
  ): ReadonlySet<ModelTileMesh> {
    const candidates: ModelPartCandidate<ModelTileMesh>[] = [];
    for (const { placeIn, mesh } of drawn) {
      const load = mesh.partLoad;
      if (load === undefined) continue;
      const { tile } = mesh;
      const square = [placeIn.tile.z, placeIn.tile.x, placeIn.tile.y, placeIn.worldWrap] as const;
      if (tile.z <= deepestLayeredBuildingZoom || cameraZoom < tile.z) {
        candidates.push({ key: mesh, load, isEligible: false, isVisible: false, rangeSquared: 0, square });
        continue;
      }
      const { origin, scale } = modelTilePlacement(tile, placeIn.worldWrap, input.flatRenderState);
      const lo = mesh.boundsMinimum;
      const hi = mesh.boundsMaximum;
      const x0 = origin[0] + lo[0] * scale, y0 = origin[1] + lo[1] * scale, z0 = lo[2] * scale;
      const x1 = origin[0] + hi[0] * scale, y1 = origin[1] + hi[1] * scale, z1 = hi[2] * scale;
      const dx = (x0 + x1) / 2 - input.cameraEye[0];
      const dy = (y0 + y1) / 2 - input.cameraEye[1];
      const dz = (z0 + z1) / 2 - input.cameraEye[2];
      candidates.push({ key: mesh, load, isEligible: true, isVisible: boxMayShow(input.projectionView, x0, y0, z0, x1, y1, z1), rangeSquared: dx * dx + dy * dy + dz * dz, square });
    }
    return candidates.length === 0 ? noMeshes : deferredParts(candidates, limits, hidden);
  }

  /**
   * The ids of the models `meshes` draw, joined once and kept while the same
   * tiles draw in the same cells with the same ones deferred. Only the houses a frame takes
   * the parts of leave their buildings out.
   */
  private modelIDs(drawn: readonly { readonly cells: CellMask; readonly mesh: ModelTileMesh }[], deferred: ReadonlySet<ModelTileMesh>): ReadonlySet<string> {
    const cells = new Map<ModelTileMesh, CellMask>();
    for (const { mesh, cells: own } of drawn) cells.set(mesh, cellMaskUnion(cells.get(mesh) ?? own, own));
    const last = this.namedModels;
    if (!sameCells(cells, last.cells) || !sameSet(deferred, last.deferred)) {
      const ids = new Set<string>();
      for (const [mesh, own] of cells) {
        const owners = deferred.has(mesh) ? mesh.partLoad?.owners : undefined;
        for (const { id, buildingCell } of mesh.models) if (maskHasCell(own, buildingCell) && owners?.has(id) !== true) ids.add(id);
      }
      this.namedModels = { cells, deferred, ids };
    }
    return this.namedModels.ids;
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
    for (const { mesh, models, tileToWorld, model, parts } of this.casterItems) {
      if (mesh.isDestroyed || mesh.shadow === undefined) continue;
      const casting = modelShadowRuns(models, mat4Multiply(this.composed, culling, tileToWorld), tileToWorld, plan?.hole);
      if (casting.length === 0) continue;
      // The models that cast by parts leave their own shadow meshes out.
      const runs = parts === undefined ? casting : runIntersection(casting, parts.ordinaryShadows);
      const batches = parts?.batches(casting, true) ?? [];
      if (runs.length === 0 && batches.length === 0) continue;
      const matrix = mat4Multiply(new Float64Array(16), lightProjectionView, model);
      this.casterDraws.push({ shadow: mesh.shadow, runs, record: this.writeRecord(context, matrix, 0), parts, batches });
    }
  }

  private drawCasters(pass: GPURenderPassEncoder, context: FrameContext): void {
    if (this.casterDraws.length === 0) return;
    const p = this.pipelines.pipelines;
    const draws = context.drawParameters.bindGroup(this.pipelines.standingDrawLayout);
    if (this.casterDraws.some(({ runs }) => runs.length > 0)) {
      pass.setPipeline(p.modelTileCaster);
      pass.setBindGroup(0, this.pipelines.emptyGroup);
      pass.setBindGroup(1, draws);
      for (const { shadow, runs, record } of this.casterDraws) {
        if (runs.length === 0) continue;
        pass.setVertexBuffer(0, shadow.vertexBuffer);
        pass.setIndexBuffer(shadow.indexBuffer, "uint32");
        for (const [start, end] of runs) pass.drawIndexed(end - start, 1, start, 0, record);
      }
    }
    if (this.casterDraws.every(({ batches }) => batches.length === 0)) return;
    pass.setPipeline(p.modelTileInstancedCaster);
    pass.setBindGroup(0, this.pipelines.emptyGroup);
    pass.setBindGroup(1, draws);
    for (const { parts, batches, record } of this.casterDraws) {
      if (parts !== undefined) this.drawParts(pass, parts, batches, record);
    }
  }

  /**
   * The draws of a tile's parts under the tile's record. An instance's
   * number says both the record and the placement
   * (`instancedModelTileVertex`): the record's times the placements the
   * tile holds, plus the placement's. A draw whose instances would pass
   * what 32 bits hold is left out.
   */
  private drawParts(pass: GPURenderPassEncoder, parts: ModelTileInstanceMesh, batches: readonly ModelPartBatch[], record: number): void {
    if (batches.length === 0) return;
    const first = record * parts.placementCount;
    if (first + parts.placementCount > 0xffff_ffff) return;
    pass.setBindGroup(2, this.pipelines.modelPartsGroup(parts));
    pass.setVertexBuffer(0, parts.vertexBuffer);
    pass.setIndexBuffer(parts.indexBuffer, "uint32");
    for (const batch of batches) pass.drawIndexed(batch.indexCount, batch.instanceCount, batch.firstIndex, 0, first + batch.firstInstance);
  }

  /**
   * The models in the world pass: opaque, depth tested and written, raising
   * the surface mask bit where they land, nearer in depth than they stand by
   * the bias at the camera's zoom, lit by the frame's hour. A tile binds its
   * buffers once and draws in one call, or in one for each of its runs when
   * only a part of it draws. In a tile with parts the houses that have them
   * are left out of that draw, and their parts draw after it, by the same
   * runs.
   */
  private drawModels(pass: GPURenderPassEncoder, context: FrameContext): void {
    if (this.drawItems.length === 0) return;
    const p = this.pipelines.pipelines;
    const records = this.records;
    pass.setBindGroup(0, this.frame.bindGroup());
    pass.setBindGroup(1, context.drawParameters.bindGroup(this.pipelines.standingDrawLayout));
    pass.setBindGroup(3, this.pipelines.modelTileLightingGroup);
    pass.setStencilReference(TileSourceStencilPriority.surfaceMaskBit);
    // The tiles of a pipeline together: the standing ones, then the rising
    // ones with what is below the ground dropped, the painted pieces before
    // the parts in each.
    for (const rising of [false, true]) {
      let selected = false;
      this.drawItems.forEach(({ mesh, isRising, runs }, i) => {
        if (isRising !== rising || mesh.vertexBuffer === undefined || mesh.indexBuffer === undefined) return;
        // Of a tile with parts, the models that draw by their own pieces.
        const own = mesh.instances === undefined ? runs : runIntersection(runs ?? [[0, mesh.indexCount]], mesh.instances.ordinary);
        if (own?.length === 0) return;
        if (!selected) {
          pass.setPipeline(rising ? p.modelTileClipped : p.modelTile);
          pass.setBindGroup(2, this.pipelines.emptyGroup);
          selected = true;
        }
        pass.setVertexBuffer(0, mesh.vertexBuffer);
        pass.setIndexBuffer(mesh.indexBuffer, "uint32");
        if (own === undefined) pass.drawIndexed(mesh.indexCount, 1, 0, 0, records[i]!);
        else for (const [start, end] of own) pass.drawIndexed(end - start, 1, start, 0, records[i]!);
      });
      selected = false;
      this.drawItems.forEach(({ isRising, runs, parts }, i) => {
        if (isRising !== rising || parts === undefined) return;
        const batches = parts.batches(runs);
        if (batches.length === 0) return;
        if (!selected) {
          pass.setPipeline(rising ? p.modelTileInstancedClipped : p.modelTileInstanced);
          selected = true;
        }
        this.drawParts(pass, parts, batches, records[i]!);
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

  /** Starts the rise over. The tiles are the buildings' to let go of. */
  destroy(): void {
    this.rise.reset();
  }
}
