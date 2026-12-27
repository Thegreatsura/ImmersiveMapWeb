// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * Where the map's own flat roads are left out: inside the square of every
 * road tile the frame draws as a mesh that holds every road of its square
 * (`everyRoadZoom`), and of a tile sent in pieces inside the cells its
 * pieces cover (`coveredRoadSquares`). A coarser road tile holds the
 * bridges alone and leaves no flat road out.
 * The flat roads are drawn by the map's tiles, whose zooms are not the road
 * tiles', so a map tile is told which of its sixteen cells, four by four, to
 * draw no road in (tile.wgsl, `kTileRoadsHidden`).
 *
 * A map tile inside a drawn road tile draws no road at all. One that road
 * tiles one or two zooms finer lie in leaves out their cells. A road tile
 * three zooms finer or more is smaller than a cell: the flat roads stay
 * under it.
 *
 * The answer is worked out from the frame's drawn road tiles alone and
 * kept nowhere: the flat roads are gone in the frame a road tile is first
 * drawn and back in the frame it is not.
 */

import type { VisibleTile } from "../tile/placement/place-tile.ts";
import { type Tile, tileCovers } from "../tile/tile.ts";
import { everyRoadZoom, roadTileZooms } from "./road-tile-zooms.ts";

/** The deepest zoom of the road tiles, whose squares are the cells a tile in pieces covers (the core's `DEEPEST_ZOOM`). */
const cellZoom = roadTileZooms.deepest;

/**
 * The squares a drawn road tile holds every road of: the tile itself where
 * its pieces cover every cell of it, and otherwise its covered cells, each
 * a square of the deepest zoom. `cells` is the tile's mask (the core's
 * `road_tile::pieces`): the cell `x` from the west and `y` from the north of
 * a tile `n` cells a side is the bit `y * n + x`. A tile of the bridges
 * alone covers none.
 */
export function coveredRoadSquares(tile: Tile, cells: number): Tile[] {
  if (tile.z < everyRoadZoom) return [];
  const deeper = Math.min(Math.max(cellZoom - tile.z, 0), 2);
  const side = 1 << deeper;
  const every = 2 ** (side * side) - 1;
  if ((cells & every) === every) return [tile];
  const squares: Tile[] = [];
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      if ((cells & (1 << (y * side + x))) !== 0) squares.push({ z: tile.z + deeper, x: tile.x * side + x, y: tile.y * side + y });
    }
  }
  return squares;
}

/** Every cell: the tile draws no road. */
export const allRoadCells = 0xffff;

/**
 * The cells of the map tile `source`, drawn in the copy `worldWrap` of the
 * world, that the road tiles of `drawn` with every road cover: the cell `x` from the west and
 * `y` from the north is the bit `y * 4 + x`.
 */
export function hiddenRoadCells(source: Tile, worldWrap: number, drawn: readonly VisibleTile[]): number {
  let cells = 0;
  for (const road of drawn) {
    const tile = road.tile;
    if (road.worldWrap !== worldWrap || tile.z < everyRoadZoom) continue;
    if (tile.z <= source.z) {
      if ((tile.z === source.z && tile.x === source.x && tile.y === source.y) || tileCovers(tile, source)) return allRoadCells;
      continue;
    }
    const finer = tile.z - source.z;
    if (finer > 2 || !tileCovers(source, tile)) continue;
    // The road tile's square in cells of the map tile.
    const side = 4 >> finer;
    const x = (tile.x - (source.x << finer)) * side;
    const y = (tile.y - (source.y << finer)) * side;
    for (let dy = 0; dy < side; dy++) for (let dx = 0; dx < side; dx++) cells |= 1 << ((y + dy) * 4 + x + dx);
  }
  return cells;
}
