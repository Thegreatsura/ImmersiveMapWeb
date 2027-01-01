// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// Ported from the Swift `LabelZoomHeadTests`: how many of a tile's labels the
// working set takes at a camera zoom. The set packed from the heads is in
// base-label-cache.test.ts, the vertices drawn of them in label-runs.test.ts.

import { describe, expect, test } from "vitest";
import { LabelZoomHead } from "./label-zoom-head.ts";
import { labelCountThroughZoom } from "./tile-text-labels.ts";

const labels = (...zooms: number[]) => ({ minCameraZoom: Float32Array.from(zooms) });
const dark = () => false;

describe("LabelZoomHead", () => {
  test("the set takes the zoom reached and the one ahead", () => {
    const tile = labels(0, 15, 16, 16, 17);
    expect([15.2, 15.5, 16.4, 17].map((zoom) => LabelZoomHead.count(tile, zoom, 0, dark))).toEqual([2, 4, 4, 5]);
  });

  test("a label the camera has reached is always taken, whatever the set held", () => {
    const tile = labels(0, 15, 16, 17, 18);
    for (let zoom = 14; zoom <= 19; zoom += 0.05) {
      for (let held = 0; held <= 5; held++) expect(LabelZoomHead.count(tile, zoom, held, dark)).toBeGreaterThanOrEqual(labelCountThroughZoom(tile, zoom));
    }
  });

  test("a label in the set leaves farther ahead than it joins", () => {
    const tile = labels(15, 16);
    expect(LabelZoomHead.count(tile, 15.3, 1, dark)).toBe(1);
    expect(LabelZoomHead.count(tile, 15.3, 2, dark)).toBe(2);
    expect(LabelZoomHead.count(tile, 15.1, 2, dark)).toBe(1);
  });

  test("a lit label stays until it has faded out", () => {
    const tile = labels(15, 16, 16);
    const asked: [number, number][] = [];
    const lit = (start: number, end: number) => asked.push([start, end]) > 0;
    expect(LabelZoomHead.count(tile, 15, 3, lit)).toBe(3);
    expect(asked).toEqual([[1, 3]]);
    expect(LabelZoomHead.count(tile, 15, 3, dark)).toBe(1);
  });
});
