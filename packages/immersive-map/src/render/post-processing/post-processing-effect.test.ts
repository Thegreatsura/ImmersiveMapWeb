// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// What the settings ask of the post-processing, against the Swift
// `PostProcessingSettings.hasClouds`, `hasPrecipitation` and
// `canUpdateAnimation`.

import { describe, expect, test } from "vitest";
import { defaultAppState } from "../../configuration/view-settings.ts";
import { daySettings, globeLightSettings, postProcessingSettings, presentationSettings } from "../../testing/day-settings.ts";
import { canUpdateAnimation, eyeInGlobeRadii, hasClouds, hasPrecipitation, type PostProcessingFrameSettings, postProcessingFrameSettings } from "./post-processing-effect.ts";

const base: PostProcessingFrameSettings = { ...postProcessingSettings({ cloudsEnabled: true, cloudCoverage: 0.5 }), ...defaultAppState.postProcessing };
const withValues = (values: Partial<PostProcessingFrameSettings>, from: PostProcessingFrameSettings = base): PostProcessingFrameSettings => ({ ...from, ...values });
const raining = withValues({ weather: "rain" });

describe("postProcessingFrameSettings", () => {
  test("the style file's group with the app's own state, made once for each settings value", () => {
    const settings = daySettings.weather("snow", { intensity: 0.4 });
    const resolved = postProcessingFrameSettings(settings);
    expect(resolved).toEqual({ ...settings.data.postProcessing, isEnabled: true, weather: "snow", weatherIntensity: 0.4, weatherWind: 0.25 });
    expect(postProcessingFrameSettings(settings)).toBe(resolved);
    expect(postProcessingFrameSettings(daySettings)).toEqual({ ...daySettings.data.postProcessing, isEnabled: true, weather: "clear", weatherIntensity: 0.7, weatherWind: 0.25 });
    expect(postProcessingFrameSettings(daySettings.postProcessing({ isEnabled: false })).isEnabled).toBe(false);
  });
});

describe("hasClouds", () => {
  test("the switch and a coverage over zero", () => {
    expect(hasClouds(withValues({ cloudsEnabled: true, cloudCoverage: 0.5 }))).toBe(true);
    expect(hasClouds(withValues({ cloudsEnabled: false, cloudCoverage: 0.5 }))).toBe(false);
    expect(hasClouds(withValues({ cloudsEnabled: true, cloudCoverage: 0 }))).toBe(false);
    expect(hasClouds(withValues({ cloudsEnabled: true, cloudCoverage: Number.NaN }))).toBe(false);
  });
});

describe("hasPrecipitation", () => {
  test("rain or snow of an intensity over zero", () => {
    expect(hasPrecipitation(base)).toBe(false);
    expect(hasPrecipitation(withValues({ weather: "rain" }))).toBe(true);
    expect(hasPrecipitation(withValues({ weather: "snow" }))).toBe(true);
    expect(hasPrecipitation(withValues({ weather: "rain", weatherIntensity: 0 }))).toBe(false);
    expect(hasPrecipitation(withValues({ weather: "snow", weatherIntensity: -1 }))).toBe(false);
    expect(hasPrecipitation(withValues({ weather: "snow", weatherIntensity: Number.NaN }))).toBe(false);
    expect(hasPrecipitation(withValues({ weather: "snow", weatherIntensity: Number.POSITIVE_INFINITY }))).toBe(false);
  });
});

describe("canUpdateAnimation", () => {
  test("what a slider drives follows a kept scene: the coverage, the weather's kind, its intensity and its wind", () => {
    expect(canUpdateAnimation(base, withValues({ cloudCoverage: 0.9 }))).toBe(true);
    expect(canUpdateAnimation(raining, withValues({ weatherIntensity: 0.2 }, raining))).toBe(true);
    expect(canUpdateAnimation(raining, withValues({ weatherWind: -1 }, raining))).toBe(true);
    expect(canUpdateAnimation(raining, withValues({ weather: "snow" }, raining))).toBe(true);
    expect(canUpdateAnimation(raining, withValues({ weather: "snow", weatherIntensity: 1, weatherWind: 0, cloudCoverage: 0.1 }, raining))).toBe(true);
    expect(canUpdateAnimation(base, base)).toBe(true);
  });

  test("a draw that comes or goes needs a new plan", () => {
    // The clouds go: the switch, or a coverage of nothing.
    expect(canUpdateAnimation(base, withValues({ cloudsEnabled: false }))).toBe(false);
    expect(canUpdateAnimation(base, withValues({ cloudCoverage: 0 }))).toBe(false);
    expect(canUpdateAnimation(withValues({ cloudCoverage: 0, weather: "rain" }), raining)).toBe(false);
    // The weather comes or goes.
    expect(canUpdateAnimation(base, raining)).toBe(false);
    expect(canUpdateAnimation(raining, base)).toBe(false);
    expect(canUpdateAnimation(raining, withValues({ weatherIntensity: 0 }, raining))).toBe(false);
  });

  test("anything else of the post-processing needs a new frame", () => {
    expect(canUpdateAnimation(base, withValues({ fxaaEnabled: !base.fxaaEnabled }))).toBe(false);
    expect(canUpdateAnimation(base, withValues({ bloomEnabled: !base.bloomEnabled }))).toBe(false);
    expect(canUpdateAnimation(base, withValues({ bloomIntensity: base.bloomIntensity + 0.1 }))).toBe(false);
    expect(canUpdateAnimation(base, withValues({ multisampleCount: base.multisampleCount === 1 ? 4 : 1 }))).toBe(false);
    expect(canUpdateAnimation(base, withValues({ isEnabled: false }))).toBe(false);
    expect(canUpdateAnimation(base, withValues({ cloudCoverage: 0.9, fxaaEnabled: !base.fxaaEnabled }))).toBe(false);
  });

  test("nothing moves: there is no kept scene to follow", () => {
    const still = withValues({ cloudsEnabled: false });
    expect(canUpdateAnimation(still, withValues({ cloudCoverage: 0.9 }, still))).toBe(false);
    expect(canUpdateAnimation(still, still)).toBe(false);
    const off = withValues({ isEnabled: false });
    expect(canUpdateAnimation(off, withValues({ cloudCoverage: 0.9 }, off))).toBe(false);
  });
});

describe("eyeInGlobeRadii", () => {
  test("the world's origin is on the front of the globe, one radius from its centre", () => {
    const scene = {
      surface: "spherical" as const,
      globe: { panX: 0, panY: 0, radius: 100, transition: 0 },
      flat: { pan: [0, 0] as const, renderMapSize: 0 },
      eye: [60, 0, -20] as const,
      projectionView: new Float64Array(16),
      light: globeLightSettings(),
      zoom: 1,
      lightTransition: 0,
      presentation: presentationSettings(),
    };
    expect(eyeInGlobeRadii(scene)).toEqual([0.6, 0, 0.8]);
  });
});
