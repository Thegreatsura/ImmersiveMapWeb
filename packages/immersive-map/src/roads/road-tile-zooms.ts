// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import type { PyramidZooms } from "../tile/placement/pyramid-coverage.ts";

/**
 * The zooms there are road tiles at, a pyramid over the same ground as the
 * model tiles': ground the map shows at a zoom shows the road tile of that
 * zoom, lighter in the coarser ones. A camera closer than the deepest zoom
 * sees the deepest zoom's tiles, and one farther than the coarsest sees the
 * map's own flat roads. The core's `road-tile` names the same zooms
 * (`COARSEST_ZOOM`, `DEEPEST_ZOOM`).
 */
export const roadTileZooms: PyramidZooms = Object.freeze({ coarsest: 13, deepest: 16 });

/**
 * The coarsest zoom whose road tiles hold every road of their square (the
 * core's `EVERY_ROAD_ZOOM`). A coarser tile holds the bridges of its square
 * alone, so the map's own flat roads draw under it.
 */
export const everyRoadZoom = 14;
