// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The trees of the flat map's woods and parks, a port of the Swift
 * `TreeRenderSubsystem` and `TreeDrawer`: the engine's tree models
 * (`TreeModelStore`), instanced over each tile's trees (the arena's tree
 * instances, placed by the parser), opaque into the world pass with the
 * buildings. Which model a tile's trees are drawn from follows the land it
 * is in (`TreeZones`), and a tile two kinds share draws once for each. The
 * trees draw from the map's tiles (`TreeCoveragePlanner`), off the ground
 * the frame's buildings stand on (`TreeBuildingClearance`), from the camera
 * zoom the settings name (`TreeSettings.minimumZoom`), and rise out of the
 * ground with the buildings (`ExtrusionRise`). Below
 * `TreeSettings.fullDensityZoom` a tile draws a prefix of each quarter's
 * trees, which are sorted by priority, so the trees thin evenly and a far
 * zoom's trees are among a near zoom's.
 *
 * A tree is its model only while it stands high enough on the screen
 * (`TreeSettings.spriteScreenHeight`): the trees further away are a quad
 * each with the picture of their kind (`TreeKindPictures`), and which a
 * tree is this frame is decided on the CPU (`TreeDetailSplit`). A kind
 * whose pictures could not be drawn keeps its models and lays no shadow.
 *
 * Their shadows are not the shadow map's: each tree lays a quad with its
 * kind's silhouette on the ground along the sun's rays, drawn into the
 * ground shadow mask, which the ground and the roads read, with the shadow
 * map's strength and fade, and not at all on a frame without the mask's pass. Registered after
 * the mask's subsystem, whose triangle its shadows go over, and after the
 * buildings', whose roofs it reads.
 *
 * A draw's tile rides in a dynamic uniform offset (`TREE_TILE_SLOT_BYTES` a
 * slot, a slot a tile and kind), so its instance index is its tree's: the
 * instances are an instance-stepped vertex buffer at the tile's tree span.
 */

import type { BuildingRoofCoverage } from "../../buildings/building-coverage.ts";
import type { SceneLightSettings, TreeSettings } from "../../configuration/scene-settings.ts";
import { RenderCamera } from "../../camera/render-camera.ts";
import { ImmersiveMapProjection } from "../../geo/immersive-map-projection.ts";
import { clamp } from "../../math/scalar.ts";
import type { RenderLayer } from "../../render/core/render-layer.ts";
import type { FrameContext, RenderSubsystem } from "../../render/frame-engine.ts";
import type { ImmersiveMapTreePalette, TreeKind } from "../../style/theme.ts";
import { ExtrusionRise } from "../../utils/extrusion-rise.ts";
import { TileSourceStencilPriority } from "../drawers/depth-rank.ts";
import { treeInstanceRanges } from "../drawers/tree-instance-ranges.ts";
import { visibleTileKey, type VisibleTile } from "../placement/place-tile.ts";
import { TreeCoveragePlanner } from "../placement/tree-coverage-planner.ts";
import { type StandingPipelines, TREE_INSTANCE_STRIDE, TREE_TILE_SLOT_BYTES, TreeFrameUniformLayout, TreeTileUniformLayout, isTwoSidedTreeKind, treeOverhead, writeTreeFrameUniform, writeTreeTileUniform } from "../pipelines/standing-pipelines.ts";
import type { GpuTile } from "../store/tile-gpu.ts";
import { treeInstances } from "../store/tree-instances.ts";
import { TreeBuildingClearance } from "../trees/tree-building-clearance.ts";
import { type TreeRuns, TreeDetailSplit } from "../trees/tree-detail-split.ts";
import { TreeModelContents } from "../trees/tree-model.ts";
import { TreeKindPictures } from "../trees/tree-pictures.ts";
import { treeDetailRatio } from "../../wasm/frame_wasm/frame_wasm.js";
import type { TreeModelMesh, TreeModelStore } from "../trees/tree-model-store.ts";
import { treeStands } from "../trees/tree-zones.ts";
import { visibleQuarters } from "../visibility/quarter-frustum.ts";
import { squaresOverlap, standingCeiling, type StandingFrame, type StandingFrameState } from "./standing-frame.ts";

