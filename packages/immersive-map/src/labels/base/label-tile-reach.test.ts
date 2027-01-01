// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// Ported from the Swift `LabelTileReachTests`: which tiles the label working
// set takes by their distance.

import { describe, expect, test } from "vitest";
import { mat4FromColumns } from "../../math/matrix.ts";
import { LabelTileReach, labelUVBounds } from "./label-tile-reach.ts";

describe("LabelTileReach", () => {
  /** A depth that grows to the north (y) and falls with the height (z), as a tilted camera's does: w = 1 + 0.5y - 0.25z. */
  const reach = new LabelTileReach(mat4FromColumns([1, 0, 0, 0], [0, 1, 0, 0.5], [0, 0, 1, -0.25], [0, 0, 0, 1]), 2);
  const origin = [-3, 4, 2] as const;

  test("a tile is as deep as its nearest edge", () => {
    expect(reach.nearestDepth(origin, [0, 0, 1, 1], 0, 0)).toBeCloseTo(3, 5);
  });

  test("a roof brings a tile nearer", () => {
    expect(reach.nearestDepth(origin, [0, 0, 1, 1], 0, 4)).toBeCloseTo(2, 5);
  });

  // v grows from the north edge, so a road past v 1 runs south.
  test("a road past the edge brings a tile nearer", () => {
    expect(reach.nearestDepth(origin, labelUVBounds({ pathInputs: [[0.5, 0.5], [0.5, 1.5]] }), 0, 0)).toBeCloseTo(2.5, 5);
  });

  test("a tile joins in reach and leaves past it once dark", () => {
    const lit = () => true;
    const dark = () => false;
    expect(reach.keeps(2, false, dark)).toBe(true);
    expect(reach.keeps(2.2, false, dark)).toBe(false);
    expect(reach.keeps(2.2, true, dark)).toBe(true);
    expect(reach.keeps(3, true, dark)).toBe(false);
    expect(reach.keeps(3, true, lit)).toBe(true);
  });
});
