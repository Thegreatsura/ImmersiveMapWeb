// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * Which tiles of a pyramid of its own, the roads', a frame shows over the
 * map's ground, and the pieces of ground beside the view, whose map tiles are
 * loaded for the models that reach into it: the core's own rule
 * (`map_frame::pyramid`, the Swift `PyramidCoverage`) in the frame's Wasm,
 * over the engine's squares.
 *
 * The pyramid follows the map's rings: the ground of a target is shown by the
 * pyramid's tile of the target's own zoom and by no other zoom's, and the
 * frame's finest targets stand for the camera's zoom, which the map draws
 * stretched past its tileset. Each piece of ground is in one tile.
 */

import { pyramidNeighbours as neighbours, pyramidPieceNeighbours as pieceNeighbours, pyramidPieces as pieces, pyramidSquares as squares } from "../../wasm/frame_wasm/frame_wasm.js";
import type { VisibleContentState } from "../visibility/visible-content-state.ts";
import type { VisibleTile } from "./place-tile.ts";

/** The zooms a pyramid has tiles at. A closer camera sees the deepest. */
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

function readSquares(values: Int32Array): VisibleTile[] {
  return Array.from({ length: values.length / squareStride }, (_, i) => squareAt(values, i * squareStride));
}

/**
 * The tiles over the frame's targets, in the targets' order, each once and no
 * two on the same ground. `baseZoom` is the zoom of the frame's finest
 * targets (`VisibleContentState.tileZoomLevel`).
 */
export function pyramidSquares(targets: readonly VisibleTile[], baseZoom: number, cameraZoom: number, zooms: PyramidZooms): VisibleTile[] {
  if (targets.length === 0) return [];
  return readSquares(squares(flatSquares(targets), baseZoom, cameraZoom, zooms.coarsest, zooms.deepest));
}

/**
 * The tiles standing next to `tiles`, for what reaches over its tile's edge
 * into the view: one ring round each, of its zoom, off the ground `tiles`
 * have. None stands farther than `reach` tiles of `baseZoom` from the tile
 * `center`, `undefined` for no bound.
 */
export function pyramidNeighbours(tiles: readonly VisibleTile[], baseZoom: number, center: readonly [x: number, y: number], reach: number | undefined): VisibleTile[] {
  if (tiles.length === 0) return [];
  return readSquares(neighbours(flatSquares(tiles), baseZoom, center[0], center[1], reach ?? -1));
}

/** What a frame's tiles of a pyramid are found by, the frame's coverage. */
export type PyramidCoverageView = Pick<VisibleContentState, "visibleTiles" | "tileZoomLevel" | "center" | "flatRingBands">;

/**
 * The tiles next to `squares`, the frame's own (`pyramidNeighbours`). They
 * end with the last ring that has tiles of the pyramid.
 */
export function pyramidFrameNeighbours(squares: readonly VisibleTile[], { tileZoomLevel, center, flatRingBands }: PyramidCoverageView, zooms: PyramidZooms): VisibleTile[] {
  const reach = ringReach(flatRingBands, zooms.coarsest);
  return pyramidNeighbours(squares, tileZoomLevel, [Math.floor(center.tileX), Math.floor(center.tileY)], reach);
}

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

/**
 * The tiles a frame wants of a pyramid whose objects reach over their tiles'
 * edges (the road tiles'): the ones over the ground in view, in the
 * coverage's own order (finest first, which is nearest first), and after
 * them the ones next to those.
 */
export function pyramidWantedTiles(view: PyramidCoverageView, cameraZoom: number, zooms: PyramidZooms): VisibleTile[] {
  const squares = pyramidSquares(view.visibleTiles, view.tileZoomLevel, cameraZoom, zooms);
  return [...squares, ...pyramidFrameNeighbours(squares, view, zooms)];
}