/** One tile's trees of one kind. */
interface TreeItem {
  readonly placeIn: VisibleTile;
  readonly kind: TreeKind;
  readonly share: number;
  readonly mesh: TreeModelMesh;
  /** The kind's pictures, `undefined` for a kind without them: its trees are all models and lay no shadow. */
  readonly pictures: TreeKindPictures | undefined;
  /** The tile's trees this frame, by their detail. */
  readonly runs: TreeRuns;
  readonly riseScale: number;
}

/** The projection's vertical scale: the cotangent of half the vertical field of view. */
const verticalScale = 1 / Math.tan(RenderCamera.verticalFovRadians / 2);

/** Thin each quarter first, then submit touching intervals in one draw.
 * A shadow can also cover adjacent model and sprite intervals together. */
function drawTreeRanges(pass: GPURenderPassEncoder, ranges: readonly [number, number][], indexCount?: number): void {
  for (let i = 0; i < ranges.length; i++) {
    let [start, end] = ranges[i]!;
    while (ranges[i + 1]?.[0] === end) end = ranges[++i]![1];
    if (indexCount === undefined) pass.draw(4, end - start, 0, start);
    else pass.drawIndexed(indexCount, end - start, 0, 0, start);
  }
}

export class TreeSubsystem implements RenderSubsystem {
  readonly name = "Trees";
  readonly layers: readonly RenderLayer[] = ["groundShadowMask", "buildingExtrusion"];
  private readonly rise = new ExtrusionRise<VisibleTile>(visibleTileKey);
  private readonly clearance: TreeBuildingClearance<GpuTile>;
  private readonly detail: TreeDetailSplit;
  /** The pictures of the models that have landed, `undefined` for a model they could not be drawn from. */
  private readonly pictures = new Map<TreeModelMesh, TreeKindPictures | undefined>();
  /** The brushes of the models that have landed, as the models' pipelines read them. */
  private readonly brushGroups = new Map<TreeModelMesh, GPUBindGroup>();
  private items: TreeItem[] = [];
  /** How far the camera looks straight down this frame (`treeOverhead`). */
  private overhead = 0;
  private level = 0;
  /** The camera's zoom of the frame being prepared, which the palettes are read at. */
  private zoom = 0;
  private tileStaging = new Float32Array((TREE_TILE_SLOT_BYTES / 4) * 16);
  private tileBuffer: GPUBuffer;
  private tileGroup: GPUBindGroup;
  private readonly frameStaging = new Float32Array(TreeFrameUniformLayout.byteLength / 4);

  constructor(
    private readonly device: GPUDevice,
    private readonly pipelines: StandingPipelines,
    private readonly frame: StandingFrame,
    private readonly modelStore: TreeModelStore,
    /** The trees' settings and the rise's seconds, read each frame so a change applies to the open map. */
    private readonly treeSettings: () => TreeSettings,
    private readonly riseSeconds: () => number,
    private readonly light: () => SceneLightSettings,
    private readonly palette: (kind: TreeKind) => ImmersiveMapTreePalette,
    private readonly state: () => StandingFrameState,
    /** The roofs of the buildings the frame draws (`BuildingExtrusionSubsystem.roofs`). */
    private readonly roofs: BuildingRoofCoverage,
  ) {
    [this.tileBuffer, this.tileGroup] = this.makeTileBuffer(16);
    this.detail = new TreeDetailSplit(device);
    this.clearance = new TreeBuildingClearance((bytes) => {
      const buffer = device.createBuffer({ label: "trees off the buildings", size: bytes.byteLength, usage: GPUBufferUsage.VERTEX, mappedAtCreation: true });
      new Uint8Array(buffer.getMappedRange()).set(bytes);
      buffer.unmap();
      return buffer;
    });
  }

  /** Whether a tile's trees are still rising and the frames have to keep coming. */
  get isRising(): boolean {
    return this.rise.isAnimating;
  }

