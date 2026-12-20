// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * Which model tiles a frame wants and where one stands, the static part of
 * the Swift `ModelTileRenderSubsystem` (`wantedTiles`, `placement`).
 *
 * What is in view is the map's own answer: the rings the map draws its
 * ground by give each piece of ground its zoom, and the models there come
 * from the model tile of that zoom, or of a coarser one far from the eye
 * (`pyramidSquares`), as the buildings do. The tiles next to those are wanted too: a model reaches over its
 * tile's edge, and its shadow further still.
 */

import { ImmersiveMapProjection } from "../../geo/immersive-map-projection.ts";
import type { Vec2 } from "../../math/vec.ts";
import type { VisibleTile } from "../../tile/placement/place-tile.ts";
import { type PyramidDistance, pyramidNeighbours, pyramidSquares } from "../../tile/placement/pyramid-coverage.ts";
import type { VisibleContentState } from "../../tile/visibility/visible-content-state.ts";
import { modelTileZooms } from "./model-tile-zooms.ts";

/** The units of tile space along a tile's edge, the map's own extent (`ModelTileContents.tileExtent`). */
export const modelTileExtent = 4096;

/** What the wanted model tiles are found by, the frame's coverage. */
export type ModelTileCoverage = Pick<VisibleContentState, "visibleTiles" | "tileZoomLevel" | "center" | "flatRingBands">;

/**
 * The model tiles a frame wants: the ones over the ground in view, in the
 * coverage's own order (finest first, which is nearest first), and after
 * them the ones next to those. The neighbours end with the last ring that
 * has model tiles, as the buildings do. `last` are the tiles the last frame
 * wanted.
 */
export function wantedModelTiles({ visibleTiles, tileZoomLevel, center, flatRingBands }: ModelTileCoverage, cameraZoom: number, distance: Omit<PyramidDistance, "coarsest">, last: readonly VisibleTile[]): VisibleTile[] {
  const squares = pyramidSquares(visibleTiles, tileZoomLevel, cameraZoom, modelTileZooms, { ...distance, coarsest: modelTileZooms.coarsest }, last);
  const reach = flatRingBands.filter((band) => band.zoom >= modelTileZooms.coarsest).at(-1)?.distance;
  return [...squares, ...pyramidNeighbours(squares, tileZoomLevel, [Math.floor(center.tileX), Math.floor(center.tileY)], reach)];
}

/**
 * Where a model tile stands in the frame's flat world: the tile's south-west
 * corner, the world units a unit of tile space takes, and the column-major
 * matrix of the two. The same placement the map's own buildings of the
 * tile take (`BuildingExtrusionSubsystem`).
 */
export function modelTilePlacement(
  tile: { readonly x: number; readonly y: number; readonly z: number },
  worldWrap: number,
  flatRenderState: { readonly pan: Vec2; readonly renderMapSize: number },
): { origin: [number, number, number]; scale: number; modelMatrix: Float64Array } {
  const [ox, oy, size] = ImmersiveMapProjection.flatTileOriginAndSize(tile.x, tile.y, tile.z, worldWrap, flatRenderState.pan, flatRenderState.renderMapSize);
  const scale = size / modelTileExtent;
  const modelMatrix = new Float64Array(16);
  modelMatrix[0] = scale;
  modelMatrix[5] = scale;
  modelMatrix[10] = scale;
  modelMatrix[12] = ox;
  modelMatrix[13] = oy;
  modelMatrix[15] = 1;
  return { origin: [ox, oy, 0], scale, modelMatrix };
}
