// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { quartersAll } from "../../tile/tile-quarters.ts";
import { type ModelTileRun, quarterCellRuns, rangeRuns, runIntersection, runsWithin, visibleCellRuns } from "./model-tile-cells.ts";
import type { ModelTileCell, ModelTileMeta } from "./model-tile-format.ts";
import { tileCells, tileModels } from "./model-tile-mesh.ts";
import { modelShadowRuns, type ModelTileCaster } from "./model-tile-shadow-runs.ts";

/** Swift `ModelTileCellsTests`: the runs of a tile's indices a frame draws. */

/** Cells one after another in the index buffer, each of `counts` indices, the cell's place on the curve its box's x. */
function cellsOf(counts: readonly number[]): ModelTileCell[] {
  let firstIndex = 0;
  return counts.map((indexCount, i) => {
    const cell = { firstIndex, indexCount, boundsMinimum: [i, 0, 0] as const, boundsMaximum: [i + 1, 1, 1] as const };
    firstIndex += indexCount;
    return cell;
  });
}

/** The quarters' bits (tile-quarters.ts). */
const northWest = 1, northEast = 2, southWest = 4, southEast = 8;

describe("visibleCellRuns", () => {
  const cells = cellsOf([6, 9, 0, 12]);
  const visible = (...places: number[]) => visibleCellRuns(cells, (cell) => places.includes(cell.boundsMinimum[0]));

  it("is the whole tile when every cell with a model is in view", () => {
    expect(visible(0, 1, 3), "the empty cell is not asked about").toBeUndefined();
    expect(visibleCellRuns([], () => false), "a tile with no cells draws whole").toBeUndefined();
  });

  it("joins the cells that follow one another, over a cell with no model too", () => {
    expect(visible(0, 1)).toEqual([[0, 15]]);
    expect(visible(1, 3)).toEqual([[6, 27]]);
    expect(visible(0, 3)).toEqual([[0, 6], [15, 27]]);
    expect(visible()).toEqual([]);
  });
});

describe("quarterCellRuns", () => {
  // Sixteen cells, four a quarter, of three indices each: a quarter is twelve indices.
  const cells = cellsOf(new Array<number>(16).fill(3));

  it("is the whole tile for every quarter, and for a tile with no cells", () => {
    expect(quarterCellRuns(cells, quartersAll)).toBeUndefined();
    expect(quarterCellRuns([], southWest)).toBeUndefined();
  });

  it("takes a quarter's cells from the curve, which starts in the south-west and counts its rows from the south", () => {
    expect(quarterCellRuns(cells, southWest)).toEqual([[0, 12]]);
    expect(quarterCellRuns(cells, southEast)).toEqual([[12, 24]]);
    expect(quarterCellRuns(cells, northWest)).toEqual([[24, 36]]);
    expect(quarterCellRuns(cells, northEast)).toEqual([[36, 48]]);
    expect(quarterCellRuns(cells, 0)).toEqual([]);
  });

  it("joins the quarters that follow one another on the curve", () => {
    expect(quarterCellRuns(cells, southWest | southEast)).toEqual([[0, 24]]);
    expect(quarterCellRuns(cells, southEast | northWest)).toEqual([[12, 36]]);
    expect(quarterCellRuns(cells, southWest | northWest)).toEqual([[0, 12], [24, 36]]);
    expect(quarterCellRuns(cells, southWest | northEast)).toEqual([[0, 12], [36, 48]]);
  });

  it("leaves out a quarter with no model", () => {
    const sparse = cellsOf([3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 6]);
    expect(quarterCellRuns(sparse, southEast | northWest)).toEqual([]);
    expect(quarterCellRuns(sparse, southWest | northEast)).toEqual([[0, 9]]);
  });
});

describe("runIntersection", () => {
  it("keeps what both hold", () => {
    const runs: ModelTileRun[] = [[0, 6], [15, 27]];
    expect(runIntersection(runs, [[3, 18]])).toEqual([[3, 6], [15, 18]]);
    expect(runIntersection(runs, [[6, 15]])).toEqual([]);
    expect(runIntersection(runs, [[0, 3], [3, 30]])).toEqual([[0, 3], [3, 6], [15, 27]]);
    expect(runIntersection([], runs)).toEqual([]);
  });

  it("takes every index of the tile for a side that names none", () => {
    const runs: ModelTileRun[] = [[0, 6]];
    expect(runsWithin(undefined, undefined)).toBeUndefined();
    expect(runsWithin(runs, undefined)).toBe(runs);
    expect(runsWithin(undefined, runs)).toBe(runs);
    expect(runsWithin(runs, [[3, 9]])).toEqual([[3, 6]]);
  });
});

describe("rangeRuns", () => {
  it("joins the ranges that follow one another and splits around the ones left out", () => {
    expect(rangeRuns([{ firstIndex: 0, indexCount: 30 }, { firstIndex: 30, indexCount: 60 }, { firstIndex: 90, indexCount: 9 }])).toEqual([[0, 99]]);
    expect(rangeRuns([{ firstIndex: 0, indexCount: 3 }, { firstIndex: 6, indexCount: 3 }])).toEqual([[0, 3], [6, 9]]);
    expect(rangeRuns([{ firstIndex: 0, indexCount: 0 }])).toEqual([]);
  });
});

