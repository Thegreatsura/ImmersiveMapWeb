// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * Where a frame's buildings draw: the core's own rules
 * (`map_frame::buildings::coverage`, the Swift `BuildingCoveragePlanner`) in
 * the frame's Wasm, over the engine's tiles.
 *
 * The buildings of a map tile draw where its ground does, a stand-in's with
 * it, each tile in its own square. A tile partly under finer ones draws the
 * cells they leave it (building-tile-cells.ts), so no ground has the
 * buildings of two. A closer tile takes its ground from the map tile under
 * it once it is on the GPU.
 */

import { buildingsBeside, buildingsOnGround, buildingsWithCloser, coarsestRaisedBuildingZoom } from "../wasm/frame_wasm/frame_wasm.js";
import type { PlaceTile, VisibleTile } from "../tile/placement/place-tile.ts";
import { ImmersiveMapProjection } from "../geo/immersive-map-projection.ts";
import { flatPieces, type PyramidPiece, squareAt } from "../tile/placement/pyramid-coverage.ts";
import { type Tile, tileKey, tilesShareGround } from "../tile/tile.ts";
import type { CellMask } from "./building-tile-cells.ts";
import type { BuildingTile } from "./building-tile.ts";

/** One draw: a tile's buildings in its own square, and the cells of it that draw. */
export interface BuildingPlacement<Contents = BuildingTile> {
  readonly placeIn: VisibleTile;
  readonly cells: CellMask;
  readonly tile: Contents;
}

/** A tile of the map as the buildings read it. */
export interface BuildingGroundTile<Contents = BuildingTile> {
  readonly tile: Tile;
  /** What stands in the tile, `undefined` for a tile with no buildings and no models. */
  readonly buildings: Contents | undefined;
}

/** Ints of a placement as the core has it: the square and the two words of its mask. */
const placementStride = 6;

/** The coarsest tile zoom whose buildings rise, for a camera that raises them from `minimumZoom` on. The far ground of a tilted view is in coarser tiles, and its buildings lie flat. */
export function coarsestRaisedZoom(minimumZoom: number): number {
  return coarsestRaisedBuildingZoom(minimumZoom);
}

function readPlacements<Contents>(values: Int32Array, contents: (tile: Tile) => Contents | undefined): BuildingPlacement<Contents>[] {
  const placements: BuildingPlacement<Contents>[] = [];
  for (let at = 0; at < values.length; at += placementStride) {
    const placeIn = squareAt(values, at);
    const tile = contents(placeIn.tile);
    if (tile !== undefined) placements.push({ placeIn, cells: { low: values[at + 4]! >>> 0, high: values[at + 5]! >>> 0 }, tile });
  }
  return placements;
}

const flatTiles = (tiles: Iterable<Tile>): Int32Array => Int32Array.from([...tiles].flatMap(({ z, x, y }) => [z, x, y]));

function carried<Contents>(tiles: Iterable<BuildingGroundTile<Contents>>): { readonly byTile: ReadonlyMap<string, Contents>; readonly carrying: Int32Array } {
  const byTile = new Map<string, Contents>();
  const carrying: Tile[] = [];
  for (const { tile, buildings } of tiles) {
    const key = tileKey(tile);
    if (buildings === undefined || byTile.has(key)) continue;
    byTile.set(key, buildings);
    carrying.push(tile);
  }
  return { byTile, carrying: flatTiles(carrying) };
}

/** The buildings of the frame's ground, no two on the same ground. The horizon backdrop is no ground of theirs. */
export function placementsOnGround<Contents>(ground: readonly PlaceTile<BuildingGroundTile<Contents>>[]): BuildingPlacement<Contents>[] {
  const drawn = ground.filter((p) => p.isHorizonBackdrop !== true);
  const { byTile, carrying } = carried(drawn.map((p) => p.resident));
  if (byTile.size === 0) return [];
  const values = Int32Array.from(drawn.flatMap(({ resident: { tile: source }, placeIn: { tile, worldWrap } }) => [source.z, source.x, source.y, tile.z, tile.x, tile.y, worldWrap]));
  return readPlacements(buildingsOnGround(values, carrying), (tile) => byTile.get(tileKey(tile)));
}

/** What stands in the tiles beside the view, by the pieces of ground they have: placed for their models alone. */
export function placementsBeside<Contents>(pieces: readonly PyramidPiece[], resident: (tile: Tile) => BuildingGroundTile<Contents> | undefined): BuildingPlacement<Contents>[] {
  const { byTile, carrying } = carried(
    pieces.flatMap((piece) => {
      const tile = resident(piece.tile.tile);
      return tile === undefined ? [] : [tile];
    }),
  );
  if (byTile.size === 0) return [];
  return readPlacements(buildingsBeside(flatPieces(pieces), carrying), (tile) => byTile.get(tileKey(tile)));
}

/** `placements` with the ground of each of the `closer` tiles given to it. */
export function placementsWithCloser<Contents extends { readonly tile: Tile }>(placements: readonly BuildingPlacement<Contents>[], closer: readonly Contents[]): BuildingPlacement<Contents>[] {
  if (closer.length === 0 || placements.length === 0) return [...placements];
  const byTile = new Map([...placements.map((p) => p.tile), ...closer].map((contents) => [tileKey(contents.tile), contents]));
  const values = Int32Array.from(placements.flatMap(({ placeIn: { tile, worldWrap }, cells }) => [tile.z, tile.x, tile.y, worldWrap, cells.low | 0, cells.high | 0]));
  return readPlacements(buildingsWithCloser(values, flatTiles(closer.map((c) => c.tile))), (tile) => byTile.get(tileKey(tile)));
}

/** World units a metre of a tile's packed heights spans, whatever the latitude: 8 units a metre at the scale of a z16 tile. */
function packedUnitsPerMetre(renderMapSize: number): number {
  return (8 * renderMapSize) / (4096 * 2 ** 16);
}

/**
 * World units a metre of a building of `tile` is drawn at: a metre of the
 * ground at the tile's centre, so a building keeps its proportions at every
 * latitude, as the trees and the models do.
 */
export function buildingUnitsPerMetre(tile: Tile, renderMapSize: number): number {
  const latitude = ImmersiveMapProjection.latitudeFromNormalizedWorldY((tile.y + 0.5) / 2 ** tile.z);
  return ImmersiveMapProjection.worldUnitsPerMeter(latitude, renderMapSize);
}

/** What the packed heights of `tile` are scaled by to stand at `buildingUnitsPerMetre`. */
export function buildingHeightCorrection(tile: Tile): number {
  return buildingUnitsPerMetre(tile, 1) / packedUnitsPerMetre(1);
}

/** How far the buildings of a square have risen, 0 for the ones lying flat. */
export interface BuildingRise {
  readonly tile: Tile;
  readonly rise: number;
}

/**
 * How far the buildings over `tile` have risen, 0 to 1, by the frame's own:
 * what a name on a roof stands at (the core's `rise_over`). The most of the
 * tiles sharing its ground, 0 where none stands.
 */
export function riseOver(rises: readonly BuildingRise[], tile: Tile): number {
  let most = 0;
  for (const { tile: over, rise } of rises) if (rise > most && tilesShareGround(over, tile)) most = rise;
  return most;
}
