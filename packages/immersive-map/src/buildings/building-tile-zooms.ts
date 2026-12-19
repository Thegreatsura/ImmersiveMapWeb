// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import type { PyramidZooms } from "../tile/placement/pyramid-coverage.ts";

/** The zooms the building tiles are at (the Swift `BuildingTile.zooms`). A closer camera draws the tiles of the deepest. */
export const buildingTileZooms: PyramidZooms = Object.freeze({ coarsest: 13, deepest: 16 });
