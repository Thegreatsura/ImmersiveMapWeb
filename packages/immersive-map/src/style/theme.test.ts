// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// Ported from `NightThemeTests` (the palette), `ProtomapsBasemapThemeTests`
// (`apply`), `ImmersiveMapLabelOpacityTests` (the curves) and the theme
// parts of `ImmersiveMapSettingsDefaultsTests` and
// `BuildingExtrusionToggleTests`. The cache fingerprint is the `map-style`
// crate's, so its tests stay there.

import { describe, expect, test } from "vitest";
import { applyTheme, labelOpacityFrame, themeBaseColors, themesPrepareAlike } from "./theme.ts";
import type { Rgba } from "../configuration/color.ts";
import { colorCurveValue, zoomCurve, zoomCurveStops } from "../configuration/zoom-curve.ts";
import type { ZoomCurveStops } from "../configuration/zoom-curve.ts";
import { daySettings, nightSettings } from "../testing/day-settings.ts";

/** The theme of the night the engine ships, a style file (`nightStyleFile`). */
const nightTheme = nightSettings.data.mapStyle.theme;

describe("the night", () => {
  /** The night is its own palette over the day's tiles: nothing is prepared again for it. */
  test("the night is drawn from the day's tiles", () => {
    const day = daySettings.data.mapStyle.theme;
    const night = nightTheme;
    expect(themesPrepareAlike(night, day)).toBe(true);
    expect(night.roadMetrics).toEqual(day.roadMetrics);
    expect(night.routeShields.rules.map((rule) => rule.network)).toEqual(day.routeShields.rules.map((rule) => rule.network));
    expect(night.routeShields.minimumTileZoom).toEqual(day.routeShields.minimumTileZoom);
    expect(night.labelVisibility).toEqual(day.labelVisibility);
  });

  /** The night is the map's, not the planet's, which its file says by the stops of its colours. */
  test("the country view of the night is the day's", () => {
    const day = daySettings.data.mapStyle.theme;
    for (const color of ["land", "water", "ice"] as const) {
      expect(zoomCurveStops(nightTheme.layers[color] as ZoomCurveStops<Rgba>).map((stop) => stop.zoom)).toEqual([6.7, 6.9]);
      expect(colorCurveValue(nightTheme.layers[color], 6.7)).toEqual(colorCurveValue(day.layers[color], 6.7));
      expect(colorCurveValue(nightTheme.layers[color], 6.9)).not.toEqual(colorCurveValue(day.layers[color], 6.9));
    }
    expect(colorCurveValue(nightTheme.labels.city.fillColor, 3)).toEqual(colorCurveValue(day.labels.city.fillColor, 3));
    expect(themeBaseColors(nightTheme, 3)).toEqual(themeBaseColors(day, 3));
  });
});

describe("the theme", () => {
  /** `applyTheme` is a copy with the changes: the original is untouched. */
  test("apply makes a changed copy", () => {
    const water = [0.2, 0.4, 0.8, 1] as const;
    const recoloured = applyTheme(daySettings.data.mapStyle.theme, (theme) => {
      theme.layers.water = [...water];
    });
    expect(daySettings.data.mapStyle.theme.layers.water).toEqual([0.647, 0.812, 0.945, 1.0]);
    expect(recoloured.layers.water).toEqual(water);
    // The colours are the frame's palette's: the tiles are the same.
    expect(themesPrepareAlike(daySettings.data.mapStyle.theme, recoloured)).toBe(true);
    expect(Object.isFrozen(recoloured.layers.water)).toBe(true);
  });

  /** What no tile paints comes from the same palette as the tiles. */
  test("the base colours are the theme's land, water and ice", () => {
    const base = themeBaseColors(daySettings.data.mapStyle.theme, 3);
    expect(base.map).toEqual(daySettings.data.mapStyle.theme.layers.land);
    expect(base.northCap).toEqual(daySettings.data.mapStyle.theme.layers.water);
    expect(base.southCap).toEqual(daySettings.data.mapStyle.theme.layers.ice);
  });

  test("the day extrudes its buildings", () => {
    expect(daySettings.data.mapStyle.theme.features.buildingExtrusion).toBe(true);
  });

  test("the values drawn at frame time leave the prepared tiles alike", () => {
    const shaded = applyTheme(daySettings.data.mapStyle.theme, (theme) => {
      theme.hillshade.intensity = { 0: 0 };
      theme.terrainOcclusion.isEnabled = false;
    });
    expect(themesPrepareAlike(daySettings.data.mapStyle.theme, shaded)).toBe(true);
    const signedZero = applyTheme(daySettings.data.mapStyle.theme, (theme) => {
      theme.labels.town.haloEm = -0;
    });
    const positiveZero = applyTheme(daySettings.data.mapStyle.theme, (theme) => {
      theme.labels.town.haloEm = 0;
    });
    expect(themesPrepareAlike(signedZero, positiveZero)).toBe(true);
  });

  test("the JSON of a theme is the same theme", () => {
    expect(JSON.parse(JSON.stringify(nightTheme))).toEqual(nightTheme);
    expect(Object.keys(daySettings.data.mapStyle.theme)).toEqual([
      "labels",
      "labelVisibility",
      "layers",
      "features",
      "roadMetrics",
      "routeShields",
      "hillshade",
      "terrainOcclusion",
      "labelOpacity",
    ]);
    expect(daySettings.data.mapStyle.theme.layers.trees.wood).toEqual({ spacingMetres: 9, minimumHeightMetres: 7, maximumHeightMetres: 11, roadClearanceMetres: 3 });
    expect(daySettings.data.mapStyle.theme.labels.city.sizePoints).toBe(15);
  });

});

describe("the labels' opacity", () => {
  test("the day leaves every label at its own opacity", () => {
    expect(labelOpacityFrame(daySettings.data.mapStyle.theme.labelOpacity, 12)).toEqual({ names: 1, pois: 1 });
  });

  test("the curves are read at the zoom and held to the unit range", () => {
    const opacity = { names: zoomCurve({ 2: 1, 6: 0.4 }), pois: zoomCurve({ 14: 1.5, 16: -0.2 }) };
    expect(labelOpacityFrame(opacity, 1).names).toBe(1);
    expect(labelOpacityFrame(opacity, 8).names).toBeCloseTo(0.4, 6);
    expect(labelOpacityFrame(opacity, 10).pois).toBe(1);
    expect(labelOpacityFrame(opacity, 18).pois).toBe(0);
  });
});
