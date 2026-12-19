// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { deepFreeze, mergeOptions } from "./deep.ts";
import type { Options } from "./deep.ts";
import { mapZoomCurve, zoomCurve, zoomCurveValue } from "./zoom-curve.ts";
import type { ImmersiveMapZoomCurve, ZoomCurveInput } from "./zoom-curve.ts";

/** The largest depth bias a stop may take. */
export const maximumModelDepthBias = 0.25;

function clampedDepthBiasValue(value: number): number {
  return Number.isFinite(value) ? Math.min(Math.max(value, 0), maximumModelDepthBias) : 0;
}

/** The curve with every stop within `0...maximumModelDepthBias`, a stop that is not a number at 0. */
export function clampedModelDepthBias(curve: ZoomCurveInput): ImmersiveMapZoomCurve {
  return mapZoomCurve(zoomCurve(curve), clampedDepthBiasValue);
}

/**
 * Where the 3D models of the map's buildings come from: one archive of
 * model tiles, read tile by tile as the camera moves.
 *
 * The archive is a PMTiles v3 file whose tiles hold models and not map data:
 * each tile carries every model whose origin lies in it, merged into one
 * mesh ready for the GPU, so a tile of models is one draw. It is requested
 * on its own, apart from the map's tiles: the models of the tiles in view
 * are loaded, each stands in for the building that names it
 * (`BuildingTilesSettings`) once it is loaded, and the models of the tiles left behind are released when the memory
 * budget is passed.
 *
 * The archive holds its models in the tiles of zooms 13 to 16, lighter in the
 * coarser ones. The models follow the map's rings, as the buildings do:
 * ground the map shows in tiles of a zoom shows the models of the archive's
 * tiles of that zoom, so they get lighter toward the horizon and end where
 * the rings pass zoom 13. A camera closer than zoom 16 sees the zoom 16
 * tiles. No zoom shows another's tiles: an archive without a zoom has no
 * models there. While a tile is on its way, the models that stood on its
 * ground stay.
 */
export interface ModelArchiveSettings {
  /**
   * The archive, over HTTP(S) range requests. A query string is sent as
   * written, so a key can live there. The hosted archive in the day's file
   * (`ImmersiveMapTilesService.modelArchiveURL`), as in every engine. Null
   * draws no models.
   */
  readonly archiveURL: string | null;
  /** HTTP header fields added to every archive request, for credentials that travel as headers. */
  readonly requestHeaders: Readonly<Record<string, string>>;
  /**
   * The GPU memory the loaded model tiles may hold. The tiles in view stay
   * whatever they cost. The ones left behind stay too, for a quick return,
   * until the total passes this budget, and then the longest unused go
   * first.
   */
  readonly memoryBudgetInBytes: number;
  /** The byte quota of the model tiles kept on disk, where a tile seen before comes back from without the network. */
  readonly diskCacheSizeInBytes: number;
  /**
   * How much nearer in depth than it stands a model is drawn, as a share of
   * its distance from the camera, by the camera zoom: 0.05 draws a model two
   * kilometres away as if it were a hundred metres closer. Its place on the
   * screen does not change, only what it covers and is covered by.
   *
   * The building a model stands in for is not drawn while the model is
   * (`BuildingTilesSettings`), so the day's file has zero: a model is drawn
   * where it stands. A share above zero puts a model over a building that
   * names no model and reaches a little into it. A building standing well in
   * front of the model still covers it. The cost of a larger share is a model
   * showing over a neighbour that stands right before it, a tree in front of
   * a wall among them. Every stop is kept within
   * 0...`maximumModelDepthBias`. Applies live.
   */
  readonly depthBias: ImmersiveMapZoomCurve;
  /**
   * The camera zoom the models draw from. Below it they are not drawn and
   * stand in for no building, and reaching it they rise out of the ground
   * (`ExtrusionSettings.riseSeconds`). There are no model tiles under zoom
   * 13. 13 in the day's file, the buildings' zoom. Applies live.
   */
  readonly minimumZoom: number;
}

/** `base` with the fields given set in place, the depth bias kept within its range. */
export function withModelArchiveOptions(
  base: ModelArchiveSettings,
  options: Options<ModelArchiveSettings, "depthBias">,
): ModelArchiveSettings {
  return deepFreeze(mergeOptions(base, options, { depthBias: clampedModelDepthBias }));
}

/** The bias at a camera zoom, within its range. */
export function modelDepthBias(archive: ModelArchiveSettings, zoom: number): number {
  return clampedDepthBiasValue(zoomCurveValue(archive.depthBias, zoom));
}

