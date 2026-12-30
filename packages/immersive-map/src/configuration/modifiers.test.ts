// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// Ported from `ShadowsModifierTests`, `CameraControlZoneSettingsTests`,
// `TransparentSpaceSettingsTests` (the settings parts),
// `ExtrusionRiseModifierTests` (BuildingExtrusionToggleTests.swift), the
// modifier parts of `GroundFogTests` and `RasterTileTests`, and the night
// modifier of `NightThemeTests`.

import { describe, expect, test } from "vitest";
import { ImmersiveMapSettings } from "./immersive-map-settings.ts";
import { colorCurveValue, zoomCurve } from "./zoom-curve.ts";
import type { RgbCurve } from "./zoom-curve.ts";
import { cameraBounds, daySettings, nightSettings } from "../testing/day-settings.ts";

const settings = daySettings;

describe("the shadows modifier", () => {
  test("a value set in place leaves the others", () => {
    const shadows = settings
      .shadows({ strength: 0.4, nearCoverageMeters: { 14: 5000, 18: 400 } })
      .shadows({ farCoverageMeters: 20_000, maxCasterHeightMeters: 120 }).scene.shadows;
    const defaults = settings.scene.shadows;
    expect(shadows.isEnabled).toBe(true);
    expect(shadows.maxCasterHeightMeters).toBe(120);
    expect(shadows.strength).toEqual(zoomCurve(0.4));
    expect(shadows.nearCoverageMeters).toEqual(zoomCurve({ 14: 5000, 18: 400 }));
    expect(shadows.farCoverageMeters).toEqual(zoomCurve(20_000));
    expect(shadows.mapResolution).toBe(defaults.mapResolution);
    expect(shadows.softness).toBe(defaults.softness);
  });

  test("the switch alone still turns them off", () => {
    const shadows = settings.shadows({ isEnabled: false }).scene.shadows;
    expect(shadows.isEnabled).toBe(false);
    expect(shadows.nearCoverageMeters).toEqual(settings.scene.shadows.nearCoverageMeters);
  });

  test("an option left undefined keeps its value", () => {
    const strength: number | undefined = undefined;
    expect(settings.shadows({ strength }).scene.shadows.strength).toEqual(settings.scene.shadows.strength);
  });
});

describe("the post-processing's master switch and the weather, the app's own state", () => {
  test("a map starts with the post-processing on, under clear skies, as the Swift settings do", () => {
    for (const style of [daySettings, nightSettings]) {
      expect(style.appState).toEqual({ postProcessing: { isEnabled: true, weather: "clear", weatherIntensity: 0.7, weatherWind: 0.25 } });
    }
  });

  test("the switch turns the whole of it off and on, and no setting of the style file moves", () => {
    const off = settings.postProcessing({ isEnabled: false });
    expect(off.appState.postProcessing.isEnabled).toBe(false);
    expect(off.data).toEqual(settings.data);
    expect(off.equals(settings)).toBe(false);
    expect(off.postProcessing({ isEnabled: true }).equals(settings)).toBe(true);
  });

  test("the weather with its intensity and its wind, the ones left out as they were", () => {
    const rain = settings.weather("rain");
    expect(rain.appState.postProcessing).toEqual({ isEnabled: true, weather: "rain", weatherIntensity: 0.7, weatherWind: 0.25 });
    const snow = rain.weather("snow", { intensity: 0.3, wind: -0.5 });
    expect(snow.appState.postProcessing).toEqual({ isEnabled: true, weather: "snow", weatherIntensity: 0.3, weatherWind: -0.5 });
    expect(snow.weather("rain", { wind: 1 }).appState.postProcessing).toEqual({ isEnabled: true, weather: "rain", weatherIntensity: 0.3, weatherWind: 1 });
    expect(snow.weather("clear").appState.postProcessing).toEqual({ isEnabled: true, weather: "clear", weatherIntensity: 0.3, weatherWind: -0.5 });
    expect(rain.equals(settings)).toBe(false);
    expect(rain.weather("clear").equals(settings)).toBe(true);
    expect(settings.weather("rain").equals(settings.weather("rain"))).toBe(true);
    expect(settings.weather("rain").equals(settings.weather("snow"))).toBe(false);
  });

  test("it is in no style file and no data: a file read back starts clear again", () => {
    const stormy = settings.weather("snow", { intensity: 1, wind: 1 }).postProcessing({ isEnabled: false });
    expect(stormy.data).toEqual(settings.data);
    expect(stormy.toData()).toEqual(settings.toData());
    expect(JSON.stringify(stormy)).toBe(JSON.stringify(settings));
    expect(ImmersiveMapSettings.fromStyleFile(stormy.toStyleFile()).appState).toEqual(settings.appState);
    expect(Object.keys(stormy.data.postProcessing)).not.toContain("weather");
    expect(Object.keys(stormy.data.postProcessing)).not.toContain("isEnabled");
  });

  test("every other modifier carries it along, and the state is frozen", () => {
    const rain = settings.weather("rain", { intensity: 0.9 });
    const changed = rain.clouds({ coverage: 0.2 }).fxaa({ isEnabled: false }).edit((draft) => void (draft.postProcessing.bloomEnabled = true));
    expect(changed.appState).toEqual(rain.appState);
    expect(rain.withData(settings.data).appState).toEqual(rain.appState);
    expect(Object.isFrozen(rain.appState.postProcessing)).toBe(true);
  });
});

