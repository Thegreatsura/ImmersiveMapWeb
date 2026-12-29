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
 * Whether the map draws the 3D models of its buildings, and how. The models
 * come in the building tiles (`BuildingTilesSettings`): a tile carries every
 * model whose origin lies in it, merged into one mesh ready for the GPU, so
 * a tile's models are one draw, and they are asked for, kept and let go of
 * with their tile's buildings.
 *
 * Of the two addresses here the map takes only whether one is named
 * (`hasModelTiles`): with either the models draw, each standing in for the
 * building that names it, and with neither every building stands as a plain
 * box. No store reads the addresses, the headers, the memory budget or the
 * disk quota. They stay for the style files that hold them.
 *
 * The models follow the buildings' tiles, at zooms 12 to 17 and lighter in
 * the coarser ones, and end at the distance from the camera that wants
 * models coarser than any there are (`distanceZoomDrop`).
 */
export interface ModelArchiveSettings {
  /**
   * An address of model tiles, null for none. Naming one turns the models
   * on, and nothing is read from it. The hosted tiles' in the day's file
   * (`ImmersiveMapTilesService.modelTileURLTemplate`).
   */
  readonly tileURLTemplate: string | null;
  /**
   * An archive of model tiles, null for none, as in the day's file. Naming
   * one turns the models on as an address does, and nothing is read from it.
   */
  readonly archiveURL: string | null;
  /**
   * Read by nothing: the models come in the building tiles, whose requests
   * carry the headers of `BuildingTilesSettings.requestHeaders`.
   */
  readonly requestHeaders: Readonly<Record<string, string>>;
  /** Read by nothing: the models are counted in the building tiles' budget (`BuildingTilesSettings.memoryBudgetInBytes`). */
  readonly memoryBudgetInBytes: number;
  /** Read by nothing: the models are kept on disk with their building tiles (`BuildingTilesSettings.diskCacheSizeInBytes`). */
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
   * (`ExtrusionSettings.riseSeconds`). There are no models under zoom
   * 12. 12 in the day's file, a zoom over the buildings' first. Applies live.
   */
  readonly minimumZoom: number;
  /**
   * How many zooms coarser the models' tiles are for each doubling of their
   * distance from the camera's eye, counted from the camera's zoom at the
   * point it looks at. 1, as in the day's file, keeps the detail the same
   * size on the screen. More drops it sooner, where far models shimmer or
   * cost too much, less keeps it farther, and 0 leaves the zooms of the map's
   * rings. No tile is finer than the rings', and the coarsest is zoom 12.
   * Kept within 0...8. Applies live.
   */
  readonly distanceZoomDrop: number;
}

/**
 * Whether the models draw: the settings name an address of model tiles or an
 * archive of them (the Swift `ModelArchiveSettings.hasSource`). The address
 * itself is read by no store.
 */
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

