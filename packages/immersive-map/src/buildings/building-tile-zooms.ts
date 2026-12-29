// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import type { PyramidZooms } from "../tile/placement/pyramid-coverage.ts";

/** The zooms the building tiles are at (the Swift `BuildingTile.zooms`, the core's `COARSEST_ZOOM` and `DEEPEST_ZOOM`). A closer camera draws the tiles of the deepest. */
export const buildingTileZooms: PyramidZooms = Object.freeze({ coarsest: 11, deepest: 17 });

/**
 * The deepest zoom whose tiles hold whole blocks stacked by height, already
 * resolved by the server (the Swift `BuildingTile.deepestLayeredZoom`, the
 * core's `DEEPEST_LAYERED_ZOOM`). A building marked with a model may stand
 * beside the blocks at this zoom, and the parts of its house are never drawn
 * from a tile this coarse.
 */
export const deepestLayeredBuildingZoom = 12;
