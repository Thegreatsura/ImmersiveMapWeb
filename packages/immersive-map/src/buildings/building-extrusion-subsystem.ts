// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The map's buildings from zoom 11 on, a port of the Swift
 * `BuildingExtrusionRenderSubsystem` and `BuildingExtrusionDrawer`: opaque
 * geometry straight into the world pass, before the ground, which then fails
 * its depth test under them, and the same geometry depth-only from the
 * light's camera into each window of the shadow map whose pass runs. The
 * buildings of a map tile come with it and draw where the frame draws its
 * ground (`placementsOnGround`), a stand-in's with it, and near the eye the
 * closer ones of a store of their own take their ground from the map's
 * deepest tiles as they come in (`CloserBuildingTiles`). Never two tiles
 * stand over one ground, so nothing keeps tiles apart per pixel, and a
 * building casts once a window. A map without a source of buildings draws
 * none.
 *
 * A tile carries the models of its place (`BuildingTile.models`), which the
 * model tiles' subsystem draws in the squares and the cells planned here
 * (`placements`). A tile with models and no building is placed as any other
 * and has nothing of the buildings' to draw. The tiles beside the view
 * (`besidePlacements`) are there for their models: their buildings draw and
 * cast nothing, and rise with the rest, so they stand when the view reaches
 * them.
 *
 * The buildings a drawn model stands in for
 * (`SceneModelFrameState.drawnModelIDs`) are left out of the world pass of
 * the same frame, and cast for the models by their faces turned away from
 * the light alone: the shadow map then holds the far side of such a
 * building, its model stands before it and is not in its shadow, and the
 * ground and the neighbours behind are. The ones of a model the app has
 * hidden (`hiddenDrawnModelIDs`) cast nothing. The tile still draws in one
 * call a run, from a working index buffer without them
 * (`HiddenBuildingIndexBuffers`, filled by a compute pass in `prepareGPU`).
 * Until its model draws a building stands as any other, so there is never a
 * frame with neither and none with both.
 *
 * The buildings stand from a camera zoom on
 * (`ExtrusionSettings.buildingsMinimumZoom`). Each tile's grow out of the
 * flat map from the frame they first stand in (`ExtrusionRise`), their
 * shadows with them in steps (`riseShadowSteps`), and a tile taking over from
 * the tiles that drew there keeps their height. Short of that zoom, in tiles
 * coarser than the ones that rise, and under a style that raises no
 * building, they lie flat on the ground and cast nothing.
 *
 * A placement draws one call for every run of consecutive cells it draws
 * (`BuildingPlacement.cells`). The world pass leaves out the quarters out
 * of the camera's view, and each window's casters the quarters outside the
 * window's square in the light's view (`visibleQuarters`), and the far
 * window's casters the quarters inside its caster hole
 * (`ShadowCasterPassPlan.hole`). A pass that only adds casters over its kept
 * slice draws those alone (`ShadowCasterPassPlan.added`), and a pass that
 * clears the region the casters that left covered draws every caster over
 * that region. On the ground relief each building stands level at the
 * terrain's height under its anchor (`BuildingReliefLifts`,
 * tile-extruded.wgsl `kExtrudedRelief`), its tile's lifts bound at group 3.
 *
 * It updates before the model tiles, whose models take the height of the
 * buildings they come in over (`standing`), and before the labels, which
 * read how far the roofs have risen (`riseOver`).
 */

