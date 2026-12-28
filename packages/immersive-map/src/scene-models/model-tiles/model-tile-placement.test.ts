// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { ImmersiveMapProjection } from "../../geo/immersive-map-projection.ts";
import { mat4TransformVec4 } from "../../math/matrix.ts";
import { modelTilePlacement } from "./model-tile-placement.ts";

describe("modelTilePlacement", () => {
  it("places a model tile where the map tile is", () => {
    const flat = { pan: [0.1, -0.2] as const, renderMapSize: 4096 };
    const tile = { x: 9904, y: 5121, z: 14 };
    const [ex, ey, size] = ImmersiveMapProjection.flatTileOriginAndSize(tile.x, tile.y, tile.z, 1, flat.pan, flat.renderMapSize);
    const placement = modelTilePlacement(tile, 1, flat);
    expect(placement.origin).toEqual([ex, ey, 0]);
    expect(placement.scale).toBe(size / 4096);
    const far = mat4TransformVec4(placement.modelMatrix, [4096, 4096, 0, 1]);
    expect(far[0]).toBeCloseTo(ex + size, 9);
    expect(far[1]).toBeCloseTo(ey + size, 9);
    // Heights take the same scale.
    expect(mat4TransformVec4(placement.modelMatrix, [0, 0, 4096, 1])[2]).toBeCloseTo(size, 9);
  });
});
