// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// Ported from `ImmersiveMapSettingsApplicationPlannerTests`, with the
// planner parts of `TransparentSpaceSettingsTests`, `RasterTileTests`,
// `GroundFogTests`, `BuildingExtrusionToggleTests` and `NightThemeTests`.

import { describe, expect, test } from "vitest";
import { applyTheme, protomapsBasemapMapStyle } from "../style/theme.ts";
import { ImmersiveMapSettings } from "./immersive-map-settings.ts";
import { maximumModelDepthBias, modelDepthBias } from "./building-models-settings.ts";
import { planSettingsApplication } from "./settings-application-planner.ts";
import type { ImmersiveMapSettingsApplyAction, ImmersiveMapSettingsChangeDomain } from "./settings-application-planner.ts";
import { ImmersiveMapTilesService } from "./tiles-service.ts";
import { zoomCurve } from "./zoom-curve.ts";
import { daySettings, buildingModelsSettings, nightSettings, withBuildingTones } from "../testing/day-settings.ts";

const settings = daySettings;
const domains = (...values: ImmersiveMapSettingsChangeDomain[]) => new Set(values);
const actions = (...values: ImmersiveMapSettingsApplyAction[]) => new Set(values);

describe("planSettingsApplication", () => {
  /** The models come in the map's own tiles, which are the same with them on or off. */
  test("turning the building models off applies live and keeps the tiles", () => {
    expect(settings.data.buildingModels.isEnabled).toBe(true);
    const next = settings.buildingModels(false);
    expect(next.data.buildingModels.isEnabled).toBe(false);
    const plan = planSettingsApplication(settings, next);
    expect(plan.changedDomains).toEqual(domains("buildingModels"));
    expect(plan.actions).toEqual(actions("liveApply"));
    expect(planSettingsApplication(next, next).actions.size).toBe(0);
  });

  /** The switch keeps how the models draw, set before it or after. */
  test("the building models switch keeps how they draw", () => {
    const tuned = settings.buildingModelsSettings({ depthBias: 0.02, minimumZoom: 15 });
    expect(tuned.data.buildingModels.isEnabled).toBe(true);
    const off = tuned.buildingModels(false);
    expect(off.data.buildingModels.depthBias).toEqual(zoomCurve(0.02));
    expect(off.data.buildingModels.minimumZoom).toBe(15);
    expect(off.buildingModels(true).data.buildingModels).toEqual(tuned.data.buildingModels);
  });

  /** Hiding the controls hides views over the map: nothing is rebuilt, and the debug panel stays enabled. */
  test("hiding the controls is live applied", () => {
    const shown = settings.debugPanel(true);
    expect(shown.controls.isHidden).toBe(false);
    const hidden = shown.controlsHidden(true);
    expect(hidden.debug.enableDebugPanel).toBe(true);
    const plan = planSettingsApplication(shown, hidden);
    expect(plan.changedDomains).toEqual(domains("controls"));
    expect(plan.actions).toEqual(actions("liveApply"));
  });

  test("a scene light direction change is live applied", () => {
    const plan = planSettingsApplication(settings, settings.sceneLight({ direction: [0.5, -0.3, 1.0] }));
    expect(plan.changedDomains).toEqual(domains("scene"));
    expect(plan.actions).toEqual(actions("liveApply"));
    expect(plan.requiresRendererRecreation).toBe(false);
  });

  test("a shadow settings change is live applied", () => {
    const next = settings.shadows({ isEnabled: false }).edit((draft) => {
      draft.scene.shadows.mapResolution = 512;
    });
    const plan = planSettingsApplication(settings, next);
    expect(plan.changedDomains).toEqual(domains("scene"));
    expect(plan.actions).toEqual(actions("liveApply"));
    expect(plan.requiresRendererRecreation).toBe(false);
  });

  /** The atmosphere is a per-frame uniform: switching it, or recolouring it, must not recreate the renderer. */
  test("an atmosphere settings change is live applied", () => {
    const next = settings.atmosphere({ isEnabled: false }).atmosphereSettings({ color: [1, 0.8, 0.6] });
    const plan = planSettingsApplication(settings, next);
    expect(plan.changedDomains).toEqual(domains("scene"));
    expect(plan.actions).toEqual(actions("liveApply"));
    expect(plan.requiresRendererRecreation).toBe(false);
  });

  test("a change of the models' lighting is live applied", () => {
    const plan = planSettingsApplication(settings, settings.modelLighting({ darkness: 0.4, nightTint: [0.1, 0.1, 0.2], lights: [] }));
    expect(plan.changedDomains).toEqual(domains("scene"));
    expect(plan.actions).toEqual(actions("liveApply"));
    expect(plan.requiresRendererRecreation).toBe(false);
  });

  test("a post-processing FXAA change is live applied", () => {
    const plan = planSettingsApplication(settings, settings.fxaa({ isEnabled: !settings.data.postProcessing.fxaaEnabled }));
    expect(plan.changedDomains).toEqual(domains("postProcessing"));
    expect(plan.actions).toEqual(actions("liveApply"));
    expect(plan.requiresRendererRecreation).toBe(false);
  });

  /** The app's own state of the post-processing is read every frame. */
  test("the weather and the master switch are live applied", () => {
    const current = ImmersiveMapSettings.from(settings);
    for (const next of [current.weather("rain"), current.weather("snow", { intensity: 0.2, wind: -1 }), current.postProcessing({ isEnabled: false })]) {
      const plan = planSettingsApplication(current, next);
      expect(plan.changedDomains).toEqual(domains("postProcessing"));
      expect(plan.actions).toEqual(actions("liveApply"));
      expect(plan.requiresRendererRecreation).toBe(false);
    }
    expect(planSettingsApplication(current.weather("rain"), current.weather("rain")).changedDomains).toEqual(domains());
  });

  /** The clouds' switch and coverage are read every frame. */
  test("a change of the clouds is live applied", () => {
    for (const next of [settings.clouds({ isEnabled: !settings.data.postProcessing.cloudsEnabled }), settings.clouds({ coverage: 0.9 })]) {
      const plan = planSettingsApplication(settings, next);
      expect(plan.changedDomains).toEqual(domains("postProcessing"));
      expect(plan.actions).toEqual(actions("liveApply"));
      expect(plan.requiresRendererRecreation).toBe(false);
    }
  });

  /** The web map attaches the debug panel's tile status in place. */
  test("a debug panel switch applies live", () => {
    const plan = planSettingsApplication(settings, settings.debugPanel(true));
    expect(plan.changedDomains).toEqual(domains("debug"));
    expect(plan.actions).toEqual(actions("liveApply"));
  });

  /** Whether the labels show is read every frame: the tiles keep their text. Whether they are prepared with it is baked. */
  test("the labels' show applies live, their preparation rebuilds the prepared data", () => {
    const shown = planSettingsApplication(settings, settings.labels({ isEnabled: false }));
    expect(shown.changedDomains).toEqual(domains("labels"));
    expect(shown.actions).toEqual(actions("liveApply"));
    const prepared = planSettingsApplication(settings, settings.labels({ isPrepared: false }));
    expect(prepared.actions).toEqual(actions("invalidateCaches", "rebuildPreparedData"));
    expect(planSettingsApplication(settings.labels({ isPrepared: false }), settings).requiresRendererRecreation, "labels prepared again need their atlases").toBe(true);
  });

  test("a label fallback policy change rebuilds the prepared data", () => {
    const plan = planSettingsApplication(settings, settings.labelSettings({ fallbackPolicy: "localFirst" }));
    expect(plan.changedDomains).toEqual(domains("labels"));
    expect(plan.actions).toEqual(actions("invalidateCaches", "rebuildPreparedData"));
  });

  /** The sample count is baked into every pipeline state, so switching MSAA rebuilds the GPU resources and the renderer. */
  test("a multisample count change recreates the renderer", () => {
    const next = settings.msaa({ isEnabled: true });
    const plan = planSettingsApplication(settings, next);
    expect(plan.changedDomains).toEqual(domains("postProcessing"));
    expect(plan.actions).toEqual(actions("rebuildGPUResources", "recreateRenderer"));
    expect(plan.requiresRendererRecreation).toBe(true);
    expect(next.data.postProcessing.multisampleCount).toBe(4);
    expect(next.msaa({ isEnabled: false }).data.postProcessing.multisampleCount).toBe(1);
  });

  /** The globe switch is a per-frame input of the presentation resolver, so it applies live. */
  test("a globe switch is live applied", () => {
    const plan = planSettingsApplication(settings, settings.globe({ isEnabled: false }));
    expect(plan.changedDomains).toEqual(domains("presentation"));
    expect(plan.actions).toEqual(actions("liveApply"));
    expect(plan.requiresRendererRecreation).toBe(false);
  });

  test("a map style label palette change rebuilds the prepared data", () => {
    const previous = settings.mapStyle(protomapsBasemapMapStyle(daySettings.data.mapStyle.theme));
    const next = settings.mapStyle(
      protomapsBasemapMapStyle(
        applyTheme(daySettings.data.mapStyle.theme, (theme) => {
          theme.labels.town.haloEm = 0.11;
        }),
      ),
    );
    const plan = planSettingsApplication(previous, next);
    expect(plan.changedDomains).toEqual(domains("style"));
    expect(plan.actions).toEqual(actions("invalidateCaches", "rebuildPreparedData"));
    expect(plan.requiresRendererRecreation).toBe(false);
  });

  /** The theme's values drawn at frame time are baked into nothing: a change of them applies live. */
  test("a change of the theme's frame-time values is live applied", () => {
    const next = settings.mapStyle(
      protomapsBasemapMapStyle(
        applyTheme(daySettings.data.mapStyle.theme, (theme) => {
          theme.hillshade.intensity = { 0: 0.5 };
          theme.labelOpacity.pois = { 14: 0.6, 16: 1 };
          theme.layers.trees.palette.trunkColor = [0, 0, 0];
        }),
      ),
    );
    const plan = planSettingsApplication(settings, next);
    expect(plan.changedDomains).toEqual(domains("style"));
    expect(plan.actions).toEqual(actions("liveApply"));
  });

  /** The depth bias of the models is a curve over the zoom whose every stop is kept within its range. */
  test("the model depth bias is kept within its range", () => {
    expect(buildingModelsSettings().depthBias).toEqual(daySettings.data.buildingModels.depthBias);
    expect(buildingModelsSettings({ depthBias: -1 }).depthBias).toEqual(zoomCurve(0));
    expect(buildingModelsSettings({ depthBias: 3 }).depthBias).toEqual(zoomCurve(maximumModelDepthBias));
    expect(buildingModelsSettings({ depthBias: { 12: Number.NaN, 16: 9 } }).depthBias).toEqual(
      zoomCurve({ 12: 0, 16: maximumModelDepthBias }),
    );
    const edited = settings.edit((draft) => {
      draft.buildingModels.depthBias = { 0: 9 };
    });
    expect(edited.data.buildingModels.depthBias).toEqual(zoomCurve(maximumModelDepthBias));
  });

  /** No building stands under a drawn model, so there is nothing to bring it in front of. */
  test("the default model depth bias is none at every zoom", () => {
    const models = buildingModelsSettings();
    for (const zoom of [13, 14.75, 15.5, 18]) expect(modelDepthBias(models, zoom)).toBe(0);
  });

  /** A change of the bias alone applies live. */
  test("a change of the model depth bias alone applies live", () => {
    const plan = planSettingsApplication(settings, settings.buildingModelsSettings({ depthBias: { 14: 0.1, 16: 0 } }));
    expect(plan.changedDomains).toEqual(domains("buildingModels"));
    expect(plan.actions).toEqual(actions("liveApply"));
    expect(plan.requiresRendererRecreation).toBe(false);
  });

  /** The zoom the models draw from is read each frame, as the bias is. */
  test("a change of the models' zoom applies live", () => {
    expect(settings.data.buildingModels.minimumZoom).toBe(12);
    const plan = planSettingsApplication(settings, settings.buildingModelsSettings({ minimumZoom: 14 }));
    expect(plan.changedDomains).toEqual(domains("buildingModels"));
    expect(plan.actions).toEqual(actions("liveApply"));
    expect(plan.requiresRendererRecreation).toBe(false);
  });

  /** The transparent space is a per-frame uniform and a pass-plan flag. */
  test("switching the transparent space applies live", () => {
    const plan = planSettingsApplication(settings, settings.transparentSpace(true));
    expect(plan.changedDomains.has("scene")).toBe(true);
    expect(plan.requiresRendererRecreation).toBe(false);
  });

  /** The raster tiles' draws compile again for the new sampling in place, and the prepared tiles do not depend on it. */
  test("a rasterization change applies live and keeps the caches", () => {
    const plan = planSettingsApplication(settings, settings.tileRasterization({ maximumAnisotropy: 4 }));
    expect(plan.actions).toEqual(actions("liveApply"));
    expect(plan.actions.has("invalidateCaches")).toBe(false);
    expect(plan.actions.has("rebuildPreparedData")).toBe(false);
  });

  test("a ground fog change applies live", () => {
    expect(planSettingsApplication(settings, settings.groundFog({ heightMeters: 40 })).actions).toEqual(actions("liveApply"));
  });

  test("a building extrusion switch in the theme is a heavy change", () => {
    const next = settings.mapStyle(
      protomapsBasemapMapStyle(
        applyTheme(daySettings.data.mapStyle.theme, (theme) => {
          theme.features.buildingExtrusion = false;
        }),
      ),
    );
    const plan = planSettingsApplication(settings, next);
    expect(plan.actions.has("rebuildPreparedData")).toBe(true);
    expect(plan.actions.has("invalidateCaches")).toBe(true);
    expect(plan.requiresRendererRecreation).toBe(false);
  });

  /** The change of palette is read by the frame, and the air applies live with it. */
  test("the night is a style change", () => {
    const toned = (value: ImmersiveMapSettings, buildingTones: boolean) => value.mapStyle(protomapsBasemapMapStyle(withBuildingTones(value.data.mapStyle.theme, buildingTones)));
    const plan = planSettingsApplication(settings, nightSettings);
    expect(plan.changedDomains.has("style")).toBe(true);
    expect(plan.actions, "colours alone: the tiles are the day's").toEqual(actions("liveApply"));
    // The buildings' tones are prepared into the tiles, so the two files hold one value of them.
    const retoned = planSettingsApplication(toned(settings, true), toned(nightSettings, false));
    expect(retoned.actions.has("rebuildPreparedData")).toBe(true);
    expect(retoned.requiresRendererRecreation).toBe(false);
  });

  /** The stars are made again and the pins drawn by a new renderer in place. */
  test("the starfield and the pins apply live", () => {
    const stars = settings.edit((draft) => {
      draft.scene.starfield.starCount = 10;
    });
    expect(planSettingsApplication(settings, stars).actions).toEqual(actions("liveApply"));
    expect(planSettingsApplication(settings, settings.pinSettings({ sizeScale: 2 })).actions).toEqual(actions("liveApply"));
  });

  /** The tile workers and the loader are made again behind the tiles on screen. */
  test("the network, the cache and the parse invalidate the caches", () => {
    expect(planSettingsApplication(settings, settings.tileArchive("https://tiles.example.com/a.pmtiles")).actions).toEqual(actions("invalidateCaches"));
    expect(planSettingsApplication(settings, settings.tileParsing({ maximumConcurrentParses: 2 })).actions).toEqual(
      actions("invalidateCaches", "rebuildPreparedData"),
    );
  });
});
