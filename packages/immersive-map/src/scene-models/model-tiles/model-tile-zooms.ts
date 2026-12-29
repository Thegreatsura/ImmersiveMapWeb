// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import type { PyramidZooms } from "../../tile/placement/pyramid-coverage.ts";

/**
 * The zooms there are model tiles at (the Swift
 * `ModelTileContents.zooms`), a pyramid over the same ground: a model is once
 * in each zoom it has a mesh for, in the tile its origin lies in, with the
 * same id and the same origin in every one. A map shows over its ground the
 * tile of that ground's own zoom and no other's, so a zoom a model is not in
 * shows none of it. A camera closer than the deepest zoom sees the deepest
 * zoom's tiles. The models come in the building tiles, whose pyramid begins a
 * zoom coarser (`buildingTileZooms`).
 */
export const modelTileZooms: PyramidZooms = Object.freeze({ coarsest: 12, deepest: 17 });