describe("tileCells", () => {
  const meta = (cells: readonly ModelTileCell[], indexCount = 27, cellsPerSide = 2): Pick<ModelTileMeta, "indexCount" | "cellsPerSide" | "cells"> => ({ indexCount, cellsPerSide, cells });

  it("takes a grid whose cells follow one another to the last index", () => {
    const cells = cellsOf([6, 9, 0, 12]);
    expect(tileCells(meta(cells))).toBe(cells);
  });

  it("takes none that would draw other triangles than the tile's", () => {
    expect(tileCells(meta(cellsOf([6, 9, 12]))), "not a grid").toEqual([]);
    expect(tileCells(meta(cellsOf([6, 9, 0, 9]))), "short of the last index").toEqual([]);
    expect(tileCells(meta(cellsOf([6, 9, 0, 12]), 30)), "short of the buffer").toEqual([]);
    expect(tileCells(meta(cellsOf([5, 10, 0, 12]))), "cut inside a triangle").toEqual([]);
    const apart = cellsOf([6, 9, 0, 12]).map((cell, i) => (i === 1 ? { ...cell, firstIndex: 9 } : cell));
    expect(tileCells(meta(apart)), "a gap").toEqual([]);
    expect(tileCells({ indexCount: 27 } as unknown as ModelTileMeta), "a tile that names no cells").toEqual([]);
  });
});

describe("tileModels", () => {
  const model = (firstIndex: number, indexCount: number) => ({ id: `way/${firstIndex}`, firstIndex, indexCount, boundsMinimum: [0, 0, 0] as const, boundsMaximum: [1, 1, 1] as const, latitude: 0, longitude: 0, altitudeMeters: 0 });

  it("takes the models in the index buffer's order", () => {
    expect(tileModels({ indexCount: 9, models: [model(6, 3), model(0, 6)] }).map((m) => [m.id, m.firstIndex])).toEqual([["way/0", 0], ["way/6", 6]]);
  });

  it("takes none when a model is not whole triangles inside the buffer", () => {
    expect(tileModels({ indexCount: 9, models: [model(0, 4), model(4, 5)] })).toEqual([]);
    expect(tileModels({ indexCount: 9, models: [model(0, 12)] })).toEqual([]);
  });

  it("casts a piece by its shadow range, and one with a missing or invalid range not at all", () => {
    const pieces = [
      { ...model(0, 6), firstShadowIndex: 0, shadowIndexCount: 3 },
      { ...model(6, 3), id: "way/0" },
      { ...model(9, 6), firstShadowIndex: 3, shadowIndexCount: 6 },
    ];
    const models = tileModels({ indexCount: 15, models: pieces }, 3);
    expect(modelShadowRuns(models, storedToClip(), storedToClip())).toEqual([[0, 3]]);
  });
});

/**
 * A light looking straight down at the tile's box: clip x and y run -1 to 1
 * across the box.
 */
function storedToClip(): Float64Array {
  return Float64Array.from([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0.5, 0, -1, -1, 0.25, 1]);
}

/** A model that casts by a shadow mesh of its own, a range of the tile's shadow indices. */
const caster = (min: [number, number, number], max: [number, number, number], firstIndex: number, indexCount: number): ModelTileCaster => ({ boundsMinimum: min, boundsMaximum: max, shadow: { firstIndex, indexCount } });

describe("modelShadowRuns", () => {
  it("clips to the light in x and y alone, including the height of a leaning projection", () => {
    const light = storedToClip();
    const models = [
      caster([0.1, 0.1, -12], [0.3, 0.3, -10], 0, 6),
      caster([1.1, 0.1, 0], [1.3, 0.2, 1], 6, 9),
      caster([0.1, -0.2, 0], [0.3, -0.1, 1], 15, 3),
      caster([0.2, 0.3, 30], [0.4, 0.4, 40], 18, 6),
    ];
    expect(modelShadowRuns(models, light, light)).toEqual([[0, 6], [18, 24]]);
    light[8] = -0.25;
    expect(modelShadowRuns(models, light, light)).toEqual([[6, 15]]);
  });

  it("skips only boxes wholly inside the far window's hole in world space", () => {
    const matrix = storedToClip();
    const models = [
      caster([0.45, 0.45, 0], [0.55, 0.55, 1], 0, 3),
      caster([0.5, 0.5, 0], [0.58, 0.58, 1], 3, 6),
      caster([0.45, 0.45, 0], [0.55, 0.55, 2], 12, 3),
    ];
    expect(modelShadowRuns(models, matrix, matrix, { x: 0, y: 0, radius: 0.2, maxCasterHeight: 1 })).toEqual([[3, 9], [12, 15]]);
    expect(modelShadowRuns([{ boundsMinimum: [0.4, 0.4, 0], boundsMaximum: [0.6, 0.6, 1] }], matrix, matrix), "a model with no shadow mesh casts nothing here").toEqual([]);
  });
});
