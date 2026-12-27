// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import type { VisibleTile } from "../tile/placement/place-tile.ts";
import { allRoadCells, coveredRoadSquares, hiddenRoadCells } from "./road-tile-hiding.ts";

const road = (z: number, x: number, y: number, worldWrap = 0): VisibleTile => ({ tile: { z, x, y }, worldWrap });

describe("coveredRoadSquares", () => {
  it("is the tile itself where every cell is covered, and nothing under a tile of the bridges alone", () => {
    expect(coveredRoadSquares({ z: 14, x: 100, y: 200 }, 0xffff)).toEqual([{ z: 14, x: 100, y: 200 }]);
    expect(coveredRoadSquares({ z: 15, x: 200, y: 400 }, 0b1111)).toEqual([{ z: 15, x: 200, y: 400 }]);
    expect(coveredRoadSquares({ z: 16, x: 400, y: 800 }, 1)).toEqual([{ z: 16, x: 400, y: 800 }]);
    expect(coveredRoadSquares({ z: 13, x: 50, y: 100 }, 0xffff)).toEqual([]);
    expect(coveredRoadSquares({ z: 14, x: 100, y: 200 }, 0)).toEqual([]);
  });

  it("is the covered cells of a tile in pieces, squares of the deepest zoom", () => {
    // The cell 1 from the west in the row 0, and the cell 2 in the row 3.
    expect(coveredRoadSquares({ z: 14, x: 100, y: 200 }, 0b0010 | (0b0100 << 12))).toEqual([
      { z: 16, x: 401, y: 800 },
      { z: 16, x: 402, y: 803 },
    ]);
    expect(coveredRoadSquares({ z: 15, x: 200, y: 400 }, 0b0100)).toEqual([{ z: 16, x: 400, y: 801 }]);
    // The flat roads go in those cells alone: a cell of a zoom 16 square in a zoom 14 map tile.
    const squares = coveredRoadSquares({ z: 14, x: 100, y: 200 }, 0b0010).map((tile) => ({ tile, worldWrap: 0 }));
    expect(hiddenRoadCells({ z: 14, x: 100, y: 200 }, 0, squares)).toBe(0b0010);
    expect(hiddenRoadCells({ z: 15, x: 200, y: 400 }, 0, squares)).toBe(0b1100 | (0b1100 << 4));
  });
});

describe("hiddenRoadCells", () => {
  const source = { z: 14, x: 100, y: 200 };

  it("hides nothing with no road tile drawn, or with none over the tile", () => {
    expect(hiddenRoadCells(source, 0, [])).toBe(0);
    expect(hiddenRoadCells(source, 0, [road(14, 101, 200), road(15, 202, 400), road(16, 404, 800)])).toBe(0);
  });

  it("hides every road of a tile inside a drawn road tile, of its own zoom or a coarser one", () => {
    expect(hiddenRoadCells(source, 0, [road(14, 100, 200)])).toBe(allRoadCells);
    expect(hiddenRoadCells({ z: 15, x: 201, y: 401 }, 0, [road(14, 100, 200)])).toBe(allRoadCells);
  });

  it("hides nothing under a road tile coarser than the ones with every road: it holds the bridges alone", () => {
    expect(hiddenRoadCells(source, 0, [road(13, 50, 100)])).toBe(0);
    expect(hiddenRoadCells({ z: 13, x: 50, y: 100 }, 0, [road(13, 50, 100)])).toBe(0);
    expect(hiddenRoadCells({ z: 12, x: 25, y: 50 }, 0, [road(13, 50, 100)])).toBe(0);
  });

  it("hides the two by two cells of a road tile one zoom finer", () => {
    // The south-east quarter: the cells 2 and 3 of the rows 2 and 3.
    expect(hiddenRoadCells(source, 0, [road(15, 201, 401)])).toBe((0b1100 << 8) | (0b1100 << 12));
    // The north-west quarter.
    expect(hiddenRoadCells(source, 0, [road(15, 200, 400)])).toBe(0b0011 | (0b0011 << 4));
  });

  it("hides the one cell of a road tile two zooms finer, and all of them once every cell is covered", () => {
    expect(hiddenRoadCells(source, 0, [road(16, 400, 800)])).toBe(1);
    expect(hiddenRoadCells(source, 0, [road(16, 403, 801)])).toBe(1 << (1 * 4 + 3));
    const every: VisibleTile[] = [];
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) every.push(road(16, 400 + x, 800 + y));
    expect(hiddenRoadCells(source, 0, every)).toBe(allRoadCells);
  });

  it("leaves the roads under a road tile three zooms finer, and under one of another copy of the world", () => {
    expect(hiddenRoadCells(source, 0, [road(17, 800, 1600)])).toBe(0);
    expect(hiddenRoadCells(source, 0, [road(14, 100, 200, 1)])).toBe(0);
  });
});