  update(context: FrameContext): void {
    const { treePlacements, renderSurfaceMode, timeSeconds } = this.state();
    const zoom = context.planningZoom;
    this.zoom = zoom;
    const settings = this.treeSettings();
    const isRaised = settings.isEnabled && renderSurfaceMode === "flat" && zoom >= Math.max(settings.minimumZoom, TreeCoveragePlanner.coarsestZoom);
    const drawn = isRaised ? treePlacements.filter((p) => treeInstances(p.resident.gpu) !== undefined) : [];
    this.rise.advance(
      drawn.map((p) => p.placeIn),
      timeSeconds,
      this.riseSeconds(),
      squaresOverlap,
    );
    // Only the style's density setting can thin a stand.
    const share = Math.min(1, 2 ** (zoom - settings.fullDensityZoom));
    this.level = zoom >= settings.nearDetailZoom ? 0 : 1;
    this.items = [];
    const { flatRenderState, projectionView, cameraEye, treeStyles } = this.state();
    this.overhead = treeOverhead(projectionView, RenderCamera.verticalFovRadians);
    const ratio = treeDetailRatio(settings.spriteScreenHeight, verticalScale);
    // Allow twice the tallest tree for the stretched crown. The shadow
    // slides by the same ratio as TreeShadowShape in the core.
    const metres = treeStyles && Math.max(treeStyles.wood?.maximumHeightMetres ?? 0, treeStyles.park?.maximumHeightMetres ?? 0, treeStyles.mapped?.maximumHeightMetres ?? 0);
    const sun = this.frame.shadows.resolvedFrameState?.projectionDirection;
    const reach = sun ? Math.hypot(sun[0], sun[1]) / Math.max(0.2, sun[2]) : 0;
    const { meshes, zones } = this.modelStore;
    this.clearance.beginFrame();
    this.detail.beginFrame();
    for (const placement of drawn) {
      const riseScale = this.rise.heightScale(placement.placeIn, timeSeconds);
      if (riseScale <= 0) continue;
      const { tile, gpu } = placement.resident;
      // Cull before reading roof coverage or splitting the tile by detail.
      const instances = treeInstances(gpu)!;
      const [ox, oy, size] = ImmersiveMapProjection.flatTileOriginAndSize(tile.x, tile.y, tile.z, placement.placeIn.worldWrap, flatRenderState.pan, flatRenderState.renderMapSize);
      const latitude = ImmersiveMapProjection.latitudeFromNormalizedWorldY((tile.y + 0.5) / 2 ** tile.z);
      const ceiling = metres ? 2 * metres * ImmersiveMapProjection.worldUnitsPerMeter(latitude, flatRenderState.renderMapSize) : standingCeiling(flatRenderState.renderMapSize);
      const quarters = visibleQuarters(projectionView, ox, oy, size, ceiling, placement.quarters, instances.quarterStarts.length === 5, metres ? ceiling * (1 + reach) : 0);
      if (quarters === 0) continue;
      // The kinds whose models have landed. A kind without its model is not drawn, and the others are.
      const stands = treeStands(zones, tile).filter((stand) => meshes.has(stand.kind));
      if (stands.length === 0) continue;
      const standing = this.clearance.trees(gpu, { tile, buffer: gpu.buffer, trees: instances, treeBytes: gpu.treeBytes }, this.roofs);
      if (standing === undefined) continue;
      const { trees } = standing;
      const ranges = treeInstanceRanges(trees.count, trees.quarterStarts, quarters, share);
      if (ranges.length === 0) continue;
      // The eye in the tile's own space, where its trees are.
      const unit = size / 4096;
      const eye = [(cameraEye[0] - ox) / unit, (cameraEye[1] - oy) / unit, cameraEye[2] / unit] as const;
      const split = this.detail.runs(visibleTileKey(placement.placeIn), standing, ranges, eye, ratio);
      const models: TreeRuns = { buffer: standing.buffer, byteOffset: trees.byteOffset, count: trees.count, models: ranges, sprites: [] };
      for (const stand of stands) {
        const mesh = meshes.get(stand.kind)!;
        const pictures = this.picturesOf(mesh);
        this.items.push({ placeIn: placement.placeIn, ...stand, mesh, pictures, runs: pictures === undefined ? models : split, riseScale });
      }
    }
    this.clearance.endFrame();
    this.detail.endFrame();
    // One model bound once for every tile that stands it.
    this.items.sort((a, b) => (a.kind === b.kind ? 0 : a.kind < b.kind ? -1 : 1));
  }

