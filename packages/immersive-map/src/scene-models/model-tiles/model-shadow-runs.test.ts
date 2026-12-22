// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { expect, test } from "vitest";
import { Frustum } from "../../camera/frustum.ts";
import { intersectShadowRuns, modelShadowRuns } from "./model-shadow-runs.ts";

const matrix = Float64Array.from([4, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, -1, -1, -4, 1]);
const tileMin = [-10, 0, 0] as const;
const tileMax = [10, 40, 100] as const;
const model = (firstIndex: number, x: number) => ({
  firstIndex,
  indexCount: 6,
  boundsMinimum: [x, 0, 0] as const,
  boundsMaximum: [x + 1, 40, 100] as const,
});

test("a shadow keeps depth-clamped geometry and a quantized edge, merging neighbouring runs", () => {
  const clip = new Frustum();
  clip.update(matrix, "clamp");
  expect(modelShadowRuns(clip, [model(0, -4), model(6, 0.0001), model(12, 1), model(18, -3)], tileMin, tileMax, 24)).toEqual([0, 12, 18, 6]);
  clip.update(matrix);
  expect(clip.isBoxVisibleXYZ(0, 0, 0, 1, 1, 1)).toBe(false);
});

test("missing ranges keep their triangles, and overlapping ranges keep the original draw", () => {
  const clip = new Frustum();
  clip.update(matrix, "clamp");
  expect(modelShadowRuns(clip, [], tileMin, tileMax, 12)).toEqual([0, 12]);
  expect(modelShadowRuns(clip, [model(3, 3)], tileMin, tileMax, 12)).toEqual([0, 3, 9, 3]);
  expect(modelShadowRuns(clip, [model(0, 3), model(3, -2)], tileMin, tileMax, 12)).toEqual([0, 12]);
  const outside = matrix.slice();
  outside[12] = -6;
  clip.update(outside, "clamp");
  expect(modelShadowRuns(clip, [], tileMin, tileMax, 12)).toEqual([]);
});

test("a shadow clipped by the light cannot bring back app-hidden models", () => {
  expect(intersectShadowRuns([0, 12, 15, 30], [1, 2, 4, 3, 10, 7])).toEqual([3, 6, 15, 6, 30, 15]);
  expect(intersectShadowRuns([0, 3], [1, 8])).toEqual([]);
  expect(intersectShadowRuns([], [1, 8])).toEqual([]);
});
