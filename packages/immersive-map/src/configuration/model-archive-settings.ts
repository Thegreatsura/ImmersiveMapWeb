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
 * Where the 3D models of the map's buildings come from: tiles of models,
 * read by address or from one archive, tile by tile as the camera moves.
 * With neither address named the map draws no models.
 *
 * A tile holds models and not map data: it carries every model whose origin
 * lies in it, merged into one mesh ready for the GPU, so a tile of models is
 * one draw. The tiles are requested on their own, apart from the map's
 * tiles: the models of the tiles in view are loaded, each stands in for the
 * building that names it (`BuildingTilesSettings`) once it is loaded, and
 * the models of the tiles left behind are released when the memory budget is
 * passed.
 *
 * There are model tiles at zooms 13 to 16, lighter in the coarser ones. The
 * models follow the map's rings, as the buildings do: ground the map shows
 * in tiles of a zoom shows the models of the model tiles of that zoom, or of
 * a coarser one far from the camera (`distanceZoomDrop`), so they get lighter toward the horizon and end where the rings pass zoom 13.
 * A camera closer than zoom 16 sees the zoom 16 tiles. No zoom shows
 * another's tiles: where a zoom has no tile there are no models at that
 * zoom. While a tile is on its way, the models that stood on its ground
 * stay.
 */
export interface ModelArchiveSettings {
  /**
   * The tiles by address: a URL over HTTP(S) with `{z}`, `{x}` and `{y}` in
   * it, in the XYZ scheme, asked for at zooms 13 to 16. Null, for none. Read
   * unless `archiveURL` names an archive. HTTP 204 is a tile with no models.
   * A tile may change under its address, and its ETag changes with it. A
   * query string is sent as written, so a key can live there. The hosted
   * tiles in the day's file (`ImmersiveMapTilesService.modelTileURLTemplate`).
   */
  readonly tileURLTemplate: string | null;
  /**
   * The tiles as one PMTiles v3 archive, over HTTP(S) range requests, in
   * place of tiles by address. A query string is sent as written, so a key
   * can live there. Null, for none, as in the day's file.
   */
  readonly archiveURL: string | null;
  /**
   * HTTP header fields added to every request, for a tile by address or for
   * the archive, for credentials that travel as headers. Other headers apply
   * live: the tiles are asked for again by them, the ones drawn staying until
   * their new contents are in (`ImmersiveMap.refreshModelTiles`).
   */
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
  /**
   * How many zooms coarser the models' tiles are for each doubling of their
   * distance from the camera's eye, counted from the camera's zoom at the
   * point it looks at. 1, as in the day's file, keeps the detail the same
   * size on the screen. More drops it sooner, where far models shimmer or
   * cost too much, less keeps it farther, and 0 leaves the zooms of the map's
   * rings. No tile is finer than the rings', and the coarsest is zoom 13.
   * Kept within 0...8. Applies live.
   */
  readonly distanceZoomDrop: number;
}

/** Whether the settings name a source of models, by address or an archive. */
export function hasModelTiles(settings: ModelArchiveSettings): boolean {
  return settings.archiveURL !== null || settings.tileURLTemplate !== null;
}

/** The zooms a doubling of the distance takes, within the settings' range. */
export function clampedDistanceZoomDrop(value: number): number {
  return Math.min(Math.max(value, 0), 8);
}

/** `base` with the fields given set in place, the depth bias kept within its range. */
export function withModelArchiveOptions(
  base: ModelArchiveSettings,
  options: Options<ModelArchiveSettings, "depthBias">,
): ModelArchiveSettings {
  return deepFreeze(mergeOptions(base, options.distanceZoomDrop === undefined ? options : { ...options, distanceZoomDrop: clampedDistanceZoomDrop(options.distanceZoomDrop) }, { depthBias: clampedModelDepthBias }));
}

/** The bias at a camera zoom, within its range. */
export function modelDepthBias(archive: ModelArchiveSettings, zoom: number): number {
  return clampedDepthBiasValue(zoomCurveValue(archive.depthBias, zoom));
}

