// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * Which of a tile's shadow meshes cast in a window of the light. A model
 * that stands in for no building has no box to cast for it, and casts by a
 * few triangles of its own in the tile's shadow buffers, a range of them a
 * model. The shadow pass leaves out the ones outside the window it renders.
 * The models themselves, the world pass's, are never told apart: they draw
 * by the tile's cells (model-tile-cells.ts).
 */

import type { Mat4 } from "../../math/matrix.ts";
import type { ShadowCasterHole } from "../../shadows/shadow-map-reuse-controller.ts";
import { appendRun, type ModelTileRun } from "./model-tile-cells.ts";

/** A model of a tile as the shadow pass reads it: its box in tile space and its range of the tile's shadow indices. */
export interface ModelTileCaster {
  readonly boundsMinimum: readonly [number, number, number];
  readonly boundsMaximum: readonly [number, number, number];
  /** `undefined` for a model that casts no shadow of its own. */
  readonly shadow?: { readonly firstIndex: number; readonly indexCount: number };
}

/**
 * The shadow meshes of the models that cast in a window of the light, as
 * runs of the tile's shadow indices. Casters are culled against the light's
 * orthographic window, including on a partial redraw. A model outside the
 * eye's view may shadow a neighbour. Depth is clamped by
 * modelTileShadowVertex, so only x and y can reject a box. A model without a
 * shadow mesh stands in for a building, which casts for it
 * (`BuildingExtrusionSubsystem`), so it casts nothing here.
 */
export function modelShadowRuns(models: readonly ModelTileCaster[], tileToClip: Mat4, tileToWorld: Mat4, hole?: ShadowCasterHole): ModelTileRun[] {
  const shadows: ModelTileRun[] = [];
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
    appendRun(shadows, model.shadow.firstIndex, model.shadow.firstIndex + model.shadow.indexCount);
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