describe("the clouds modifier", () => {
  test("the style files hold the switch and the coverage, off in the day and the night", () => {
    for (const style of [daySettings, nightSettings]) {
      expect(style.data.postProcessing.cloudsEnabled).toBe(false);
      expect(style.data.postProcessing.cloudCoverage).toBe(0.5);
    }
  });

  test("a value given is set, and the one left out stays as configured", () => {
    const off = settings.clouds({ isEnabled: false }).data.postProcessing;
    expect(off.cloudsEnabled).toBe(false);
    expect(off.cloudCoverage).toBe(settings.data.postProcessing.cloudCoverage);
    const thick = settings.clouds({ isEnabled: false }).clouds({ coverage: 0.9 }).data.postProcessing;
    expect(thick.cloudsEnabled).toBe(false);
    expect(thick.cloudCoverage).toBe(0.9);
    expect(settings.clouds({ isEnabled: false }).clouds({ isEnabled: true, coverage: 0.2 }).data.postProcessing).toEqual({ ...settings.data.postProcessing, cloudsEnabled: true, cloudCoverage: 0.2 });
  });

  test("an option left undefined keeps its value, and the rest of the post-processing is untouched", () => {
    const coverage: number | undefined = undefined;
    const isEnabled: boolean | undefined = undefined;
    expect(settings.clouds({ isEnabled, coverage }).equals(settings)).toBe(true);
    const glowing = settings.bloom({ isEnabled: true, scatter: 0.3 }).clouds({ coverage: 0.7 }).data.postProcessing;
    expect(glowing.bloomEnabled).toBe(true);
    expect(glowing.bloomScatter).toBe(0.3);
    expect(glowing.cloudCoverage).toBe(0.7);
  });

  test("the group's own modifier sets them too", () => {
    expect(settings.postProcessingSettings({ cloudsEnabled: false, cloudCoverage: 1 }).data.postProcessing).toEqual({ ...settings.data.postProcessing, cloudsEnabled: false, cloudCoverage: 1 });
  });
});

