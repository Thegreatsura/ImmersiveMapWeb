// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { ImmersiveMapSettings } from "../configuration/immersive-map-settings.ts";
import { planSettingsApplication } from "../configuration/settings-application-planner.ts";
import { resolveSettingsRebuild } from "./immersive-map-settings-rebuild.ts";
import { daySettings } from "../testing/day-settings.ts";

const base = daySettings;
const rebuild = (next: ImmersiveMapSettings) => resolveSettingsRebuild(base, next, planSettingsApplication(base, next));

describe("resolveSettingsRebuild", () => {
  it("does nothing for equal settings", () => {
    expect(rebuild(daySettings)).toBe("none");
  });

  it("applies the scene's per-frame groups live", () => {
    expect(rebuild(base.edit((s) => void (s.scene.shadows.isEnabled = !base.scene.shadows.isEnabled)))).toBe("live");
    expect(rebuild(base.edit((s) => void (s.scene.fog.isEnabled = !base.scene.fog.isEnabled)))).toBe("live");
    expect(rebuild(base.edit((s) => void (s.scene.groundFog.isEnabled = !base.scene.groundFog.isEnabled)))).toBe("live");
    expect(rebuild(base.modelLighting({ darkness: 0.4 }))).toBe("live");
  });

  it("applies the debug panel's switch live, where Swift recreates its renderer", () => {
    expect(rebuild(base.debugPanel(true))).toBe("live");
  });

  it("rebuilds the tiles for what the workers read", () => {
    expect(rebuild(base.edit((s) => void (s.tiles.overview.isEnabled = !base.tiles.overview.isEnabled)))).toBe("tiles");
    expect(rebuild(base.edit((s) => void (s.tiles.parsing.maximumConcurrentParses = base.tiles.parsing.maximumConcurrentParses + 1)))).toBe("tiles");
    expect(rebuild(base.edit((s) => void (s.tiles.network.maxConcurrentFetches = base.tiles.network.maxConcurrentFetches + 1)))).toBe("tiles");
    expect(rebuild(base.edit((s) => void (s.labels.isPrepared = false)))).toBe("tiles");
  });

  it("rebuilds the renderer for what it is built with", () => {
    expect(rebuild(base.msaa({ isEnabled: true }))).toBe("renderer");
    const unprepared = base.edit((s) => void (s.labels.isPrepared = false));
    expect(resolveSettingsRebuild(unprepared, base, planSettingsApplication(unprepared, base)), "labels prepared again need their atlases").toBe("renderer");
  });

  it("applies live what the frames read and the map takes in place", () => {
    expect(rebuild(base.edit((s) => void (s.labels.isEnabled = false)))).toBe("live");
    expect(rebuild(base.edit((s) => void (s.labels.base.fadeInSeconds = 1)))).toBe("live");
    expect(rebuild(base.edit((s) => void (s.scene.extrusion.riseSeconds = base.scene.extrusion.riseSeconds + 1)))).toBe("live");
    expect(rebuild(base.edit((s) => void (s.scene.trees.fullDensityZoom = base.scene.trees.fullDensityZoom + 1)))).toBe("live");
    expect(rebuild(base.edit((s) => void (s.scene.starfield.starCount = 10)))).toBe("live");
    expect(rebuild(base.edit((s) => void (s.pins.sizeScale = 2)))).toBe("live");
    expect(rebuild(base.buildingModels(false))).toBe("live");
    expect(rebuild(base.edit((s) => void (s.tiles.rasterization.maximumAnisotropy = 2)))).toBe("live");
  });

  it("keeps the relief's drawing live", () => {
    const shadows = base.edit((s) => void (s.tiles.groundRelief.castsShadows = !base.tiles.groundRelief.castsShadows));
    expect(rebuild(shadows)).toBe("live");
    const surroundings = base.edit((s) => void (s.tiles.groundRelief.surroundings.sampleRadiusMetres = base.tiles.groundRelief.surroundings.sampleRadiusMetres + 100));
    expect(rebuild(surroundings)).toBe("live");
    expect(rebuild(base.edit((s) => void (s.tiles.groundRelief.exaggeration = 2)))).toBe("live");
    expect(rebuild(base.edit((s) => void (s.tiles.groundRelief.isEnabled = !base.tiles.groundRelief.isEnabled)))).toBe("renderer");
  });
});
