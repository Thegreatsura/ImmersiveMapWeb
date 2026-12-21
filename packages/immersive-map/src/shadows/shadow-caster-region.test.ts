// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { describe, expect, test } from "vitest";
import { ImmersiveMapProjection } from "../geo/immersive-map-projection.ts";
import { Matrix } from "../math/matrix.ts";
import type { Vec2 } from "../math/vec.ts";
import { visibleQuarters } from "../tile/visibility/quarter-frustum.ts";
import { type ShadowCasterBounds, type ShadowCasterBox, ShadowCasterRegionResolver } from "./shadow-caster-region.ts";
import { ShadowMapReuseController } from "./shadow-map-reuse-controller.ts";

const renderMapSize = 1024;
const pan: Vec2 = [0, 0];
const keyOf = (x: number, y: number, z: number) => ShadowMapReuseController.casterKey({ resident: {}, placeIn: { tile: { x, y, z }, worldWrap: 0 }, quarters: 0b1111 });
// A light straight down over the square from -64 to 64 in world xy: clip x and y are the world's over 64.
const lightProjectionView = Matrix.metalOrthographicMatrix(new Float64Array(16), -64, 64, -64, 64, -100, 100);

describe("ShadowCasterRegionResolver", () => {
  test("a caster's tile maps to its texels, a texel wider on every side", () => {
    // Tile 512/512 at zoom 10 spans world x 0 to 1 and y -1 to 0 (the row grows south).
    const [ox, oy, size] = ImmersiveMapProjection.flatTileOriginAndSize(512, 512, 10, 0, pan, renderMapSize);
    expect([ox, oy, size]).toEqual([0, -1, 1]);
    const region = ShadowCasterRegionResolver.resolve([keyOf(512, 512, 10)], lightProjectionView, pan, renderMapSize, [0, 0], 1024)!;
    // x 0 to 1 is texels 512 to 520, y -1 to 0 is texels 512 to 520 (v grows down): one texel more each side.
    expect(region.scissor).toEqual([511, 511, 10, 10]);
  });

  test("the cropped camera culls what lies outside the region", () => {
    const region = ShadowCasterRegionResolver.resolve([keyOf(512, 512, 10)], lightProjectionView, pan, renderMapSize, [0, 0], 1024)!;
    expect(visibleQuarters(region.cullingProjectionView, 0, -1, 1, 0, 0b1111, true)).toBe(0b1111);
    expect(visibleQuarters(region.cullingProjectionView, 4, -1, 1, 0, 0b1111, true)).toBe(0);
    expect(visibleQuarters(lightProjectionView, 4, -1, 1, 0, 0b1111, true)).toBe(0b1111);
  });

  test("the rectangle holds every changed caster", () => {
    const region = ShadowCasterRegionResolver.resolve([keyOf(512, 512, 10), keyOf(515, 510, 10)], lightProjectionView, pan, renderMapSize, [0, 0], 1024)!;
    // x 0 to 4 and y -1 to 2.
    expect(region.scissor).toEqual([511, 495, 34, 26]);
  });

  test("casters outside the window clamp to the slice", () => {
    const region = ShadowCasterRegionResolver.resolve([keyOf(600, 512, 10)], lightProjectionView, pan, renderMapSize, [0, 0], 1024)!;
    expect(region.scissor[2] * region.scissor[3]).toBe(0);
  });

  test("a working buffer change invalidates just the changed buildings of the same tile", () => {
    const a = keyOf(32, 32, 6);
    const b = keyOf(32, 32, 6);
    const box = { min: [256, 256, 0], max: [512, 512, 100] } as const;
    const bounds: ShadowCasterBounds = {
      min: [0, 0, 0], max: [4096, 4096, 800],
      replacements: new Map<string, ShadowCasterBox>([["house", box], ["tower", { min: [3000, 3000, 0], max: [4000, 4000, 800] }]]),
    };
    const before = new Map([[a, { bounds, hidden: new Set(["tower"]) }]]);
    const after = new Map([[b, { bounds, hidden: new Set(["tower", "house"]) }]]);
    const changed = ShadowCasterRegionResolver.changedBounds([a], new Set([b]), before, after);
    expect(changed.get(a)).toEqual(box);
    expect(changed.get(b)).toEqual(box);
    const result = ShadowCasterRegionResolver.resolve([a, b], lightProjectionView, pan, renderMapSize, [0, 400], 1024, changed);
    expect(result?.scissor).toEqual([519, 623, 10, 10]);
    const restored = ShadowCasterRegionResolver.changedBounds([b], new Set([a]), after, before);
    expect(restored.get(b)).toEqual(box);

    // Reloaded or moved geometry may differ outside the changed building.
    const reloaded = new Map([[b, { bounds: { ...bounds }, hidden: new Set(["tower", "house"]) }]]);
    expect(ShadowCasterRegionResolver.changedBounds([a], new Set([b]), before, reloaded).get(a)).toBe(bounds);
    const other = keyOf(33, 32, 6);
    const moved = new Map([[other, after.get(b)!]]);
    expect(ShadowCasterRegionResolver.changedBounds([a], new Set([other]), before, moved).get(a)).toBe(bounds);
  });

  test("a snapshot retains only the geometry of standing placements", () => {
    const tile = { x: 32, y: 32, z: 6 };
    const bounds = { min: [0, 0, 0], max: [4096, 4096, 100] } as const;
    const item = { resident: {}, placeIn: { tile, worldWrap: 0 }, quarters: 15, hidden: new Set(["tower"]), bounds };
    const snapshot = ShadowCasterRegionResolver.snapshot([item, { ...item, riseStep: 0 }, { ...item, resident: {}, bounds: undefined }]);
    expect(snapshot.size).toBe(1);
    expect(snapshot.get(ShadowMapReuseController.casterKey(item))).toEqual({ bounds, hidden: undefined });
  });

  test("opposite off-screen removals leave the slice alone", () => {
    const outside = [keyOf(602, 512, 10), keyOf(412, 512, 10)];
    const result = ShadowCasterRegionResolver.resolve(outside, lightProjectionView, pan, renderMapSize, [0, 0], 1024);
    expect(result?.scissor).toEqual([0, 0, 0, 0]);
  });

  test("a region over half the slice is no region", () => {
    // Zoom 3 tiles span 128 world units a side, each over a quarter of the window: three of them cover three quarters.
    expect(ShadowCasterRegionResolver.resolve([keyOf(3, 3, 3), keyOf(4, 3, 3), keyOf(3, 4, 3)], lightProjectionView, pan, renderMapSize, [0, 0], 1024)).toBeUndefined();
    expect(ShadowCasterRegionResolver.resolve([keyOf(3, 3, 3)], lightProjectionView, pan, renderMapSize, [0, 0], 1024)).toBeDefined();
  });
});
