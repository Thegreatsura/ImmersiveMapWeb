// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The runs of a model tile's indices a frame draws, a port of the Swift
 * `ModelTileCells`. A tile's models are one mesh and one draw call. They lie
 * in its indices in the order of the cells of a grid over the tile
 * (`ModelTileMeta.cells`), along a Z-order curve, so a tile at the view's
 * edge draws only the cells the camera may see (`visibleCellRuns`), a call for
 * every run of consecutive cells. A tile partly under finer ones draws the
 * models of the ground they leave it, by the cells its buildings draw in
 * (`buildingCellRuns`). No model is culled by itself.
 */

import { type CellMask, isWholeMask, maskHasCell } from "../../buildings/building-tile-cells.ts";
import type { ModelTileCell } from "./model-tile-format.ts";

/** A run of a tile's indices, one draw: its first index and the one past its last. */
export type ModelTileRun = [start: number, end: number];

/** Adds the indices from `start` to `end`, to the last run when they follow it. Nothing for none. */
export function appendRun(runs: ModelTileRun[], start: number, end: number): void {
  if (end <= start) return;
  const last = runs.at(-1);
  if (last !== undefined && last[1] === start) last[1] = end;
  else runs.push([start, end]);
}

/** The runs of these ranges of a tile's indices, in their order, a range after another joined to it. */
export function rangeRuns(ranges: readonly { readonly firstIndex: number; readonly indexCount: number }[]): ModelTileRun[] {
  const runs: ModelTileRun[] = [];
  for (const { firstIndex, indexCount } of ranges) appendRun(runs, firstIndex, firstIndex + indexCount);
  return runs;
}

/**
 * The runs of `cells` that `isVisible` keeps, the cells one after another
 * on the curve joined into one run, or `undefined` when every cell with a
 * model is kept: the tile then draws whole.
 */
export function visibleCellRuns(cells: readonly ModelTileCell[], isVisible: (cell: ModelTileCell) => boolean): ModelTileRun[] | undefined {
  const runs: ModelTileRun[] = [];
  let isWhole = true;
  for (const cell of cells) {
    if (cell.indexCount <= 0) continue;
    if (isVisible(cell)) appendRun(runs, cell.firstIndex, cell.firstIndex + cell.indexCount);
    else isWhole = false;
  }
  return isWhole ? undefined : runs;
}

/**
 * The runs of the models that stand in the cells of `mask`
 * (building-tile-cells.ts), or `undefined` when every one does: the tile then
 * draws whole. The models are in the index buffer's order, each in the cell
 * its origin is in, so a tile partly under finer ones leaves out the models
 * of the ground those have, as it does the buildings.
 */
export function buildingCellRuns(models: readonly { readonly firstIndex: number; readonly indexCount: number; readonly buildingCell: number }[], mask: CellMask): ModelTileRun[] | undefined {
  if (isWholeMask(mask)) return undefined;
  const runs: ModelTileRun[] = [];
  let isWhole = true;
  for (const { firstIndex, indexCount, buildingCell } of models) {
    if (maskHasCell(mask, buildingCell)) appendRun(runs, firstIndex, firstIndex + indexCount);
    else isWhole = false;
  }
  return isWhole ? undefined : runs;
}

/**
 * What `runs` and `others` both hold, each in the index buffer's order with
 * no run over another: what is left of a tile some of whose models are
 * hidden, in the cells in view.
 */
export function runIntersection(runs: readonly ModelTileRun[], others: readonly ModelTileRun[]): ModelTileRun[] {
  const result: ModelTileRun[] = [];
  let i = 0;
  let j = 0;
  while (i < runs.length && j < others.length) {
    const a = runs[i]!;
    const b = others[j]!;
    const start = Math.max(a[0], b[0]);
    const end = Math.min(a[1], b[1]);
    if (start < end) result.push([start, end]);
    if (a[1] < b[1]) i++;
    else j++;
  }
  return result;
}

/** `runs` within `others`, where `undefined` is every index of the tile: `undefined` when both are. */
export function runsWithin(runs: readonly ModelTileRun[] | undefined, others: readonly ModelTileRun[] | undefined): readonly ModelTileRun[] | undefined {
  if (runs === undefined) return others;
  return others === undefined ? runs : runIntersection(runs, others);
}
