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
 * Their shadows are not the shadow map's: each tree's model is laid flat on
 * the ground along the sun's rays and drawn into the ground shadow mask,
 * which the ground and the roads read, with the shadow map's strength and
 * fade, and not at all on a frame without the mask's pass. Registered after
 * the mask's subsystem, whose triangle its shadows go over, and after the
 * buildings', whose roofs it reads.
 *
 * A draw's tile rides in a dynamic uniform offset (`TREE_TILE_SLOT_BYTES` a
 * slot, a slot a tile and kind), so its instance index is its tree's: the
 * two passes use the same span of a compact instance buffer.
 */

import type { BuildingRoofCoverage } from "../../buildings/building-coverage.ts";
import type { SceneLightSettings, TreeSettings } from "../../configuration/scene-settings.ts";
import { ImmersiveMapProjection } from "../../geo/immersive-map-projection.ts";
import type { RenderLayer } from "../../render/core/render-layer.ts";
import type { FrameContext, RenderSubsystem } from "../../render/frame-engine.ts";
import type { ImmersiveMapTreePalette, TreeKind } from "../../style/theme.ts";
import { ExtrusionRise } from "../../utils/extrusion-rise.ts";
import { TileSourceStencilPriority } from "../drawers/depth-rank.ts";
import { treeInstanceRanges } from "../drawers/tree-instance-ranges.ts";
import { visibleTileKey, type VisibleTile } from "../placement/place-tile.ts";
import { type StandingPipelines, TREE_INSTANCE_STRIDE, TREE_TILE_SLOT_BYTES, TreeFrameUniformLayout, TreeTileUniformLayout, writeTreeFrameUniform, writeTreeTileUniform } from "../pipelines/standing-pipelines.ts";
import type { GpuTile } from "../store/tile-gpu.ts";
import { treeInstances } from "../store/tree-instances.ts";
import { TreeBuildingClearance } from "../trees/tree-building-clearance.ts";
import { TreeVisibility } from "../trees/tree-visibility.ts";
import { TreeModelContents } from "../trees/tree-model.ts";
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
  readonly first: number;
  readonly count: number;
  readonly riseScale: number;
}

