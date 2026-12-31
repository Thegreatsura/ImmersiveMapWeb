// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The cells of a building tile, a port of what the frames read of the Swift
 * `BuildingTileCells` (the core's `tile_parse::buildings::cells`): the
 * squares of the tiles up to three zooms finer, by which a tile with finer
 * ones in it draws the ground they leave it, buildings and models alike.
 *
 * What a tile draws is a mask of the finest cells, eight by eight, a bit
 * each, whatever the tile's zoom. Its buildings are cut into cells that may
 * be coarser: such a cell draws when every bit of it is set. A cell is
 * numbered along the Z-order curve from the north-west, x east and y south:
 * the order of the quarters (tile-quarters.ts), so the bits of a quarter
 * follow one another. The mask is two words of 32 bits, as it crosses from
 * the Wasm.
 */

/** A mask of a tile's 64 cells: the first 32 in `low`, the rest in `high`, both unsigned. */
export interface CellMask {
  readonly low: number;
  readonly high: number;
}

const wholeWord = 0xffff_ffff;

/** Every cell: the mask a whole tile draws with. */
export const allCells: CellMask = Object.freeze({ low: wholeWord, high: wholeWord });

export const isWholeMask = ({ low, high }: CellMask): boolean => low === wholeWord && high === wholeWord;

export const isEmptyMask = ({ low, high }: CellMask): boolean => low === 0 && high === 0;

/** Names a mask, for a caster's key. */
export const cellMaskKey = ({ low, high }: CellMask): string => `${low},${high}`;

export function cellMaskIntersection(a: CellMask, b: CellMask): CellMask {
  return { low: (a.low & b.low) >>> 0, high: (a.high & b.high) >>> 0 };
}

export function cellMaskUnion(a: CellMask, b: CellMask): CellMask {
  return { low: (a.low | b.low) >>> 0, high: (a.high | b.high) >>> 0 };
}

/** Whether the mask has the finest cell `cell`. */
export function maskHasCell({ low, high }: CellMask, cell: number): boolean {
  return (((cell < 32 ? low : high) >>> (cell & 31)) & 1) === 1;
}

/** The quarters with any cell of the mask (tile-quarters.ts): what a pass's camera leaves tiles out by, a coarser cut than the cells' and so fewer draws. */
export function quartersOfCells({ low, high }: CellMask): number {
  return ((low & 0xffff) !== 0 ? 1 : 0) | (low >>> 16 !== 0 ? 2 : 0) | ((high & 0xffff) !== 0 ? 4 : 0) | (high >>> 16 !== 0 ? 8 : 0);
}

/** The cells of the quarters in `quarters`. */
export function cellsOfQuarters(quarters: number): CellMask {
  const word = (two: number): number => (((two & 1) !== 0 ? 0xffff : 0) | ((two & 2) !== 0 ? 0xffff_0000 : 0)) >>> 0;
  return { low: word(quarters), high: word(quarters >> 2) };
}

/**
 * The runs of `starts` (where each cell's indices start, the last their
 * count) that `mask` draws, cells one after another joined into one run. No
 * `starts` is a tile kept whole: `whole` is drawn when the mask holds every
 * cell, and nothing otherwise.
 */
export function cellRuns(starts: readonly number[], whole: readonly [start: number, end: number], mask: CellMask): [start: number, end: number][] {
  if (isWholeMask(mask)) return whole[1] > whole[0] ? [[whole[0], whole[1]]] : [];
  const count = starts.length - 1;
  // One cell is the whole tile, which only a whole mask draws.
  if (count < 2) return [];
  const bits = 64 / count;
  const cell = 2 ** bits - 1;
  const runs: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    const at = i * bits;
    if ((((at < 32 ? mask.low : mask.high) >>> (at & 31)) & cell) >>> 0 !== cell) continue;
    const start = starts[i]!;
    const end = starts[i + 1]!;
    if (end <= start) continue;
    const last = runs.at(-1);
    if (last !== undefined && last[1] === start) last[1] = end;
    else runs.push([start, end]);
  }
  return runs;
}