import { ImmersiveMapProjection } from "../geo/immersive-map-projection.ts";
import { type Mat4, mat4Multiply } from "../math/matrix.ts";
import type { RenderLayer } from "../render/core/render-layer.ts";
import type { SceneModelFrameState } from "../render/core/scene-model-frame-state.ts";
import type { FrameContext, RenderSubsystem } from "../render/frame-engine.ts";
import { ShadowCascadeAtlas } from "../shadows/shadow-cascade-atlas.ts";
import { ShadowFrameState } from "../shadows/shadow-frame-state.ts";
import { type ShadowCasterKeyPlacement, type ShadowCasterPassPlan, ShadowMapReuseController } from "../shadows/shadow-map-reuse-controller.ts";
import type { ExtrusionSettings } from "../configuration/scene-settings.ts";
import type { StandingBuildings } from "../scene-models/model-tiles/model-tile-render-subsystem.ts";
import { TileSourceStencilPriority } from "../tile/drawers/depth-rank.ts";
import type { VersionedTileStore } from "../tile/loading/versioned/versioned-tile-store.ts";
import { visibleTileKey, type VisibleTile } from "../tile/placement/place-tile.ts";
import { BUILDING_LIFT_UNIFORM_BYTES, type StandingPipelines } from "../tile/pipelines/standing-pipelines.ts";
import { squaresOverlap, standingCeiling, type StandingFrame, type StandingFrameState } from "../tile/subsystems/standing-frame.ts";
import type { Tile } from "../tile/tile.ts";
import { quartersOutsideDisc, visibleQuarters } from "../tile/visibility/quarter-frustum.ts";
import { ExtrusionRise } from "../utils/extrusion-rise.ts";
import { CloserBuildingTiles } from "../wasm/frame_wasm/frame_wasm.js";
import { type BuildingPlacement, type BuildingRise, buildingUnitsPerMetre, coarsestRaisedZoom, placementsOnGround, placementsWithCloser, riseOver } from "./building-coverage.ts";
import { BuildingIndexCopier } from "./building-index-copier.ts";
import { type BuildingLifts, BuildingReliefLifts } from "./building-relief-lifts.ts";
import type { BuildingTile } from "./building-tile.ts";
import { type CellMask, cellMaskIntersection, cellRuns, cellsOfQuarters, isEmptyMask, quartersOfCells } from "./building-tile-cells.ts";
import { HiddenBuildingIndexBuffers, type HiddenBuildingIndices } from "./hidden-building-index-buffers.ts";

/** The caster identity of a tile drawing nothing: every building of it is hidden. */
const hiddenWhole = {};

/**
 * The share of their height the buildings lying flat draw at: off zero, since
 * the roofs' normals come out of the scaled matrix, and far under what shows.
 * A tile on its way up is kept off zero by it too.
 */
const flatHeightScale = 0.001;

/**
 * How many times the shadow map is drawn again while a tile rises: its
 * shadows grow in these steps (every 0.1 s over a rise of 0.6 s), not
 * every frame, so a frame of a rising city pays for a caster pass only now
 * and then. Not in Swift, which draws the casters again every frame of the
 * rise. A step adds over the kept shadow map the
 * tiles that rose alone (`ShadowCasterPassPlan.added`).
 */
export const riseShadowSteps = 6;

/** One building tile the frame draws. */
interface DrawnTile extends BuildingPlacement {
  /** The share of their height the buildings draw at, kept off zero. */
  readonly heightScale: number;
  /** The same for their shadows, which rise in steps. At 0 nothing is cast. */
  readonly riseStep: number;
  /** Whether the buildings lie on the ground. */
  readonly isFlat: boolean;
  readonly lifts: GPUBindGroup | undefined;
  readonly liftsKey: BuildingLifts | undefined;
}

