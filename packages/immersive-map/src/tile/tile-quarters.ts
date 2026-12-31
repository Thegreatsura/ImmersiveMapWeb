// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The four quarters of a tile: the squares of its four children. A tile
 * coarser than the tileset's deepest zoom keeps its trees quarter by
 * quarter, so the frame draws a quarter where its child is not there to. The
 * buildings are cut finer (building-tile-cells.ts). Numbered by where a quarter lies in tile space, x east and y
 * south: 0 north-west, 1 north-east, 2 south-west, 3 south-east.
 */

import type { Tile } from "./tile.ts";

export const quarterCount = 4;
/** Every quarter: the mask a whole tile draws with. */
export const quartersAll = 0b1111;

export function quarterChild(tile: Tile, quarter: number): Tile {
  return { x: tile.x * 2 + (quarter & 1), y: tile.y * 2 + (quarter >> 1), z: tile.z + 1 };
}
