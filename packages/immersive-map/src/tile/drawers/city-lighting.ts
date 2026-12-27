// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import type { CityLightingSettings } from "../../configuration/scene-settings.ts";
import { zoomCurveValue } from "../../configuration/zoom-curve.ts";
import { clamp } from "../../math/scalar.ts";
import type { BuildingLighting } from "../subsystems/standing-frame.ts";

/** The city's daylight of a frame (`CityLightingSettings` at the camera's zoom). */
export interface CityLightingFrame {
  /** The buildings' lighting, `undefined` when every strength of it is zero. */
  readonly buildings: BuildingLighting | undefined;
  /** The share of the sky the water takes at the horizon, zero for none. */
  readonly waterSkyMix: number;
}

const none: CityLightingFrame = Object.freeze({ buildings: undefined, waterSkyMix: 0 });

/**
 * The city's daylight at a camera zoom. It is the plane's alone: off the
 * flat map and over a relief there is none, and a frame with none draws
 * and computes nothing of it.
 */
export function cityLightingFrame(settings: CityLightingSettings, zoom: number, onPlane: boolean): CityLightingFrame {
  if (!onPlane) return none;
  const at = (curve: CityLightingSettings["roofLight"], maximum: number) => clamp(zoomCurveValue(curve, zoom), 0, maximum);
  const variation = at(settings.buildingVariation, 0.1);
  const roofLight = at(settings.roofLight, 0.1);
  const wallTint = at(settings.wallTint, 0.1);
  const waterSkyMix = at(settings.waterSkyMix, 1);
  if (variation === 0 && roofLight === 0 && wallTint === 0 && waterSkyMix === 0) return none;
  const buildings = variation === 0 && roofLight === 0 && wallTint === 0 ? undefined : { variation, variationTint: settings.buildingVariationTint, roofLight, wallTint, wallTintAxis: settings.wallTintAxis };
  return { buildings, waterSkyMix };
}

/**
 * The water's sky into the frame's uniform (tile-shading.wgsl
 * `OverviewFade.waterSkyFalloff` and `waterSkyMix`), after
 * `writeOverviewFade`, which leaves both zero.
 */
export function writeWaterSky(target: Float32Array, settings: CityLightingSettings, frame: CityLightingFrame): void {
  if (frame.waterSkyMix <= 0) return;
  target[11] = clamp(settings.waterSkyFalloff, 0.1, 16);
  target[15] = frame.waterSkyMix;
}