export class BuildingExtrusionSubsystem implements RenderSubsystem {
  readonly name = "BuildingExtrusion";
  readonly layers: readonly RenderLayer[] = ["buildingExtrusion", "shadowCasters", "farShadowCasters", "groundShadeCasters"];
  private readonly rise = new ExtrusionRise<VisibleTile>(visibleTileKey);
  private drawn: DrawnTile[] = [];
  /** The buildings of the ground as last placed (`StandingFrameState.placementVersion`). */
  private ground: { readonly version: number; readonly placements: readonly BuildingPlacement[] } | undefined;
  /** The closer tiles, as last chosen. */
  private readonly closer = new CloserBuildingTiles();
  /** How far the buildings of each tile drawn have risen, 0 for the ones lying flat. */
  private rises: BuildingRise[] = [];
  private standingTiles: StandingBuildings[] = [];
  private planned: readonly BuildingPlacement[] = [];
  private beside: readonly BuildingPlacement[] = [];
  private tiles = 0;
  private pending = 0;
  private readonly copier: BuildingIndexCopier;
  /** The indices without the buildings of the drawn models: the world pass, and the casters that cast by both faces. */
  private readonly hidden: HiddenBuildingIndexBuffers<BuildingTile>;
  /** The indices without the buildings of the models the app has hidden alone: what casts by its far faces. */
  private readonly casterHidden: HiddenBuildingIndexBuffers<BuildingTile>;
  /** One caster identity for each pair of the two buffers' answers. */
  private readonly casterIdentities = new WeakMap<object, WeakMap<object, object>>();
  private readonly reliefLifts = new BuildingReliefLifts<BuildingTile>();
  /** Each tile's lifts on the GPU, by the lifts they were made from. */
  private liftGroups = new Map<BuildingLifts, { buffer: GPUBuffer; group: GPUBindGroup }>();
  private readonly liftUniform: GPUBuffer;
  private readonly liftUniformStaging = new Float32Array(BUILDING_LIFT_UNIFORM_BYTES / 4);
  /** The group of a draw with no lifts: one lift of 0 under the frame's uniform. */
  private readonly emptyLifts: GPUBindGroup;
  private readonly emptyLiftBuffer: GPUBuffer;
  /** A shadow signature of the lifts: the casters are drawn again when the buildings stand elsewhere. */
  private liftSignature = 0;
  private signature = 0;
  private readonly styleGroups = new WeakMap<BuildingTile, GPUBindGroup>();
  private readonly model: Mat4 = new Float64Array(16);
  private readonly composed: Mat4 = new Float64Array(16);

