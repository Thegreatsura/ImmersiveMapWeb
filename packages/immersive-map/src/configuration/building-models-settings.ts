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
 * come with the buildings, in the map's own tiles and in the closer
 * buildings' (`BuildingTilesSettings`): a tile carries every
 * model whose origin lies in it, merged into one mesh ready for the GPU, so
 * a tile's models are one draw, and they are asked for, kept and let go of
 * with their tile's buildings.
 *
 * With the models off every building stands as a plain box, out of the same
 * tiles.
 *
 * The models follow the buildings' tiles, at zooms 12 to 16 and lighter in
 * the coarser ones.
 */
export interface BuildingModelsSettings {
  /** Whether the models are drawn. On in the day's file. Applies live. */
  readonly isEnabled: boolean;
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
}

/** `base` with the fields given set in place, the depth bias kept within its range. */
export function withBuildingModelsOptions(
  base: BuildingModelsSettings,
  options: Options<BuildingModelsSettings, "depthBias">,
): BuildingModelsSettings {
  return deepFreeze(mergeOptions(base, options, { depthBias: clampedModelDepthBias }));
}

/** The bias at a camera zoom, within its range. */
export function modelDepthBias(models: BuildingModelsSettings, zoom: number): number {
  return clampedDepthBiasValue(zoomCurveValue(models.depthBias, zoom));
}

