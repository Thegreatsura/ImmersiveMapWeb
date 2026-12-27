// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import type { ImmersiveMapSettings, RgbCurve } from "@artembobkin/immersive-map";

const degrees = Math.PI / 180;

export const cityViews = {
  city: { center: [-74.012, 40.7065], zoom: 13, pitch: 52 * degrees, bearing: -24 * degrees },
  battery: { center: [-74.011869, 40.701487], zoom: 15.97, pitch: 80.1 * degrees, bearing: 306.1 * degrees },
  moscow: { center: [37.603, 55.759], zoom: 14, pitch: 53 * degrees, bearing: 36 * degrees },
} as const;

export interface CityPreview {
  variation: boolean;
  roofs: boolean;
  walls: boolean;
  air: boolean;
  water: boolean;
}

/** The day's file with the chosen effects on: every one off is the day's file itself. */
export function cityPreviewSettings(day: ImmersiveMapSettings, preview: CityPreview): ImmersiveMapSettings {
  // Each strength comes in from zoom 12 to 13.
  const from13 = (value: number) => ({ 12: 0, 13: value });
  let settings = day.cityLighting({
    buildingVariation: preview.variation ? { 12: 0, 13: 0.033, 16: 0.024 } : 0,
    roofLight: preview.roofs ? from13(0.019) : 0,
    wallTint: preview.walls ? from13(0.016) : 0,
    waterSkyMix: preview.water ? from13(0.35) : 0,
  });
  if (preview.variation) {
    // The tiles carry the buildings' tones only when the theme asks for them.
    const style = day.data.mapStyle;
    settings = settings.mapStyle({ ...style, theme: { ...style.theme, features: { ...style.theme.features, buildingTones: true } } });
  }
  if (preview.air && !day.tiles.groundRelief.isEnabled) {
    const fog = day.scene.groundFog;
    // The far ground reaches the same colour as the sky at the horizon.
    const horizon: RgbCurve = { 12: [0.97, 0.97, 0.98], 13: [0.9, 0.94, 0.99], 16: [0.9, 0.94, 0.99], 18: [0.97, 0.97, 0.98] };
    settings = settings.fogSettings({ horizonColor: horizon }).groundFogSettings({
      color: horizon,
      startDistanceMeters: { ...fog.startDistanceMeters, 13: 5000 },
      startSoftnessMeters: { ...fog.startSoftnessMeters, 13: 7400 },
      densityPerKilometer: { ...fog.densityPerKilometer, 13: 0.15, 16: 0.64 },
    });
  }
  return settings;
}
