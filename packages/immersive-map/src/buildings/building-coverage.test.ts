// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The building coverage as the engine asks the core for it (the Swift
// `BuildingCoveragePlannerTests` are the core's): the tiles go over the
// border and come back whole, and a change of zoom leaves no frame without
// buildings.

import { describe, expect, test } from "vitest";
import type { VisibleTile } from "../tile/placement/place-tile.ts";
import { quartersAll } from "../tile/tile-quarters.ts";
import { type Tile, tileKey } from "../tile/tile.ts";
import { type BuildingTileState, coarsestRaisedZoom, placeBuildingTiles } from "./building-coverage.ts";

const v = (z: number, x: number, y: number, worldWrap = 0): VisibleTile => ({ tile: { z, x, y }, worldWrap });
const parent = v(14, 10706, 7004);
const children = [v(15, 21412, 14008), v(15, 21413, 14008), v(15, 21412, 14009), v(15, 21413, 14009)];
const stateOf =
  (ready: VisibleTile[], empty: VisibleTile[] = []) =>
  (tile: Tile): BuildingTileState => {
    const among = (list: VisibleTile[]) => list.some((s) => tileKey(s.tile) === tileKey(tile));
    return among(ready) ? "ready" : among(empty) ? "empty" : "absent";
  };
const none = (): Tile[] => [];

test("buildings rise from the zoom of a camera that raises them there, and never from past the deepest zoom", () => {
  expect([11, 13, 15.9, 16.5, 18].map(coarsestRaisedZoom)).toEqual([11, 13, 15, 16, 17]);
});

describe("placeBuildingTiles", () => {
  test("the tiles that are in draw, the empty ones do not, and nothing held is asked for", () => {
    const placed = placeBuildingTiles(children, stateOf(children.slice(0, 3), [children[3]!]), [], () => {
      throw new Error("asked for what is held");
    });
    expect(placed).toEqual(children.slice(0, 3).map((placeIn) => ({ placeIn, quarters: quartersAll })));
  });

  test("zooming in, the coarser tile keeps the ground of the tiles on their way, and no building draws twice", () => {
    const placed = placeBuildingTiles(children, stateOf([children[0]!]), [parent], () => [parent.tile, children[0]!.tile]);
    expect(placed.length).toBeGreaterThan(0);
    const coarse = placed.find((p) => p.placeIn.tile.z === 14)!;
    expect(coarse.placeIn).toEqual(parent);
    const finer = placed.filter((p) => p.placeIn.tile.z === 15);
    expect(finer.length === 0 ? coarse.quarters : coarse.quarters & 1, "one tile a piece of ground").toBe(finer.length === 0 ? quartersAll : 0);
    expect(placeBuildingTiles(children, stateOf(children), [parent], none).map((p) => p.placeIn)).toEqual(children);
  });

  test("tiles of two zooms draw together, each whole on its own ground", () => {
    const mixed = [v(16, 42824, 28016), v(16, 42825, 28016), v(16, 42824, 28017), v(16, 42825, 28017), ...children.slice(1)];
    expect(placeBuildingTiles(mixed, stateOf(mixed), [], none)).toEqual(mixed.map((placeIn) => ({ placeIn, quarters: quartersAll })));
  });

  test("nothing stands in for a tile the source does not have", () => {
    expect(placeBuildingTiles([children[0]!], stateOf([], [children[0]!]), [parent], () => [parent.tile])).toEqual([]);
  });

  test("zooming out, the finer tiles stand until the coarser one is in", () => {
    const held = children.map((c) => c.tile);
    const waiting = placeBuildingTiles([parent], stateOf([]), children, () => held);
    expect(new Set(waiting.map((p) => tileKey(p.placeIn.tile)))).toEqual(new Set(held.map(tileKey)));
    expect(placeBuildingTiles([parent], stateOf([parent]), children, () => held)).toEqual([{ placeIn: parent, quarters: quartersAll }]);
  });
});
