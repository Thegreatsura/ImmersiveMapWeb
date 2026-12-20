// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { ImmersiveMapProjection } from "../../geo/immersive-map-projection.ts";
import { mat4TransformVec4 } from "../../math/matrix.ts";
import { type VisibleTile, visibleTileKey } from "../../tile/placement/place-tile.ts";
import { quarterChild } from "../../tile/tile-quarters.ts";
import { type FlatRingBand, flatRingBand } from "../../tile/visibility/flat-ring-rules.ts";
import { type ModelTileCoverage, modelTilePlacement, wantedModelTiles } from "./model-tile-placement.ts";

/** Swift `ModelTileWantedTilesTests`: which model tiles a frame asks for, and where one stands. */
const visible = (z: number, x: number, y: number, worldWrap = 0): VisibleTile => ({ tile: { x, y, z }, worldWrap });
const coverage = (visibleTiles: VisibleTile[], center: readonly [number, number], bands: FlatRingBand[]): ModelTileCoverage => ({
  visibleTiles,
  tileZoomLevel: 15,
  center: { tileX: center[0] + 0.5, tileY: center[1] + 0.5 },
  flatRingBands: bands,
});

/** The rings' own zooms, the distance taking nothing. */
const ringsAlone = { eye: [0, 0, 1], flatRenderState: { pan: [0, 0], renderMapSize: 1 }, zoomDrop: 0 } as const;

describe("wantedModelTiles", () => {
  /** The near ring's models in zoom 16, the far ring's in zoom 14, the ones in view first, and none past the last ring with model tiles. */
  it("follows the rings", () => {
    const near = visible(15, 19808, 10240);
    const far = visible(14, 9905, 5120);
    const beyond = visible(11, 1240, 640);
    const tiles = wantedModelTiles(coverage([near, far, beyond], [19808, 10240], [flatRingBand(15, 1, 1), flatRingBand(14, 3, 1), flatRingBand(11, 13, 1)]), 16.2, ringsAlone, []);

    expect(tiles.slice(0, 5)).toEqual([...[0, 1, 2, 3].map((quarter) => ({ tile: quarterChild(near.tile, quarter), worldWrap: 0 })), far]);
    expect(tiles.length).toBeGreaterThan(5);
    expect(new Set(tiles.map(visibleTileKey)).size).toBe(tiles.length);
    expect(tiles.every(({ tile }) => tile.z >= 13 && tile.z <= 16)).toBe(true);
    // Past the third ring.
    expect(tiles.filter(({ tile }) => tile.z === 14 && tile.x > 9905)).toEqual([]);
  });

  it("wants nothing where every ring is coarser than the models", () => {
    expect(wantedModelTiles(coverage([visible(12, 2476, 1280)], [2476, 1280], [flatRingBand(12, 1, 1)]), 12.5, ringsAlone, [])).toEqual([]);
  });
});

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