  /** The draws' uniforms and the trees' frame, once a frame. */
  prepareGPU(): void {
    if (this.items.length === 0) return;
    const { flatRenderState } = this.state();
    const slotFloats = TREE_TILE_SLOT_BYTES / 4;
    if (this.items.length * slotFloats > this.tileStaging.length) {
      const slots = 2 ** Math.ceil(Math.log2(this.items.length));
      this.tileBuffer.destroy();
      [this.tileBuffer, this.tileGroup] = this.makeTileBuffer(slots);
      this.tileStaging = new Float32Array(slots * slotFloats);
    }
    const floats = this.tileStaging;
    const integers = new Uint32Array(floats.buffer);
    // The first finer tiles add the mapped trees and have a limit of their
    // own each: the trees their parent had not grow over the style's zooms
    // (`TreeSettings.infillGrowthZooms`).
    const infillZoom = TreeCoveragePlanner.coarsestZoom + 1;
    const growth = this.treeSettings().infillGrowthZooms;
    const infillReduction = growth > 0 ? clamp(1 - (this.zoom - infillZoom) / growth, 0, 1) : 0;
    this.items.forEach((item, slot) => {
      const { tile, worldWrap } = item.placeIn;
      const [ox, oy, size] = ImmersiveMapProjection.flatTileOriginAndSize(tile.x, tile.y, tile.z, worldWrap, flatRenderState.pan, flatRenderState.renderMapSize);
      writeTreeTileUniform(floats, integers, slot * TREE_TILE_SLOT_BYTES, {
        origin: [ox, oy],
        size,
        riseScale: item.riseScale,
        infillReduction: tile.z === infillZoom ? infillReduction : 0,
        share: item.share,
        heightMetres: item.mesh.contents.heightMetres,
        palette: this.palette(item.kind),
        zoom: this.zoom,
        overhead: this.overhead,
      });
    });
    this.device.queue.writeBuffer(this.tileBuffer, 0, floats, 0, this.items.length * slotFloats);
    const light = this.light().direction;
    // Only the silhouette uses the shadow camera. The canopy keeps the real sun.
    const direction = this.frame.shadows.resolvedFrameState?.projectionDirection ?? [0, 0, 1];
    for (const pictures of new Set(this.items.map((item) => item.pictures))) pictures?.prepare(direction);
    writeTreeFrameUniform(this.frameStaging, light);
    this.device.queue.writeBuffer(this.frame.treeFrameBuffer, 0, this.frameStaging);
  }

  /** Whether a tree stands this frame: each lays its shadow in the ground shadow mask, with no building in view too. */
  get castsShadows(): boolean {
    return this.items.length > 0;
  }

