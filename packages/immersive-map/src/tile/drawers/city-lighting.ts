// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import type { CityLightingSettings } from "../../configuration/scene-settings.ts";
import { zoomCurveValue } from "../../configuration/zoom-curve.ts";
import { clamp } from "../../math/scalar.ts";
import type { BuildingLighting } from "../subsystems/standing-frame.ts";

/**
 * The city's daylight on the buildings at a camera zoom, `undefined` with
 * none: every strength zero, or off the plane. It is the plane's alone, and
 * a frame with none draws and computes nothing of it.
 */
export function buildingLightingFrame(settings: CityLightingSettings, zoom: number, onPlane: boolean): BuildingLighting | undefined {
  if (!onPlane) return undefined;
  const at = (curve: CityLightingSettings["roofLight"]) => clamp(zoomCurveValue(curve, zoom), 0, 0.1);
  const variation = at(settings.buildingVariation);
  const roofLight = at(settings.roofLight);
  const wallTint = at(settings.wallTint);
  if (variation === 0 && roofLight === 0 && wallTint === 0) return undefined;
  return { variation, variationTint: settings.buildingVariationTint, roofLight, wallTint, wallTintAxis: settings.wallTintAxis };
}
