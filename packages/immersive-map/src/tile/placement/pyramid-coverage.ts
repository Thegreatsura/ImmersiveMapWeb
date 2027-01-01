// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The pieces of ground beside the view, whose map tiles are loaded for the
 * models that reach into it: the core's own rule (`map_frame::pyramid`, the
 * Swift `PyramidCoverage`) in the frame's Wasm, over the engine's squares.
 */

import { pyramidPieceNeighbours as pieceNeighbours, pyramidPieces as pieces } from "../../wasm/frame_wasm/frame_wasm.js";
import type { VisibleContentState } from "../visibility/visible-content-state.ts";
import type { VisibleTile } from "./place-tile.ts";

/** The zooms there are tiles at. */
export interface PyramidZooms {
  readonly coarsest: number;
  readonly deepest: number;
}

/** Ints per square of the flat arrays: z, x, y and the copy of the world. */
const squareStride = 4;

/** The squares as they cross to the Wasm. */
export function flatSquares(tiles: readonly VisibleTile[]): Int32Array {
  const values = new Int32Array(tiles.length * squareStride);
  tiles.forEach(({ tile, worldWrap }, i) => values.set([tile.z, tile.x, tile.y, worldWrap], i * squareStride));
  return values;
}

/** The square whose four ints start at `at`. */
export function squareAt(values: Int32Array, at: number): VisibleTile {
  return { tile: { z: values[at]!, x: values[at + 1]!, y: values[at + 2]! }, worldWrap: values[at + 3]! };
}

/** What the pieces beside a frame are found by, the frame's coverage. */
export type PyramidCoverageView = Pick<VisibleContentState, "visibleTiles" | "tileZoomLevel" | "center" | "flatRingBands">;

/**
 * A piece of the ground: a square, and the tile of the map that has it, the
 * square's own or a coarser one, a part of which finer tiles cover.
 */
export interface PyramidPiece {
  readonly square: VisibleTile;
  readonly tile: VisibleTile;
}

/** Ints per piece of the flat arrays: the square and the tile. */
const pieceStride = 2 * squareStride;

/** The pieces as they cross to the Wasm. */
export function flatPieces(all: readonly PyramidPiece[]): Int32Array {
  return flatSquares(all.flatMap(({ square, tile }) => [square, tile]));
}

/**
 * The pieces of ground next to the frame's, in tiles of `zooms`, each tile
 * with the pieces of it no target covers. They end with the last ring that
 * has tiles of those zooms.
 */
export function framePiecesBeside({ visibleTiles, tileZoomLevel, center, flatRingBands }: PyramidCoverageView, zooms: PyramidZooms): PyramidPiece[] {
  if (visibleTiles.length === 0) return [];
  const reach = ringReach(flatRingBands, zooms.coarsest) ?? -1;
  const values = pieceNeighbours(pieces(flatSquares(visibleTiles)), tileZoomLevel, Math.floor(center.tileX), Math.floor(center.tileY), reach, zooms.coarsest, zooms.deepest);
  return Array.from({ length: values.length / pieceStride }, (_, i) => ({ square: squareAt(values, i * pieceStride), tile: squareAt(values, i * pieceStride + squareStride) }));
}

/** How far from the centre the last ring with tiles of `coarsest` or finer reaches, `undefined` for no bound. */
function ringReach(bands: PyramidCoverageView["flatRingBands"], coarsest: number): number | undefined {
  return bands.filter((band) => band.zoom >= coarsest).at(-1)?.distance;
}
