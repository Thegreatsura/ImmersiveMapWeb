// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The tiles the buildings and the models show over the map's rings, as the
// engine asks the core for them (the Swift `PyramidCoverageTests`): each
// ground in the tile of its own zoom, and no ground in two.

import { describe, expect, test } from "vitest";
import { buildingTileZooms } from "../../buildings/building-tile-zooms.ts";
import { modelTileZooms } from "../../scene-models/model-tiles/model-tile-zooms.ts";
import { type Tile, tilesShareGround } from "../tile.ts";
import { quarterChild } from "../tile-quarters.ts";
import { type VisibleTile, visibleTileKey } from "./place-tile.ts";
import { type FlatRingBand, flatRingBand } from "../visibility/flat-ring-rules.ts";
import { type PyramidCoverageView, type PyramidDistance, pyramidFrameNeighbours, pyramidNeighbours, pyramidSquares, pyramidWantedTiles, pyramidWithoutPastCoarsest } from "./pyramid-coverage.ts";

const cell: Tile = { z: 14, x: 9908, y: 5140 };
const near: Tile = { z: 15, x: 19900, y: 10300 };
const children = (tile: Tile): Tile[] => [0, 1, 2, 3].map((quarter) => quarterChild(tile, quarter));
const visible = (tiles: readonly Tile[], worldWrap = 0): VisibleTile[] => tiles.map((tile) => ({ tile, worldWrap }));
/** The rings' own zooms, the distance taking nothing. */
const ringsAlone: PyramidDistance = { eye: [0, 0, 1], flatRenderState: { pan: [0, 0], renderMapSize: 65536 }, zoomDrop: 0, coarsest: 13 };
const squares = (targets: readonly VisibleTile[], base: number, camera: number) => pyramidSquares(targets, base, camera, buildingTileZooms, ringsAlone, []);
const keys = (tiles: readonly VisibleTile[]) => new Set(tiles.map(visibleTileKey));

function expectNoSharedGround(tiles: readonly VisibleTile[]): void {
  const shared = tiles.flatMap((a, i) => tiles.slice(i + 1).filter((b) => a.worldWrap === b.worldWrap && tilesShareGround(a.tile, b.tile)).map((b) => [a, b]));
  expect(shared).toEqual([]);
}

describe("pyramidSquares", () => {
  test("the models' pyramid begins a zoom over the buildings' and ends with it", () => {
    expect(buildingTileZooms).toEqual({ coarsest: 11, deepest: 17 });
    expect(modelTileZooms).toEqual({ coarsest: 12, deepest: 17 });
  });

  test("each target shows the tile of its own zoom, and nothing under zoom 11", () => {
    const far: Tile = { z: 11, x: 1000, y: 500 };
    const farther: Tile = { z: 10, x: 250, y: 250 };
    expect(squares(visible([near, cell, far, farther]), 15, 15.4)).toEqual(visible([near, cell, far]));
    const copies = [...visible([cell]), ...visible([cell], 1)];
    expect(squares(copies, 14, 14)).toEqual(copies);
    expect(squares([], 14, 14)).toEqual([]);
  });

  /** The map's tiles end at zoom 15 and are stretched from there on. The pyramid has zooms 16 and 17, and only the finest targets stand for them. */
  test("the finest targets show the camera's zoom", () => {
    expect(squares(visible([near, cell]), 15, 15.9)).toEqual(visible([near, cell]));
    expect(squares(visible([near, cell]), 15, 16)).toEqual(visible([...children(near), cell]));
    expect(squares(visible([near]), 15, 19), "none deeper than the pyramid").toEqual(visible(children(near).flatMap(children)));
  });

  test("targets deeper than the pyramid share its deepest tile", () => {
    const deepest: Tile = { z: 17, x: 79232, y: 40960 };
    expect(squares(visible(children(deepest)), 18, 18.5)).toEqual(visible([deepest]));
  });

  /** A far ring's tile partly under a nearer ring's: the ground left to it goes to its children. */
  test("a coarse tile gives its ground to its children where a finer one is", () => {
    const quarters = children(cell);
    expect(keys(squares(visible([quarters[0]!, cell]), 15, 15))).toEqual(keys(visible(quarters)));
    const result = squares(visible([quarters[0]!, { z: 13, x: cell.x >> 1, y: cell.y >> 1 }]), 15, 17);
    expectNoSharedGround(result);
    // The near tile in zoom 17, its siblings, and the siblings of the tile over them.
    expect(result).toHaveLength(16 + 3 + 3);
  });

  /** The rings of a tilted camera, as the map lays them, at each zoom. */
  test.each([13, 14, 15])("no ground is in two tiles, whatever the rings of base zoom %d", (baseZoom) => {
    for (let offset = 0; offset < 4; offset++) {
      const x = (19830 >> (15 - baseZoom)) + offset;
      const y = (10242 >> (15 - baseZoom)) + (offset >> 1);
      const targets: VisibleTile[] = [];
      for (const [drop, rings] of [[0, 1], [1, 3], [2, 5]] as const) {
        for (let dy = -rings; dy <= rings; dy++) {
          for (let dx = -rings; dx <= rings; dx++) targets.push({ tile: { z: baseZoom - drop, x: (x + dx) >> drop, y: (y + dy) >> drop }, worldWrap: 0 });
        }
      }
      const result = squares(targets, baseZoom, baseZoom + 1.5);
      expectNoSharedGround(result);
      const neighbours = pyramidNeighbours(result, baseZoom, [x, y], undefined);
      expect(neighbours.length).toBeGreaterThan(0);
      expectNoSharedGround([...result, ...neighbours]);
    }
  });
});