describe("the camera control zones", () => {
  test("the zones are off in the day's file", () => {
    expect(settings.camera.controlZones).toEqual({ isPitchZoneEnabled: false, isZoomZoneEnabled: false });
  });

  test("the modifier turns both zones on", () => {
    expect(settings.cameraControlZones({ pitch: true, zoom: true }).camera.controlZones).toEqual({
      isPitchZoneEnabled: true,
      isZoomZoneEnabled: true,
    });
  });

  test("the modifier can turn on a single zone", () => {
    expect(settings.cameraControlZones({ zoom: true }).camera.controlZones).toEqual({
      isPitchZoneEnabled: false,
      isZoomZoneEnabled: true,
    });
  });

  test("the modifier turns a zone off again", () => {
    const both = settings.cameraControlZones({ pitch: true, zoom: true });
    expect(both.cameraControlZones({ pitch: false }).camera.controlZones).toEqual({
      isPitchZoneEnabled: false,
      isZoomZoneEnabled: true,
    });
  });

  test("the zoom range modifier leaves the omitted bound alone", () => {
    const camera = settings.zoomRange({ minimum: 3 }).camera;
    expect(camera.minimumZoom).toBe(3);
    expect(camera.maximumZoom).toBe(settings.camera.maximumZoom);
  });

  test("the pitch range modifier leaves the omitted bound alone", () => {
    const camera = settings.pitchRange({ minimum: 0.2 }).camera;
    expect(camera.minimumPitch).toBe(0.2);
    expect(camera.maximumPitch).toBe(settings.camera.maximumPitch);
  });

  test("the bearing limit modifier sets and clears the cap", () => {
    expect(settings.bearingLimit(Math.PI / 2).camera.maximumAbsoluteBearing).toBe(Math.PI / 2);
    expect(settings.bearingLimit(Math.PI / 2).bearingLimit(null).camera.maximumAbsoluteBearing).toBeNull();
  });

  test("the tilt gesture sensitivity modifier writes the setting", () => {
    expect(settings.tiltGestureSensitivity(-3).camera.tiltGestureSensitivity).toBe(-3);
  });

  /** All of these rewrite the camera settings, so a later one must not silently undo an earlier one. */
  test("the camera modifiers do not overwrite each other", () => {
    const camera = settings
      .cameraControlZones({ pitch: false, zoom: true })
      .zoomRange({ minimum: 4, maximum: 17 })
      .pitchRange({ minimum: 0.1, maximum: 1.2 })
      .bearingLimit(Math.PI / 3)
      .tiltGestureSensitivity(2.5).camera;
    expect(camera.minimumZoom).toBe(4);
    expect(camera.maximumZoom).toBe(17);
    expect(camera.minimumPitch).toBe(0.1);
    expect(camera.maximumPitch).toBe(1.2);
    expect(camera.maximumAbsoluteBearing).toBe(Math.PI / 3);
    expect(camera.tiltGestureSensitivity).toBe(2.5);
    expect(camera.controlZones.isZoomZoneEnabled).toBe(true);
    expect(camera.controlZones.isPitchZoneEnabled).toBe(false);
  });

  test("the globe bearing limit takes its two values or a limit", () => {
    expect(settings.globeBearingLimit(Math.PI / 12, 6).camera.globeBearingLimit).toEqual({
      minimumAbsoluteBearing: Math.PI / 12,
      unlockZoom: 6,
    });
    expect(settings.globeBearingLimit(Math.PI / 12, 6).globeBearingLimit(null).camera.globeBearingLimit).toBeNull();
  });

  test("the camera bounds are set whole, and null clears them", () => {
    const moscow = cameraBounds({ southWest: { latitude: 55.57, longitude: 37.36 }, northEast: { latitude: 55.92, longitude: 37.86 } });
    const bounded = settings.cameraBounds(moscow);
    expect(bounded.camera.bounds).toEqual(moscow);
    expect(bounded.cameraBounds(null).camera.bounds).toBeNull();
  });
});

describe("the transparent space", () => {
  test("space is opaque in the day's file", () => {
    expect(settings.scene.space.isTransparent).toBe(false);
  });

  test("the modifier sets the flag", () => {
    expect(settings.transparentSpace(true).scene.space.isTransparent).toBe(true);
    expect(settings.transparentSpace(false).scene.space.isTransparent).toBe(false);
  });
});

describe("the extrusion's rise", () => {
  test("the modifier leaves the other values as configured", () => {
    const extrusion = settings.buildingExtrusion({ buildingsMinimumZoom: 16, riseSeconds: 1 }).buildingExtrusion({ riseSeconds: 0.25 }).scene
      .extrusion;
    expect(extrusion.buildingsMinimumZoom).toBe(16);
    expect(extrusion.riseSeconds).toBe(0.25);
  });

  test("the rise is held to zero and up", () => {
    expect(settings.buildingExtrusion({ riseSeconds: -1 }).scene.extrusion.riseSeconds).toBe(0);
    expect(settings.buildingExtrusion({ riseSeconds: 0 }).scene.extrusion.buildingsMinimumZoom).toBe(settings.scene.extrusion.buildingsMinimumZoom);
  });
});

