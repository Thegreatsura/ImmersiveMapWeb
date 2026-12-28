// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * Where the models of a tile stand, the static part of the Swift
 * `ModelTileRenderSubsystem` (`placement`). Which tiles a frame draws the
 * models of is the buildings' answer (`BuildingExtrusionSubsystem.placements`):
 * the models come in the building tiles.
 */

import { ImmersiveMapProjection } from "../../geo/immersive-map-projection.ts";
import type { Vec2 } from "../../math/vec.ts";

/** The units of tile space along a tile's edge, the map's own extent. */
export const modelTileExtent = 4096;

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