export class TreeSubsystem implements RenderSubsystem {
  readonly name = "Trees";
  readonly layers: readonly RenderLayer[] = ["groundShadowMask", "buildingExtrusion"];
  private readonly rise = new ExtrusionRise<VisibleTile>(visibleTileKey);
  private readonly clearance = new TreeBuildingClearance<GpuTile>();
  private readonly visible = new TreeVisibility();
  private instanceBuffer: GPUBuffer | undefined;
  private items: TreeItem[] = [];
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
    const isRaised = settings.isEnabled && renderSurfaceMode === "flat" && zoom >= settings.minimumZoom;
    const drawn = isRaised ? treePlacements.filter((p) => treeInstances(p.resident.gpu) !== undefined) : [];
    this.rise.advance(
      drawn.map((p) => p.placeIn),
      timeSeconds,
      this.riseSeconds(),
      squaresOverlap,
    );
    // All of a tile's trees from the full-density zoom, halving with every zoom below it.
    const share = Math.min(1, 2 ** (zoom - settings.fullDensityZoom));
    this.level = zoom >= settings.nearDetailZoom ? 0 : 1;
    this.items = [];
    const { flatRenderState, projectionView } = this.state();
    const ceiling = standingCeiling(flatRenderState.renderMapSize);
    const { meshes, zones } = this.modelStore;
    this.visible.begin(projectionView, this.light().direction);
    this.clearance.beginFrame();
    for (const placement of drawn) {
      const riseScale = this.rise.heightScale(placement.placeIn, timeSeconds);
      if (riseScale <= 0) continue;
      const { tile, gpu } = placement.resident;
      // The kinds whose models have landed. A kind without its model is not drawn, and the others are.
      const stands = treeStands(zones, tile).filter((stand) => meshes.has(stand.kind));
      if (stands.length === 0) continue;
      const standing = this.clearance.trees(gpu, { tile, trees: treeInstances(gpu)!, treeBytes: gpu.treeBytes }, this.roofs);
      if (standing === undefined) continue;
      const { trees } = standing;
      // Only the quarters in the camera's view (`visibleQuarters`, not in Swift).
      const [ox, oy, size] = ImmersiveMapProjection.flatTileOriginAndSize(tile.x, tile.y, tile.z, placement.placeIn.worldWrap, flatRenderState.pan, flatRenderState.renderMapSize);
      const quarters = visibleQuarters(projectionView, ox, oy, size, ceiling, placement.quarters, trees.quarterStarts.length === 5);
      if (quarters === 0) continue;
      const ranges = treeInstanceRanges(trees.count, trees.quarterStarts, quarters, share);
      if (ranges.length === 0) continue;
      for (const stand of stands) {
        const mesh = meshes.get(stand.kind)!;
        const first = this.visible.count;
        this.visible.append(standing.bytes, ranges, stand.share, mesh.contents.reach * riseScale, ox, oy, size);
        const count = this.visible.count - first;
        if (count > 0) this.items.push({ placeIn: placement.placeIn, ...stand, mesh, first, count, riseScale });
      }
    }
    this.clearance.endFrame();
    // One model bound once for every tile that stands it.
    this.items.sort((a, b) => (a.kind === b.kind ? 0 : a.kind < b.kind ? -1 : 1));
  }

  /** The draws' uniforms and the trees' frame, once a frame. */
  prepareGPU(): void {
    if (this.items.length === 0) return;
    const { flatRenderState } = this.state();
    const instances = this.visible.instances;
    if (this.instanceBuffer === undefined || this.instanceBuffer.size < instances.byteLength) {
      this.instanceBuffer?.destroy();
      this.instanceBuffer = this.device.createBuffer({
        label: "visible trees",
        size: 2 ** Math.ceil(Math.log2(instances.byteLength)),
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(this.instanceBuffer, 0, instances);
    const slotFloats = TREE_TILE_SLOT_BYTES / 4;
    if (this.items.length * slotFloats > this.tileStaging.length) {
      const slots = 2 ** Math.ceil(Math.log2(this.items.length));
      this.tileBuffer.destroy();
      [this.tileBuffer, this.tileGroup] = this.makeTileBuffer(slots);
      this.tileStaging = new Float32Array(slots * slotFloats);
    }
    const floats = this.tileStaging;
    const integers = new Uint32Array(floats.buffer);
    this.items.forEach((item, slot) => {
      const { tile, worldWrap } = item.placeIn;
      const [ox, oy, size] = ImmersiveMapProjection.flatTileOriginAndSize(tile.x, tile.y, tile.z, worldWrap, flatRenderState.pan, flatRenderState.renderMapSize);
      writeTreeTileUniform(floats, integers, slot * TREE_TILE_SLOT_BYTES, {
        origin: [ox, oy],
        size,
        riseScale: item.riseScale,
        share: item.share,
        heightMetres: item.mesh.contents.heightMetres,
        palette: this.palette(item.kind),
        zoom: this.zoom,
      });
    });
    this.device.queue.writeBuffer(this.tileBuffer, 0, floats, 0, this.items.length * slotFloats);
    writeTreeFrameUniform(this.frameStaging, this.light().direction);
    this.device.queue.writeBuffer(this.frame.treeFrameBuffer, 0, this.frameStaging);
  }

  encode(layer: RenderLayer, pass: GPURenderPassEncoder): void {
    const isShadow = layer === "groundShadowMask";
    if ((!isShadow && layer !== "buildingExtrusion") || this.state().renderSurfaceMode !== "flat" || this.items.length === 0) return;
    pass.setPipeline(isShadow ? this.pipelines.treeShadow : this.pipelines.tree);
    pass.setBindGroup(0, this.frame.bindGroup());
    let bound: TreeModelMesh | undefined;
    let indexCount = 0;
    pass.setVertexBuffer(1, this.instanceBuffer!, 0, this.visible.count * TREE_INSTANCE_STRIDE);
    this.items.forEach(({ placeIn, mesh, first, count }, slot) => {
      if (mesh !== bound) {
        bound = mesh;
        const { levels } = mesh.contents;
        const level = levels[Math.min(this.level, levels.length - 1)]!;
        indexCount = level.indexCount;
        pass.setVertexBuffer(0, mesh.buffer, level.vertexOffset, level.vertexCount * TreeModelContents.vertexStride);
        pass.setIndexBuffer(mesh.buffer, "uint16", level.indexOffset, indexCount * TreeModelContents.indexStride);
      }
      pass.setBindGroup(1, this.tileGroup, [slot * TREE_TILE_SLOT_BYTES]);
      // The mask's pass has no stencil.
      if (!isShadow) pass.setStencilReference(TileSourceStencilPriority.reference(placeIn.tile.z) | TileSourceStencilPriority.surfaceMaskBit);
      pass.drawIndexed(indexCount, count, 0, 0, first);
    });
  }

  destroy(): void {
    this.clearance.destroy();
    this.instanceBuffer?.destroy();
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
