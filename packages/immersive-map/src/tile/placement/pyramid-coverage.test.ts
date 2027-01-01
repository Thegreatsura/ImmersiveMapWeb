// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The pieces of ground beside the view, as the engine asks the core for them
// (the Swift `PyramidCoverageTests`).

import { describe, expect, test } from "vitest";
import { buildingZoomsBesideTheView } from "../../buildings/building-tile-zooms.ts";
import type { Tile } from "../tile.ts";
import { visibleTileKey } from "./place-tile.ts";
import { flatRingBand } from "../visibility/flat-ring-rules.ts";
import { framePiecesBeside, type PyramidCoverageView } from "./pyramid-coverage.ts";

const near: Tile = { z: 15, x: 19900, y: 10300 };

describe("framePiecesBeside", () => {
  const view = (z: number, tile: Tile): PyramidCoverageView => ({ visibleTiles: [{ tile, worldWrap: 0 }], tileZoomLevel: z, center: { tileX: tile.x + 0.5, tileY: tile.y + 0.5 }, flatRingBands: [flatRingBand(z, 2, 1)] });

  test("are the tiles around the view, at the zooms whose models reach over", () => {
    const pieces = framePiecesBeside(view(15, near), buildingZoomsBesideTheView);
    expect(pieces).toHaveLength(8);
    expect(new Set(pieces.map((p) => visibleTileKey(p.tile)))).not.toContain(visibleTileKey({ tile: near, worldWrap: 0 }));
    expect(framePiecesBeside(view(12, { z: 12, x: 2476, y: 1285 }), buildingZoomsBesideTheView), "none under zoom 13").toEqual([]);
  });
});
