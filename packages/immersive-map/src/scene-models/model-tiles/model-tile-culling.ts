// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The runs of a model tile's triangles a frame draws, and which of its
 * models cast in a window of the light.
 *
 * Each model of a tile is a contiguous range of the tile's index buffer
 * (the format's model table) with its own bounding box. The world pass
 * draws every model of a tile in view, neighbours merged into runs
 * (`modelRuns`), as the Swift engine does. The shadow pass leaves out the
 * models outside the window it renders (`modelShadowRuns`).
 */

import type { Mat4 } from "../../math/matrix.ts";
import type { ShadowCasterHole } from "../../shadows/shadow-map-reuse-controller.ts";

/** A range of whole triangles in either of the tile's index buffers. */
export interface ModelTileRange {
  readonly firstIndex: number;
  readonly indexCount: number;
  /** The vertex the model's indices count from: 0 in a tile whose indices count from its own first. */
  readonly firstVertex: number;
  /**
   * How tall the model is, as its draws say it (the core's
   * `CompactTile::draw_height`): whole metres from 1 to 4095, and 0 or
   * missing for a height not known.
   */
  readonly drawHeight?: number;
}

/** A model of a tile as the frame draws it: its triangles and its box in tile space. */
export interface ModelTileCullModel extends ModelTileRange {
  readonly boundsMinimum: readonly [number, number, number];
  readonly boundsMaximum: readonly [number, number, number];
  /** The model casts by this range alone where its tile supplies one. */
  readonly shadow?: ModelTileRange;
}

/**
 * The numbers of a run: its first triangle, its triangle count, and its
 * first vertex with its model's height above it (`runFirstVertex`,
 * `runDrawHeight`).
 */
export const runStride = 3;

/** What a run's third number holds its first vertex under: a height rides above it. */
const runHeightStep = 2 ** 32;

/** The vertex a run's indices count from, of its third number. */
export function runFirstVertex(third: number): number {
  return third % runHeightStep;
}

/** The height a run's draws say, of its third number: 0 for none. */
export function runDrawHeight(third: number): number {
  return Math.floor(third / runHeightStep);
}

/** The bits of a draw's instance index that are its record: the model's height rides above them (model-tile.wgsl, `kModelDrawRecordBits`). */
export const drawRecordBits = 20;

/**
 * The height of a model's top as its draws say it: `top` is the z of the
 * maximum of its box, in tile space, of a model at `latitude` in a tile of
 * `zoom`. A port of the core's `CompactTile::draw_height`.
 */
export function modelDrawHeight(top: number, latitude: number, zoom: number): number {
  const metres = (top * 40_075_016.686 * Math.cos((latitude * Math.PI) / 180)) / (4096 * 2 ** zoom);
  return Number.isFinite(metres) ? Math.min(Math.max(Math.round(metres), 1), 4095) : 0;
}

/**
 * The runs of triangles of the tile's models a frame draws, every one of
 * `models`: threes (`runStride`) of the first triangle, the triangle count
 * and the vertex the indices count from with the model's height, neighbours
 * that count from one vertex and say one height merged, in the index
 * buffer's order.
 */
export function modelRuns(models: readonly ModelTileRange[]): number[] {
  const runs: number[] = [];
  for (const model of models) if (model.indexCount >= 3) appendRun(runs, model);
  return runs;
}

/**
 * The shadow meshes of the models that cast in a window of the light, as
 * runs. Casters are culled against the light's orthographic window, including
 * on a partial redraw. A model outside the eye's view may shadow a neighbour.
 * Depth is clamped by modelTileShadowVertex, so only x and y can reject a box.
 * A model without a shadow mesh stands in for a building, which casts for it
 * (`BuildingExtrusionSubsystem`), so it casts nothing here.
 */
export function modelShadowRuns(models: readonly ModelTileCullModel[], tileToClip: Mat4, tileToWorld: Mat4, hole?: ShadowCasterHole): number[] {
  const shadows: number[] = [];
  for (const model of models) {
    if (!model.shadow) continue;
    const lo = model.boundsMinimum;
    const hi = model.boundsMaximum;
    const x = (hi[0] + lo[0]) * 0.5;
    const y = (hi[1] + lo[1]) * 0.5;
    const z = (hi[2] + lo[2]) * 0.5;
    const rx = (hi[0] - lo[0]) * 0.5;
    const ry = (hi[1] - lo[1]) * 0.5;
    const rz = (hi[2] - lo[2]) * 0.5;
    // A tower may be taller than the window's assumed caster height.
    // Its shadow can reach the far window even with its base in the hole.
    if (hole !== undefined && hi[2] * tileToWorld[10]! + tileToWorld[14]! <= hole.maxCasterHeight) {
      // The placement only translates and uniformly scales the tile.
      const dx = Math.abs(tileToWorld[12]! + x * tileToWorld[0]! - hole.x) + rx * tileToWorld[0]!;
      const dy = Math.abs(tileToWorld[13]! + y * tileToWorld[5]! - hole.y) + ry * tileToWorld[5]!;
      if (dx * dx + dy * dy <= hole.radius * hole.radius) continue;
    }
    if (outsideWindow(tileToClip, 0, x, y, z, rx, ry, rz) || outsideWindow(tileToClip, 1, x, y, z, rx, ry, rz)) continue;
    appendRun(shadows, model.shadow);
  }
  return shadows;
}

/** Support of the box along one row of the light matrix, with room for float32 rounding. */
function outsideWindow(m: Mat4, axis: number, x: number, y: number, z: number, rx: number, ry: number, rz: number): boolean {
  const a = m[axis]!, b = m[axis + 4]!, c = m[axis + 8]!;
  const center = a * x + b * y + c * z + m[axis + 12]!;
  const radius = Math.abs(a) * rx + Math.abs(b) * ry + Math.abs(c) * rz;
  return Math.abs(center) > 1.00001 + radius;
}

/** Adds a model's triangles, to the last run when they follow it, count from the same vertex and say the same height. */
function appendRun(runs: number[], model: ModelTileRange): void {
  const first = Math.floor(model.firstIndex / 3);
  const count = Math.floor(model.indexCount / 3);
  const last = runs.length - runStride;
  const third = model.firstVertex + (model.drawHeight ?? 0) * runHeightStep;
  if (last >= 0 && runs[last]! + runs[last + 1]! === first && runs[last + 2] === third) runs[last + 1]! += count;
  else runs.push(first, count, third);
}

/** The triangles the runs hold. */
export function runTriangleCount(runs: readonly number[]): number {
  let count = 0;
  for (let i = 1; i < runs.length; i += runStride) count += runs[i]!;
  return count;
}