  constructor(
    private readonly device: GPUDevice,
    private readonly pipelines: StandingPipelines,
    private readonly frame: StandingFrame,
    /** The extrusion settings, read each frame so a change applies to the open map. */
    private readonly extrusion: () => ExtrusionSettings,
    private readonly state: () => StandingFrameState,
    /** The closer tiles' store, asked for every frame: another source set on the open map is another store. `undefined` for a map without a source of buildings. */
    private readonly store: () => VersionedTileStore<BuildingTile> | undefined,
    private readonly models: SceneModelFrameState,
  ) {
    this.copier = new BuildingIndexCopier(device);
    const makeBuffers = () =>
      new HiddenBuildingIndexBuffers<BuildingTile>(({ buffer, geometry }, layout) =>
        this.copier.make({ arena: buffer, firstIndex: geometry.firstIndex, indexFormat: geometry.indexFormat }, layout),
      );
    this.hidden = makeBuffers();
    this.casterHidden = makeBuffers();
    this.liftUniform = device.createBuffer({ label: "building lift", size: BUILDING_LIFT_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.emptyLiftBuffer = device.createBuffer({ label: "building lifts empty", size: 4, usage: GPUBufferUsage.STORAGE });
    this.emptyLifts = this.liftGroup(this.emptyLiftBuffer);
  }

  /**
   * The tiles whose buildings stand this frame, with the step of their rise:
   * the shadow gate's casters. Read once every subsystem has updated, since
   * a tile with buildings left out for a model is another caster.
   */
  get casters(): ShadowCasterKeyPlacement[] {
    this.updateHidden();
    return this.drawn.filter((d) => !d.isFlat).map((d) => this.caster(d));
  }

  /** The building tiles standing this frame, and since when. */
  get standing(): readonly StandingBuildings[] {
    return this.standingTiles;
  }

  /**
   * Every building tile the frame places, the ones with models alone too:
   * the models draw in these squares and cells, over the ground their
   * tile's buildings draw on.
   */
  get placements(): readonly BuildingPlacement[] {
    return this.planned;
  }

  /** The tiles beside the view, placed for their models alone. */
  get besidePlacements(): readonly BuildingPlacement[] {
    return this.beside;
  }

  /** How far the buildings over `tile` have risen, 0 to 1: the share of its roof's height a label on one stands at. */
  riseOver(tile: Tile): number {
    return riseOver(this.rises, tile);
  }

  /** Another number whenever the buildings of a tile are at another height or in another tile: the labels on the roofs follow it. */
  get roofsSignature(): number {
    return this.signature;
  }

  /**
   * The relief's lifts: a lift redraws the shadow map. The rise steps
   * (`riseShadowSteps`) travel in each placement's `riseStep` (`casters`),
   * so a step adds the tiles that rose over the map.
   */
  get shadowRiseSignature(): number {
    return this.liftSignature;
  }

  /** Whether a tile is still rising and the frames have to keep coming. */
  get isRising(): boolean {
    return this.rise.isAnimating;
  }

  /** The closer building tiles the last frame asked for. */
  get tileCount(): number {
    return this.tiles;
  }

  /** The ones of them on their way. */
  get pendingCount(): number {
    return this.pending;
  }

  update(context: FrameContext): void {
    const { groundPlacements, besideBuildings, relief, renderSurfaceMode, timeSeconds } = this.state();
    this.planned = this.planPlacements(context.planningZoom);
    this.beside = renderSurfaceMode === "flat" ? besideBuildings : [];
    // A tile with models alone is placed as any other, and has no building to draw.
    const placements = this.planned.filter(({ tile }) => tile.hasBuildings);
    const extrusion = this.extrusion();
    const cameraRaises = context.planningZoom >= extrusion.buildingsMinimumZoom;
    const coarsestRaised = coarsestRaisedZoom(extrusion.buildingsMinimumZoom);
    const isStanding = ({ tile, placeIn }: BuildingPlacement): boolean => cameraRaises && placeIn.tile.z >= coarsestRaised && !tile.isFlat;
    const stands = placements.map(isStanding);
    // A tile taking over the ground of standing buildings keeps their height.
    // The tiles beside the view rise with the rest, undrawn.
    const beside = this.beside.filter((p) => p.tile.hasBuildings && isStanding(p));
    this.rise.advance(
      [...placements.filter((_, i) => stands[i]), ...beside].map((p) => p.placeIn),
      timeSeconds,
      extrusion.riseSeconds,
      squaresOverlap,
    );
    this.liftSignature = 0;
    // Each tile's lifts over the relief, made once a terrain.
    const lifts = this.reliefLifts.update(
      placements.map((p) => p.tile),
      groundPlacements,
      relief,
    );
    if (relief?.isActive === true && placements.length > 0) {
      this.liftUniformStaging[0] = relief.worldUnitsPerMetre;
      this.liftUniformStaging[1] = relief.datumMetres;
      this.liftUniformStaging[2] = relief.strength;
      this.device.queue.writeBuffer(this.liftUniform, 0, this.liftUniformStaging);
      this.liftSignature = relief.version * 1e-3 + relief.datumMetres * 1e-6 + relief.strength * 1e-2;
    }
    this.standingTiles = [];
    this.rises = [];
    let signature = placements.length;
    this.drawn = placements.map(({ placeIn, cells, tile }, i) => {
      const isFlat = !stands[i];
      const scale = isFlat ? 0 : this.rise.heightScale(placeIn, timeSeconds);
      const tileLifts = lifts[i];
      this.rises.push({ tile: placeIn.tile, rise: scale });
      // A hash of 31 bits: a number the labels' fingerprint holds whole.
      for (const value of [tile.id, cells.low | 0, cells.high | 0, Math.round(scale * 65536)]) signature = (Math.imul(signature, 31) + value) & 0x7fffffff;
      const since = isFlat ? undefined : this.rise.startTime(placeIn);
      if (since !== undefined) this.standingTiles.push({ placeIn, since });
      return {
        placeIn,
        cells,
        tile,
        heightScale: Math.max(scale, flatHeightScale),
        // The shadow map follows the rise in steps, the last one the full height.
        riseStep: Math.floor(scale * riseShadowSteps) / riseShadowSteps,
        isFlat,
        lifts: tileLifts === undefined ? undefined : this.liftsOnGpu(tileLifts),
        liftsKey: tileLifts,
      };
    });
    this.signature = signature;
  }

  /**
   * The buildings over the ground in view: those of the map tiles the frame
   * draws, and where the view falls near the eye the closer ones, each tile
   * as it comes in (`CloserBuildingTiles`). Until then, and where the source
   * has none, the map tile's own stand.
   */
  private planPlacements(cameraZoom: number): readonly BuildingPlacement[] {
    const { groundPlacements, placementVersion, renderSurfaceMode, tileZoomLevel, flatRenderState, projectionView, cameraEye } = this.state();
    const isFlat = renderSurfaceMode === "flat";
    if (isFlat && this.ground?.version !== placementVersion) this.ground = { version: placementVersion, placements: placementsOnGround(groundPlacements) };
    const placements = isFlat ? this.ground!.placements : [];
    const store = this.store();
    if (isFlat && store !== undefined) {
      const { pan, renderMapSize } = flatRenderState;
      this.closer.update(projectionView, pan[0], pan[1], renderMapSize, cameraEye[0], cameraEye[1], cameraZoom, tileZoomLevel);
    } else {
      this.closer.clear();
    }
    const taken = this.closer.taken;
    const wanted: Tile[] = [];
    for (let at = 0; at < taken.length; at += 3) wanted.push({ z: taken[at]!, x: taken[at + 1]!, y: taken[at + 2]! });
    // Asked for every frame, for none as well: the store lets go of what no
    // frame wants, and answers a refresh, on this call.
    const { ready, pending } = store?.contents(wanted) ?? { ready: [], pending: [] };
    this.tiles = wanted.length;
    this.pending = pending.length;
    return this.closer.areShown && ready.length > 0 ? placementsWithCloser(placements, ready) : placements;
  }

  /** What a tile's buildings cast as: a tile with buildings left out is another caster, its shadows change with them. */
  private caster({ tile, placeIn, cells, riseStep }: DrawnTile): ShadowCasterKeyPlacement {
    const identity = (indices: HiddenBuildingIndices): object => (indices.kind === "whole" ? tile : indices.kind === "working" ? indices.buffer : hiddenWhole);
    const front = identity(this.hidden.indices(tile));
    const back = identity(this.casterHidden.indices(tile));
    // With no model hidden by the app the far faces are the tile's own, and the cut names the caster.
    if (back === tile) return { resident: front, placeIn, cells, riseStep };
    let byBack = this.casterIdentities.get(front);
    if (byBack === undefined) this.casterIdentities.set(front, (byBack = new WeakMap()));
    let resident = byBack.get(back);
    if (resident === undefined) byBack.set(back, (resident = {}));
    return { resident, placeIn, cells, riseStep };
  }

  private updateHidden(): void {
    this.hidden.update(this.models.drawnModelIDs);
    this.casterHidden.update(this.models.hiddenDrawnModelIDs);
  }

  /** The working index buffers the frame draws from, made and filled before its passes. */
  prepareGPU(_context: FrameContext, encoder: GPUCommandEncoder): void {
    this.updateHidden();
    for (const { tile } of this.drawn) {
      this.hidden.indices(tile);
      this.casterHidden.indices(tile);
    }
    this.copier.encode(encoder);
  }

  /** A tile's lifts on the GPU, made once for its lifts. */
  private liftsOnGpu(lifts: BuildingLifts): GPUBindGroup {
    let entry = this.liftGroups.get(lifts);
    if (entry === undefined) {
      const buffer = this.device.createBuffer({ label: "building lifts", size: Math.max(4, lifts.metres.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.device.queue.writeBuffer(buffer, 0, lifts.metres as Float32Array<ArrayBuffer>);
      entry = { buffer, group: this.liftGroup(buffer) };
      this.liftGroups.set(lifts, entry);
    }
    return entry.group;
  }

  private liftGroup(buffer: GPUBuffer): GPUBindGroup {
    return this.device.createBindGroup({
      label: "building lifts",
      layout: this.pipelines.liftsLayout,
      entries: [
        { binding: 0, resource: { buffer } },
        { binding: 1, resource: { buffer: this.liftUniform } },
      ],
    });
  }

  /** Lets go of the lifts' buffers no drawn placement reads, after the frame that may read them is submitted. */
  frameCommitted(): void {
    this.copier.frameCommitted();
    if (this.liftGroups.size === 0) return;
    const held = new Set<BuildingLifts>();
    for (const d of this.drawn) if (d.liftsKey !== undefined) held.add(d.liftsKey);
    if (held.size === this.liftGroups.size) return;
    const kept = new Map<BuildingLifts, { buffer: GPUBuffer; group: GPUBindGroup }>();
    for (const [key, entry] of this.liftGroups) {
      if (held.has(key)) kept.set(key, entry);
      else entry.buffer.destroy();
    }
    this.liftGroups = kept;
  }

  destroy(): void {
    this.closer.free();
    this.hidden.destroy();
    this.casterHidden.destroy();
    this.copier.destroy();
    for (const entry of this.liftGroups.values()) entry.buffer.destroy();
    this.liftGroups.clear();
    this.liftUniform.destroy();
    this.emptyLiftBuffer.destroy();
  }

  encode(layer: RenderLayer, pass: GPURenderPassEncoder, context: FrameContext): void {
    if (this.drawn.length === 0) return;
    const slot = ShadowCascadeAtlas.slotOfCasterLayer(layer);
    if (slot !== undefined) {
      const shadows = this.frame.shadows.frameState;
      const lightProjectionView = shadows === undefined ? undefined : ShadowFrameState.lightProjectionView(shadows, slot);
      if (lightProjectionView) this.drawCasters(pass, context, lightProjectionView, ShadowFrameState.casterPass(shadows!, slot), slot === "above");
      return;
    }
    if (layer === "buildingExtrusion") this.drawBuildings(pass, context);
  }

  /** The buildings into the world pass, one draw a run of cells, back faces culled. */
  private drawBuildings(pass: GPURenderPassEncoder, context: FrameContext): void {
    const { flatRenderState, buildingLighting } = this.state();
    pass.setBindGroup(0, this.frame.bindGroup());
    // The basemap's ExtrusionStyle packs 8 tile units per metre at z16.
    // Its 2^(z-16) cancels the tile's 2^-z placement at every zoom.
    const metersToWorldZ = buildingUnitsPerMetre(flatRenderState.renderMapSize);
    // The look of its own a frame asks for: the colours by height or the
    // city's daylight. Without either the plain pipelines draw, as ever.
    const colors = this.extrusion().buildingHeightColors;
    const hasLook = colors.length > 0 || buildingLighting !== undefined;
    const colorScale = hasLook ? this.frame.writeBuildingLook(colors, buildingLighting) : 0;
    const instances = this.drawn.map((drawn) => {
      const record = this.writeRecord(context, drawn, drawn.heightScale, undefined);
      // The gradient darkens toward the ground, and a building lying on it is
      // no wall's foot: with no scale any height is past the gradient's end.
      context.drawParameters.f32[record.index + 16] = drawn.isFlat ? 0 : metersToWorldZ;
      // The colour is of the finished roof's height, while the tile rises too.
      if (colorScale > 0 && !drawn.isFlat && drawn.heightScale > 0) context.drawParameters.f32[record.index + 18] = colorScale / drawn.heightScale;
      return record.instance;
    });
    const draws = context.drawParameters.bindGroup(this.pipelines.drawLayout);
    pass.setBindGroup(1, draws);
    const { projectionView } = this.state();
    const ceiling = standingCeiling(flatRenderState.renderMapSize);
    let selected: GPURenderPipeline | undefined;
    this.drawn.forEach((drawn, i) => {
      const { tile, placeIn, lifts } = drawn;
      const indices = this.hidden.indices(tile);
      if (indices.kind === "none") return;
      const { x, y, z } = tile.tile;
      const [ox, oy, size] = ImmersiveMapProjection.flatTileOriginAndSize(x, y, z, placeIn.worldWrap, flatRenderState.pan, flatRenderState.renderMapSize);
      // On the relief the buildings stand on the terrain, so their ceiling is the frame's highest ground too.
      const cells = lifts === undefined ? cellsIn(drawn, (quarters, byQuarters) => visibleQuarters(projectionView, ox, oy, size, ceiling, quarters, byQuarters)) : drawn.cells;
      if (isEmptyMask(cells)) return;
      // The relief variant with the tile's lifts for a tile whose terrain is
      // in, the plain one for the rest. A building lying flat keeps its own colour.
      const pipeline = this.pipelines.buildingPipeline(lifts !== undefined, hasLook && !drawn.isFlat);
      if (pipeline !== selected) {
        selected = pipeline;
        pass.setPipeline(pipeline);
      }
      pass.setBindGroup(3, lifts ?? this.emptyLifts);
      pass.setBindGroup(2, this.styles(tile));
      // The surface mask bit where the building lands, the flat surface bit
      // for one lying on the ground, which the app's layers draw over. The
      // priority below it is not tested (the coverage never overlaps), it
      // keeps the reference shaped like every other tile pass's.
      pass.setStencilReference(TileSourceStencilPriority.reference(z) | (drawn.isFlat ? TileSourceStencilPriority.flatSurfaceBit : TileSourceStencilPriority.surfaceMaskBit));
      this.drawRuns(pass, tile, indices, instances[i]!, cells);
    });
  }

  /**
   * The same geometry depth-only from the light's camera, both faces, and
   * the far faces alone of the buildings models stand in for.
   * A pass over a kept slice draws the casters
   * it adds alone, and the quarters inside the pass's hole are left out.
   */
  private drawCasters(pass: GPURenderPassEncoder, context: FrameContext, lightProjectionView: Mat4, plan: ShadowCasterPassPlan | undefined, fromAbove: boolean): void {
    pass.setBindGroup(0, this.pipelines.emptyGroup);
    pass.setBindGroup(2, this.pipelines.emptyGroup);
    let boundDraws: GPUBindGroup | undefined;
    let selected: GPURenderPipeline | undefined;
    const { flatRenderState } = this.state();
    const ceiling = standingCeiling(flatRenderState.renderMapSize);
    // A pass over a kept slice draws the casters it adds alone, or every
    // caster over the region it draws again, culled by the region's camera.
    const region = plan?.region;
    const added = region === undefined ? plan?.added : undefined;
    const cullingProjectionView = region?.cullingProjectionView ?? lightProjectionView;
    const hole = plan?.hole;
    for (const drawn of this.drawn) {
      if (drawn.riseStep <= 0) continue;
      const { tile, placeIn, lifts } = drawn;
      // Model replacements cast by their buildings. From above we need
      // their roofs too: the sun's back faces alone are edge-on or below
      // ground. Still leave out models explicitly hidden by the app.
      const indices = fromAbove ? this.casterHidden.indices(tile) : this.hidden.indices(tile);
      if (added !== undefined && !added.has(ShadowMapReuseController.casterKey(this.caster(drawn)))) continue;
      // A caster whose box lies outside the window's square in the light's
      // view casts outside it too: the light projects along its own direction.
      const { x, y, z } = tile.tile;
      const [ox, oy, size] = ImmersiveMapProjection.flatTileOriginAndSize(x, y, z, placeIn.worldWrap, flatRenderState.pan, flatRenderState.renderMapSize);
      // The hole holds the longest shadow on the plane: a building lifted
      // by the relief may throw farther, down a slope, and always casts.
      const cells =
        lifts !== undefined
          ? drawn.cells
          : cellsIn(drawn, (all, byQuarters) => {
              const visible = visibleQuarters(cullingProjectionView, ox, oy, size, ceiling, all, byQuarters);
              return hole === undefined ? visible : quartersOutsideDisc(ox, oy, size, visible, byQuarters, hole.x, hole.y, hole.radius);
            });
      if (isEmptyMask(cells)) continue;
      const select = (pipeline: GPURenderPipeline) => {
        if (pipeline !== selected) pass.setPipeline((selected = pipeline));
      };
      const relief = lifts !== undefined;
      pass.setBindGroup(3, lifts ?? this.emptyLifts);
      const record = this.writeRecord(context, drawn, drawn.riseStep, lightProjectionView);
      const draws = context.drawParameters.bindGroup(this.pipelines.drawLayout);
      if (draws !== boundDraws) pass.setBindGroup(1, (boundDraws = draws));
      if (indices.kind !== "none") {
        select(relief ? this.pipelines.casterRelief : this.pipelines.caster);
        this.drawRuns(pass, tile, indices, record.instance, cells);
      }
      if (fromAbove) continue;
      // The buildings models stand in for cast by their far faces alone, so
      // no model is in its own building's shadow. They draw with the tile's
      // other buildings, without the ones of a model the app has hidden: a
      // far face of a building that casts whole lies behind its near ones
      // and changes nothing in the map.
      const back = this.casterHidden.indices(tile);
      if (indices.kind !== "whole" && back.kind !== "none") {
        select(relief ? this.pipelines.casterBackRelief : this.pipelines.casterBack);
        this.drawRuns(pass, tile, back, record.instance, cells);
      }
    }
  }

  /**
   * The placement's record: the tile's model matrix with the rise in its z
   * scale, the light's projection-view times it for the casters (composed
   * in double precision, the matrices' own).
   */
  private writeRecord(context: FrameContext, { placeIn }: DrawnTile, heightScale: number, lightProjectionView: Mat4 | undefined): { instance: number; index: number } {
    const { flatRenderState } = this.state();
    const { x, y, z } = placeIn.tile;
    const [ox, oy, size] = ImmersiveMapProjection.flatTileOriginAndSize(x, y, z, placeIn.worldWrap, flatRenderState.pan, flatRenderState.renderMapSize);
    const scale = size / 4096;
    const m = this.model;
    m.fill(0);
    m[0] = scale;
    m[5] = scale;
    m[10] = scale * heightScale;
    m[12] = ox;
    m[13] = oy;
    m[15] = 1;
    const matrix = lightProjectionView ? mat4Multiply(this.composed, lightProjectionView, m) : m;
    const record = context.drawParameters.allocate();
    const f = context.drawParameters.f32;
    for (let i = 0; i < 16; i++) f[record.index + i] = matrix[i]!;
    // The model's z scale: a lift in world units rises by it in the tile's units.
    f[record.index + 17] = m[10]!;
    return record;
  }

  /**
   * One draw a run of the cells the placement draws, a whole tile in
   * one: from the tile's own indices, or from its working buffer when the
   * frame leaves some buildings out.
   */
  private drawRuns(pass: GPURenderPassEncoder, { buffer, geometry }: BuildingTile, indices: HiddenBuildingIndices, instance: number, cells: CellMask): void {
    pass.setVertexBuffer(0, buffer, geometry.vertexOffset, geometry.vertexByteCount);
    const working = indices.kind === "working" ? indices : undefined;
    pass.setIndexBuffer(working?.buffer ?? buffer, geometry.indexFormat);
    const indexCount = working?.indexCount ?? geometry.indexCount;
    const firstIndex = working === undefined ? geometry.firstIndex : 0;
    for (const [start, end] of cellRuns(working?.cellStarts ?? geometry.cellIndexStarts, [0, indexCount], cells)) {
      const count = Math.min(end, indexCount) - start;
      if (count > 0) pass.drawIndexed(count, 1, firstIndex + start, 0, instance);
    }
  }

  /** A tile's building styles as storage, made on its first draw. */
  private styles(tile: BuildingTile): GPUBindGroup {
    let group = this.styleGroups.get(tile);
    if (!group) {
      const { stylesOffset: offset, stylesByteCount: size } = tile.geometry;
      group = this.device.createBindGroup({
        label: "extruded styles",
        layout: this.pipelines.extrudedStylesLayout,
        entries: [{ binding: 0, resource: { buffer: tile.buffer, offset, size } }],
      });
      this.styleGroups.set(tile, group);
    }
    return group;
  }
}

/** Of the cells a placement draws, the ones in the quarters `left` leaves of it. A tile kept whole is asked about whole. */
function cellsIn({ cells, tile }: DrawnTile, left: (quarters: number, byQuarters: boolean) => number): CellMask {
  const quarters = quartersOfCells(cells);
  const kept = left(quarters, tile.geometry.cellIndexStarts.length > 0);
  return kept === quarters ? cells : cellMaskIntersection(cells, cellsOfQuarters(kept));
}
