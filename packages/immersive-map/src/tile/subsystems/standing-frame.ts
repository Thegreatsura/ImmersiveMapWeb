// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * What the buildings and the trees read of a frame: the ground they stand
 * on and the tiles in view, the flat map's state and the clock their rise
 * runs by, and their frame group (tile/shaders/standing-frame.wgsl): the
 * camera, the buildings' fog and look, the shadows and the trees' frame. The group is
 * built again when a shadow texture is made again
 * (`ShadowGpuResources.generation`).
 */

import type { GroundReliefFrame } from "../relief/frame/ground-relief-frame.ts";
import type { BuildingHeightColor } from "../../configuration/scene-settings.ts";
import type { Vector3 } from "../../configuration/color.ts";
import type { ViewMode } from "../../camera/view-mode.ts";
import type { Mat4 } from "../../math/matrix.ts";
import { smoothstep } from "../../math/scalar.ts";
import type { Vec2, Vec3 } from "../../math/vec.ts";
import type { FlatRenderState } from "../../presentation/resolved-presentation-state.ts";
import type { ShadowFrameRuntime } from "../../shadows/shadow-frame-runtime.ts";
import type { TreeStyles } from "../../style/theme.ts";
import type { FlatResidentTile } from "../drawers/flat-map-surface-drawer.ts";
import type { PlaceTile, VisibleTile } from "../placement/place-tile.ts";
import { tilesShareGround } from "../tile.ts";
import type { VisibleContentState } from "../visibility/visible-content-state.ts";
import { BUILDING_HEIGHT_COLOR_COUNT, BUILDING_LOOK_UNIFORM_BYTES, TreeFrameUniformLayout, type StandingPipelines } from "../pipelines/standing-pipelines.ts";

export interface StandingFrameState {
  /** The frame's targets, what the building tiles are asked for by (`VisibleContentState.visibleTiles`). */
  readonly visibleTiles: readonly VisibleTile[];
  /** The zoom of the finest targets (`VisibleContentState.tileZoomLevel`). */
  readonly tileZoomLevel: number;
  /** The camera's centre, normalized world Mercator: the nearest building tiles load first. */
  readonly centerWorldMercator: Vec2;
  /** The ground's placements (`TilePlacementState.placeTilesContext`): the terrain the buildings are lifted by is theirs. */
  readonly groundPlacements: readonly PlaceTile<FlatResidentTile>[];
  /** The tree coverage's placements (`TilePlacementState.treePlaceTilesContext`). */
  readonly treePlacements: readonly PlaceTile<FlatResidentTile>[];
  /** Heights for culling and park spacing for the transition to mapped trees. */
  readonly treeStyles?: TreeStyles;
  readonly renderSurfaceMode: ViewMode;
  readonly flatRenderState: FlatRenderState;
  /** The eye in the flat render world: the buildings far from it come from coarser tiles. */
  readonly cameraEye: Vec3;
  /** The city's daylight on the buildings this frame, `undefined` with none: every strength zero, or the relief. */
  readonly buildingLighting?: BuildingLighting | undefined;
  /**
   * The rest of the frame's coverage, where the models draw
   * (`hasModelTiles`), `undefined` where they do not: the building tiles next
   * to those in view are wanted too then (`pyramidFrameNeighbours`), since a
   * model reaches over its tile's edge, and its shadow further still.
   */
  readonly modelNeighbours?: Pick<VisibleContentState, "center" | "flatRingBands"> | undefined;
  /** The frame's clock in seconds, the rise's time. */
  readonly timeSeconds: number;
  /** The CPU camera matrix: the quarters out of its view draw nothing (`visibleQuarters`). */
  readonly projectionView: Mat4;
  /** The frame's ground relief, `undefined` on a map without one: the buildings stand on it where the frame is on it. */
  readonly relief?: GroundReliefFrame | undefined;
}

/**
 * The height no building or tree reaches, in the flat world's units: 2 km
 * at the equator, more than any tower at any latitude the map draws.
 */
export function standingCeiling(renderMapSize: number): number {
  return (renderMapSize * 2000) / 40_075_016.686;
}

/** The city's daylight on the buildings at the frame's zoom (`CityLightingSettings`). */
export interface BuildingLighting {
  readonly variation: number;
  readonly variationTint: Vector3;
  readonly roofLight: number;
  readonly wallTint: number;
  readonly wallTintAxis: Vector3;
}

