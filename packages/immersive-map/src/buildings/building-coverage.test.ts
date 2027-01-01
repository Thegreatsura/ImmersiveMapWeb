// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The building coverage as the engine asks the core for it (the Swift
// `BuildingCoveragePlannerTests` are the core's): the tiles go over the
// border and come back whole, and no ground has the buildings of two.

import { describe, expect, test } from "vitest";
import { makePlaceTile, type PlaceTile, type VisibleTile } from "../tile/placement/place-tile.ts";
import { quarterChild } from "../tile/tile-quarters.ts";
import { type Tile, tileKey } from "../tile/tile.ts";
import { ImmersiveMapProjection } from "../geo/immersive-map-projection.ts";
import { type BuildingGroundTile, buildingHeightCorrection, buildingUnitsPerMetre, coarsestRaisedZoom, placementsBeside, placementsOnGround, placementsWithCloser, riseOver } from "./building-coverage.ts";
import { allCells, cellsOfQuarters } from "./building-tile-cells.ts";

/** A tile's buildings, told apart by their tile. */
interface Contents {
  readonly tile: Tile;
}

const v = (tile: Tile, worldWrap = 0): VisibleTile => ({ tile, worldWrap });
const parent: Tile = { z: 14, x: 10706, y: 7004 };
const children = [0, 1, 2, 3].map((quarter) => quarterChild(parent, quarter));
const withBuildings = (tile: Tile): BuildingGroundTile<Contents> => ({ tile, buildings: { tile } });
const bare = (tile: Tile): BuildingGroundTile<Contents> => ({ tile, buildings: undefined });
const inPlace = (resident: BuildingGroundTile<Contents>): PlaceTile<BuildingGroundTile<Contents>> => makePlaceTile(resident, v(resident.tile));

test("buildings rise from the zoom of a camera that raises them there", () => {
  expect([11, 13, 15.9].map(coarsestRaisedZoom)).toEqual([11, 13, 15]);
});

describe("a building's metre", () => {
  const tileAt = (latitudeDegrees: number, z: number): Tile => {
    const [, y] = ImmersiveMapProjection.worldMercator((latitudeDegrees * Math.PI) / 180, 0);
    return { z, x: 0, y: Math.floor(y * 2 ** z) };
  };

  test("is a metre of the ground under it, at every latitude and tile zoom", () => {
    for (const latitude of [-54.8, 0, 13.75, 48.86, 55.75, 69.6]) {
      for (const z of [14, 15, 16]) {
        const ground = ImmersiveMapProjection.worldUnitsPerMeter((latitude * Math.PI) / 180, 1000);
        // Within the height of a tile, whose centre speaks for all of it.
        expect(buildingUnitsPerMetre(tileAt(latitude, z), 1000) / ground).toBeCloseTo(1, 2);
      }
    }
  });

  test("the packed heights, 8 units a metre of a z16 tile, are stretched to it", () => {
    for (const latitude of [13.75, 55.75]) {
      const tile = tileAt(latitude, 15);
      // 90 m in a z15 tile: 8 units a metre, half as many as at z16.
      const packed = 90 * 8 * 2 ** (15 - 16);
      const drawn = packed * (1000 / 2 ** 15 / 4096) * buildingHeightCorrection(tile);
      expect(drawn / buildingUnitsPerMetre(tile, 1000)).toBeCloseTo(90);
    }
  });
});

describe("placementsOnGround", () => {
  test("each tile of the ground draws its own buildings, and one without any draws none", () => {
    const placed = placementsOnGround([...children.slice(0, 3).map(withBuildings), bare(children[3]!)].map(inPlace));
    expect(placed.map((p) => p.placeIn)).toEqual(children.slice(0, 3).map((tile) => v(tile)));
    for (const { cells, tile, placeIn } of placed) {
      expect(cells).toEqual(allCells);
      expect(tile.tile).toEqual(placeIn.tile);
    }
  });

  test("a coarse tile partly under a finer one draws the cells it leaves", () => {
    const placed = placementsOnGround([withBuildings(children[0]!), withBuildings(parent)].map(inPlace));
    const coarse = placed.find((p) => p.placeIn.tile.z === 14)!;
    expect(coarse.cells).toEqual(cellsOfQuarters(0b1110));
    expect(placed.find((p) => p.placeIn.tile.z === 15)!.cells).toEqual(allCells);
  });

  test("the horizon backdrop is no ground of theirs", () => {
    expect(placementsOnGround([makePlaceTile(withBuildings(parent), v(parent), { isHorizonBackdrop: true })])).toEqual([]);
  });
});

test("the tiles beside the view are placed where their ground is, the ones not in by nobody", () => {
  const pieces = [parent, { ...parent, x: parent.x + 1 }].map((tile) => ({ square: v(tile), tile: v(tile) }));
  const placed = placementsBeside(pieces, (tile) => (tileKey(tile) === tileKey(parent) ? withBuildings(tile) : undefined));
  expect(placed).toEqual([{ placeIn: v(parent), cells: allCells, tile: { tile: parent } }]);
});

test("a closer tile takes its ground from the map's, and the rest stays", () => {
  const tile = children[0]!;
  const closer = { tile: quarterChild(tile, 0) };
  const ground = placementsOnGround([inPlace(withBuildings(tile))]);
  const placed = placementsWithCloser(ground, [closer]);
  expect(placed.find((p) => p.placeIn.tile.z === 16)).toEqual({ placeIn: v(closer.tile), cells: allCells, tile: closer });
  expect(placed.find((p) => p.placeIn.tile.z === 15)!.cells).toEqual(cellsOfQuarters(0b1110));
  expect(placementsWithCloser(ground, [])).toEqual(ground);
});

test("a name stands at the most its ground's buildings have risen", () => {
  const rises = [{ tile: children[0]!, rise: 0.4 }, { tile: children[1]!, rise: 1 }];
  expect(riseOver(rises, children[0]!)).toBe(0.4);
  expect(riseOver(rises, parent)).toBe(1);
  expect(riseOver(rises, children[2]!), "on the ground where none stands").toBe(0);
});