describe("the ground fog modifiers", () => {
  test("the modifier leaves the other values as configured", () => {
    const changed = settings.groundFog({ densityPerKilometer: 1.2 });
    expect(changed.scene.groundFog.isEnabled).toBe(true);
    expect(changed.scene.groundFog.densityPerKilometer).toEqual(zoomCurve(1.2));
    expect(changed.scene.groundFog.heightMeters).toEqual(settings.scene.groundFog.heightMeters);
    expect(changed.scene.groundFog.startDistanceMeters).toEqual(settings.scene.groundFog.startDistanceMeters);
    expect(changed.groundFog({ isEnabled: false }).scene.groundFog.isEnabled).toBe(false);
  });

  test("the buildings sink into the fog in the day's file", () => {
    expect(settings.scene.groundFog.veilsBuildings).toBe(true);
    expect(settings.groundFog({ veilsBuildings: false }).scene.groundFog.veilsBuildings).toBe(false);
    expect(settings.groundFog({ veilsBuildings: false }).groundFog({ densityPerKilometer: 2 }).scene.groundFog.veilsBuildings).toBe(false);
  });

  test("the colour is the fog's own when given, and none again for the horizon's", () => {
    const own = settings.groundFog({ color: [0.9, 0.8, 0.7] });
    expect(own.scene.groundFog.color).toEqual([0.9, 0.8, 0.7]);
    expect(own.groundFog({ densityPerKilometer: 2 }).scene.groundFog.color, "another value leaves it").toEqual([0.9, 0.8, 0.7]);
    expect(own.groundFog({ color: null }).scene.groundFog.color).toBeNull();
  });

  test("the mountain air starts from the one set so far, or from the plain's", () => {
    const tuned = settings.mountainGroundFog({ baseAltitudeMeters: 900 });
    expect(tuned.scene.mountainGroundFog?.baseAltitudeMeters).toBe(900);
    expect(tuned.scene.mountainGroundFog?.heightMeters).toEqual(settings.scene.mountainGroundFog?.heightMeters);
    const fromPlain = settings.mountainGroundFog(null).mountainGroundFog({ heightsFromSeaLevel: false });
    expect(fromPlain.scene.mountainGroundFog).toEqual({ ...settings.scene.groundFog, heightsFromSeaLevel: false });
  });
});

describe("the raster tiles' modifier", () => {
  test("the modifier leaves the other values as configured", () => {
    const changed = settings.tileRasterization({ mipLevelBias: 0.5 });
    expect(changed.tiles.rasterization.mipLevelBias).toBe(0.5);
    expect(changed.tiles.rasterization.maximumAnisotropy).toBe(settings.tiles.rasterization.maximumAnisotropy);
  });
});

describe("the night", () => {
  /** The night's file is the day's in everything but the palette, the air, the city's daylight on the buildings and the models' darkness. */
  test("the night's file differs from the day's in the palette, the air, the buildings' daylight and the models' darkness", () => {
    const night = nightSettings;
    const brightness = (color: RgbCurve) => colorCurveValue(color, 14).reduce((sum, value) => sum + value, 0);
    const fogColor = ({ scene }: ImmersiveMapSettings) => scene.groundFog.color ?? scene.fog.horizonColor;
    expect(night.data.mapStyle).not.toEqual(daySettings.data.mapStyle);
    expect(brightness(night.scene.fog.skyColor)).toBeLessThan(brightness(settings.scene.fog.skyColor) / 2);
    expect(brightness(night.scene.fog.horizonColor)).toBeLessThan(brightness(settings.scene.fog.horizonColor) / 2);
    expect(brightness(fogColor(night)), "the ground's fog is as dark").toBeLessThan(brightness(fogColor(settings)) / 2);
    const trunk = (value: ImmersiveMapSettings) => value.data.mapStyle.theme.layers.trees.palette.trunkColor;
    expect(brightness(trunk(night))).toBeLessThan(brightness(trunk(settings)));
    expect(night.scene.modelLighting.darkness).toBeGreaterThan(settings.scene.modelLighting.darkness);
    const rest = night.edit((draft) => {
      draft.mapStyle = structuredClone(settings.data.mapStyle) as typeof draft.mapStyle;
      draft.scene.fog = structuredClone(settings.data.scene.fog) as typeof draft.scene.fog;
      draft.scene.groundFog = structuredClone(settings.data.scene.groundFog) as typeof draft.scene.groundFog;
      draft.scene.cityLighting = structuredClone(settings.data.scene.cityLighting) as typeof draft.scene.cityLighting;
      draft.scene.extrusion.buildingHeightColors = structuredClone(settings.data.scene.extrusion.buildingHeightColors) as typeof draft.scene.extrusion.buildingHeightColors;
      draft.scene.modelLighting.darkness = settings.scene.modelLighting.darkness;
    });
    expect(rest.equals(settings), "and nothing else").toBe(true);
  });

  test("the trees' modifier keeps the count at zero and up", () => {
    expect(settings.trees({ maximumPerTile: -4 }).scene.trees.maximumPerTile).toBe(0);
    expect(settings.trees({ isEnabled: false }).scene.trees.minimumZoom).toBe(14);
  });
});