describe("the distance from the eye", () => {
  /** Zoom 15 tiles 2 units wide round the point looked at, the eye 2 units from it. */
  test("takes far ground down to coarser tiles and no ground twice", () => {
    const ground: Tile[] = [];
    for (let y = -16; y < 16; y++) for (let x = -16; x < 16; x++) ground.push({ z: 15, x: 16384 + x, y: 16384 + y });
    const tilted: PyramidDistance = { ...ringsAlone, eye: [0, -1.6, 1.2], zoomDrop: 1 };
    const result = pyramidSquares(visible(ground), 15, 16.5, buildingTileZooms, tilted, []);
    expectNoSharedGround(result);
    expect(new Set(result.map(({ tile }) => tile.z))).toEqual(new Set([13, 14, 15, 16]));
    expect(pyramidSquares(visible(ground), 15, 16.5, buildingTileZooms, { ...tilted, coarsest: 15 }, []).every(({ tile }) => tile.z >= 15)).toBe(true);
  });
});

describe("pyramidWithoutPastCoarsest", () => {
  test("leaves out only the ground too far for the coarsest tile", () => {
    const row = visible([0, 8, 64, 512].map((away) => ({ z: 15, x: 16384, y: 16384 - away })));
    const tilted: PyramidDistance = { ...ringsAlone, eye: [0, -1.6, 1.2], zoomDrop: 1 };
    const kept = pyramidWithoutPastCoarsest(row, 1, 16.5, tilted, []);
    expect(keys(kept)).toContain(visibleTileKey(row[0]!));
    expect(keys(kept)).not.toContain(visibleTileKey(row[3]!));
    expect(pyramidWithoutPastCoarsest(row, 1, 16.5, ringsAlone, []), "the distance taking nothing").toEqual(row);
    expect(pyramidWithoutPastCoarsest([], 1, 16.5, tilted, [])).toEqual([]);
  });
});

describe("pyramidNeighbours", () => {
  test("are the ring around the squares, and end at the reach", () => {
    const alone = visible([cell]);
    const ring = pyramidNeighbours(alone, 14, [cell.x, cell.y], undefined);
    expect(ring).toHaveLength(8);
    expect(keys(ring)).not.toContain(visibleTileKey(alone[0]!));
    expect(pyramidNeighbours(alone, 14, [cell.x, cell.y], 0), "nothing stands past the last ring").toEqual([]);
    expect(pyramidNeighbours(alone, 14, [cell.x - 1, cell.y], 1), "the column past the ring is left out").toHaveLength(5);
    expect(pyramidNeighbours([], 14, [cell.x, cell.y], undefined)).toEqual([]);
  });

  /** The world wraps in x and ends in y. */
  test("cross the seam into the next copy and stop at the edge", () => {
    const at = (x: number, y: number, worldWrap = 0): VisibleTile => ({ tile: { z: 14, x, y }, worldWrap });
    const ring = pyramidNeighbours([at(0, 0)], 14, [0, 0], 1);
    expect(ring).toHaveLength(5);
    expect(keys(ring)).toEqual(keys([at(16383, 0, -1), at(16383, 1, -1), at(1, 0), at(0, 1), at(1, 1)]));
  });
});

/** Swift `ModelTileWantedTilesTests`: which tiles of a pyramid whose objects reach over their tiles' edges a frame asks for. */
describe("pyramidWantedTiles", () => {
  const at = (z: number, x: number, y: number): VisibleTile => ({ tile: { x, y, z }, worldWrap: 0 });
  const view = (visibleTiles: VisibleTile[], center: readonly [number, number], bands: FlatRingBand[]): PyramidCoverageView => ({
    visibleTiles,
    tileZoomLevel: 15,
    center: { tileX: center[0] + 0.5, tileY: center[1] + 0.5 },
    flatRingBands: bands,
  });
  const distance = { eye: [0, 0, 1], flatRenderState: { pan: [0, 0], renderMapSize: 1 }, zoomDrop: 0 } as const;

  /** The near ring's tiles in zoom 16, the far ring's in zoom 14, the ones in view first, and none past the last ring with tiles. */
  test("follows the rings", () => {
    const nearRing = at(15, 19808, 10240);
    const far = at(14, 9905, 5120);
    const beyond = at(11, 1240, 640);
    const frame = view([nearRing, far, beyond], [19808, 10240], [flatRingBand(15, 1, 1), flatRingBand(14, 3, 1), flatRingBand(11, 13, 1)]);
    const tiles = pyramidWantedTiles(frame, 16.2, distance, [], modelTileZooms);

    expect(tiles.slice(0, 5)).toEqual([...visible(children(nearRing.tile)), far]);
    expect(tiles.length).toBeGreaterThan(5);
    expect(new Set(tiles.map(visibleTileKey)).size).toBe(tiles.length);
    expect(tiles.every(({ tile }) => tile.z >= 13 && tile.z <= 16)).toBe(true);
    // Past the third ring.
    expect(tiles.filter(({ tile }) => tile.z === 14 && tile.x > 9905)).toEqual([]);
    expect(pyramidFrameNeighbours(tiles.slice(0, 5), frame, modelTileZooms), "the tiles next to those in view are the rest").toEqual(tiles.slice(5));
  });

  test("wants nothing where every ring is coarser than the pyramid", () => {
    expect(pyramidWantedTiles(view([at(11, 1238, 640)], [1238, 640], [flatRingBand(11, 1, 1)]), 11.5, distance, [], modelTileZooms)).toEqual([]);
  });
});
