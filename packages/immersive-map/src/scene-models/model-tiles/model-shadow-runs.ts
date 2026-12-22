// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import type { Frustum } from "../../camera/frustum.ts";
import type { ModelTileCullModel } from "./model-tile-culling.ts";

/**
 * Index ranges of the models reaching the light's window, or the scissor
 * of a partial redraw. The light sees casters behind the camera too.
 * Bounds precede quantization: leave one unorm16 step on either side.
 * Unknown ranges stay in the draw, including a tile with no model table.
 */
export function modelShadowRuns(
  clip: Frustum,
  models: readonly ModelTileCullModel[],
  minimum: readonly [number, number, number],
  maximum: readonly [number, number, number],
  indexCount: number,
): number[] {
  const margin = 1 / 65535;
  if (!clip.isBoxVisibleXYZ(-margin, -margin, -margin, 1 + margin, 1 + margin, 1 + margin)) return [];
  const runs: number[] = [];
  const [x, y, z] = minimum;
  const sx = maximum[0] > x ? 1 / (maximum[0] - x) : 0;
  const sy = maximum[1] > y ? 1 / (maximum[1] - y) : 0;
  const sz = maximum[2] > z ? 1 / (maximum[2] - z) : 0;
  let start = 0;
  let end = 0;
  for (const model of models) {
    const first = model.firstIndex;
    if (first < end || first + model.indexCount > indexCount) return [0, indexCount];
    end = first + model.indexCount;
    const low = model.boundsMinimum;
    const high = model.boundsMaximum;
    if (low[0] > high[0] || low[1] > high[1] || low[2] > high[2]) continue;
    if (clip.isBoxVisibleXYZ(
      (low[0] - x) * sx - margin, (low[1] - y) * sy - margin, (low[2] - z) * sz - margin,
      (high[0] - x) * sx + margin, (high[1] - y) * sy + margin, (high[2] - z) * sz + margin,
    )) continue;
    if (start < first) runs.push(start, first - start);
    start = end;
  }
  if (start < indexCount) runs.push(start, indexCount - start);
  return runs;
}

/** Intersect visible index ranges with the cut's triangle ranges. Both are sorted and disjoint. */
export function intersectShadowRuns(visible: readonly number[], kept: readonly number[]): number[] {
  const result: number[] = [];
  for (let i = 0, k = 0; i < visible.length && k < kept.length;) {
    const a = visible[i]!, b = a + visible[i + 1]!;
    const c = kept[k]! * 3, d = c + kept[k + 1]! * 3;
    const start = Math.max(a, c), end = Math.min(b, d);
    if (start < end) result.push(start, end - start);
    if (b <= d) i += 2;
    if (d <= b) k += 2;
  }
  return result;
}