  encode(layer: RenderLayer, pass: GPURenderPassEncoder): void {
    const isShadow = layer === "groundShadowMask";
    if ((!isShadow && layer !== "buildingExtrusion") || this.state().renderSurfaceMode !== "flat" || this.items.length === 0) return;
    pass.setBindGroup(0, this.frame.bindGroup());
    if (isShadow) {
      // Every tree lays its shadow, the near and the far alike.
      this.encodeQuads(pass, this.pipelines.treeShadow, (runs) => [...runs.models, ...runs.sprites], false);
      return;
    }
    let twoSided: boolean | undefined;
    let bound: TreeModelMesh | undefined;
    let indexCount = 0;
    this.items.forEach(({ placeIn, kind, mesh, runs }, slot) => {
      if (runs.models.length === 0) return;
      if (twoSided !== isTwoSidedTreeKind(kind)) {
        twoSided = isTwoSidedTreeKind(kind);
        pass.setPipeline(twoSided ? this.pipelines.treeTwoSided : this.pipelines.tree);
      }
      if (mesh !== bound) {
        bound = mesh;
        pass.setBindGroup(2, this.brushGroupOf(mesh));
        const { levels } = mesh.contents;
        const level = levels[Math.min(this.level, levels.length - 1)]!;
        indexCount = level.indexCount;
        pass.setVertexBuffer(0, mesh.buffer, level.vertexOffset, level.vertexCount * TreeModelContents.vertexStride);
        pass.setIndexBuffer(mesh.buffer, "uint16", level.indexOffset, indexCount * TreeModelContents.indexStride);
      }
      pass.setBindGroup(1, this.tileGroup, [slot * TREE_TILE_SLOT_BYTES]);
      pass.setVertexBuffer(1, runs.buffer, runs.byteOffset, runs.count * TREE_INSTANCE_STRIDE);
      pass.setStencilReference(TileSourceStencilPriority.reference(placeIn.tile.z) | TileSourceStencilPriority.surfaceMaskBit);
      drawTreeRanges(pass, runs.models, indexCount);
    });
    this.encodeQuads(pass, this.pipelines.treeSprite, (runs) => runs.sprites, true);
  }

  /** A quad a tree of `runsOf` of every tile whose kind has its pictures. The mask's pass has no stencil. */
  private encodeQuads(pass: GPURenderPassEncoder, pipeline: GPURenderPipeline, runsOf: (runs: TreeRuns) => readonly [number, number][], hasStencil: boolean): void {
    let isSet = false;
    let bound: TreeKindPictures | undefined;
    this.items.forEach(({ placeIn, pictures, runs }, slot) => {
      const drawn = runsOf(runs);
      if (pictures === undefined || drawn.length === 0) return;
      if (!isSet) {
        isSet = true;
        pass.setPipeline(pipeline);
      }
      if (pictures !== bound) pass.setBindGroup(2, (bound = pictures).bindGroup);
      pass.setBindGroup(1, this.tileGroup, [slot * TREE_TILE_SLOT_BYTES]);
      pass.setVertexBuffer(0, runs.buffer, runs.byteOffset, runs.count * TREE_INSTANCE_STRIDE);
      if (hasStencil) pass.setStencilReference(TileSourceStencilPriority.reference(placeIn.tile.z) | TileSourceStencilPriority.surfaceMaskBit);
      drawTreeRanges(pass, drawn);
    });
  }

  /** A model's brush as the models' pipelines read it. */
  private brushGroupOf(mesh: TreeModelMesh): GPUBindGroup {
    let group = this.brushGroups.get(mesh);
    if (group === undefined) {
      group = this.device.createBindGroup({
        label: "tree brush",
        layout: this.pipelines.treeBrushLayout,
        entries: [
          { binding: 0, resource: mesh.brushTexture.createView() },
          { binding: 1, resource: this.pipelines.treeBrushSampler },
        ],
      });
      this.brushGroups.set(mesh, group);
    }
    return group;
  }

  /** The pictures of a model, drawn when its first tile is. */
  private picturesOf(mesh: TreeModelMesh): TreeKindPictures | undefined {
    if (!this.pictures.has(mesh)) {
      this.pictures.set(mesh, TreeKindPictures.make(this.device, this.pipelines.treeKindLayout, this.pipelines.treePictureSampler, mesh.contents, mesh.bytes, mesh.brush));
    }
    return this.pictures.get(mesh);
  }

  destroy(): void {
    this.clearance.destroy();
    this.detail.destroy();
    for (const pictures of this.pictures.values()) pictures?.destroy();
    this.pictures.clear();
    this.brushGroups.clear();
    this.tileBuffer.destroy();
  }

  private makeTileBuffer(slots: number): [GPUBuffer, GPUBindGroup] {
    const buffer = this.device.createBuffer({ label: "tree tiles", size: slots * TREE_TILE_SLOT_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const group = this.device.createBindGroup({
      label: "tree tiles",
      layout: this.pipelines.treeTileLayout,
      entries: [{ binding: 0, resource: { buffer, size: TreeTileUniformLayout.byteLength } }],
    });
    return [buffer, group];
  }
}