export class StandingFrame {
  /** The fog the buildings and the trees draw with (`GroundFogUniform.resolveFrame` for buildings). */
  readonly buildingFogBuffer: GPUBuffer;
  /** The trees' frame (`TreeFrameUniformLayout`). */
  readonly treeFrameBuffer: GPUBuffer;
  /** The buildings' look (tile-extruded-look.wgsl `BuildingLook`): three vectors of the lighting, then the height colours. */
  private readonly lookBuffer: GPUBuffer;
  private readonly lookStaging = new Float32Array(12);
  private heightColors: readonly BuildingHeightColor[] | undefined;
  private heightColorScale = 0;
  private group: { generation: number; group: GPUBindGroup } | undefined;

  constructor(
    private readonly device: GPUDevice,
    private readonly pipelines: StandingPipelines,
    /** The frame's camera uniform (`Camera` of standing-frame.wgsl). */
    readonly cameraBuffer: GPUBuffer,
    readonly shadows: ShadowFrameRuntime,
    /** The frame's palette (`TilePaletteFrame.buffer`). */
    private readonly paletteBuffer: GPUBuffer,
    fogByteLength: number,
  ) {
    this.buildingFogBuffer = device.createBuffer({ label: "building fog", size: fogByteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.treeFrameBuffer = device.createBuffer({ label: "tree frame", size: TreeFrameUniformLayout.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.lookBuffer = device.createBuffer({ label: "building look", size: BUILDING_LOOK_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  /**
   * The look of a frame that has one: its lighting, and its height colours
   * when they are other than the last written. Answers the places in the
   * height colours a metre spans, zero without colours.
   */
  writeBuildingLook(colors: readonly BuildingHeightColor[], lighting: BuildingLighting | undefined): number {
    const look = this.lookStaging;
    look.fill(0);
    if (lighting !== undefined) {
      look.set([lighting.variation, lighting.roofLight, lighting.wallTint], 0);
      look.set(lighting.variationTint, 4);
      look.set(lighting.wallTintAxis, 8);
    }
    this.device.queue.writeBuffer(this.lookBuffer, 0, look);
    if (colors.length === 0) return 0;
    if (colors === this.heightColors) return this.heightColorScale;
    const stops = [...colors].sort((a, b) => a.heightMeters - b.heightMeters);
    const last = BUILDING_HEIGHT_COLOR_COUNT - 1;
    const height = Math.max(1, stops[stops.length - 1]!.heightMeters);
    const ramp = new Float32Array(BUILDING_HEIGHT_COLOR_COUNT * 4);
    let upper = 0;
    for (let i = 0; i <= last; i++) {
      const meters = height * (i / last);
      while (upper < stops.length && stops[upper]!.heightMeters <= meters) upper++;
      const a = stops[Math.max(0, upper - 1)]!;
      const b = stops[Math.min(stops.length - 1, upper)]!;
      const t = a === b ? 0 : smoothstep(a.heightMeters, b.heightMeters, meters);
      for (let c = 0; c < 4; c++) ramp[i * 4 + c] = a.color[c]! + (b.color[c]! - a.color[c]!) * t;
    }
    this.device.queue.writeBuffer(this.lookBuffer, look.byteLength, ramp);
    this.heightColors = colors;
    this.heightColorScale = last / height;
    return this.heightColorScale;
  }

  /** The frame group, built again on a new shadow texture. */
  bindGroup(): GPUBindGroup {
    const resources = this.shadows.resources;
    const generation = resources.generation;
    if (this.group?.generation !== generation) {
      this.group = {
        generation,
        group: this.device.createBindGroup({
          label: "standing frame",
          layout: this.pipelines.standingFrameLayout,
          entries: [
            { binding: 0, resource: { buffer: this.cameraBuffer } },
            { binding: 1, resource: { buffer: this.buildingFogBuffer } },
            { binding: 2, resource: { buffer: resources.shadowUniformBuffer } },
            { binding: 3, resource: resources.shadowMapView },
            { binding: 4, resource: resources.comparisonSampler },
            { binding: 5, resource: { buffer: this.treeFrameBuffer } },
            { binding: 6, resource: { buffer: this.lookBuffer } },
            { binding: 7, resource: { buffer: this.paletteBuffer } },
          ],
        }),
      };
    }
    return this.group.group;
  }

  destroy(): void {
    this.buildingFogBuffer.destroy();
    this.treeFrameBuffer.destroy();
    this.lookBuffer.destroy();
  }
}

/** Whether two squares share ground: one holds the other, in the same world copy (the rise's hand-over). */
export function squaresOverlap(a: VisibleTile, b: VisibleTile): boolean {
  return a.worldWrap === b.worldWrap && tilesShareGround(a.tile, b.tile);
}
