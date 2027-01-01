// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { describe, expect, test } from "vitest";
import { daySettings, nightSettings } from "../testing/day-settings.ts";
import { buildingTileSource } from "./building-tiles-settings.ts";
import { ImmersiveMapSettings } from "./immersive-map-settings.ts";
import { planSettingsApplication } from "./settings-application-planner.ts";

const template = "https://tiles.example.com/{z}/{x}/{y}.mvt";
const source = (settings: ImmersiveMapSettings) => buildingTileSource(settings.data.buildingTiles);

describe("the building tiles' settings", () => {
  test("the style files name a source, in front of which no model stands by a bias", () => {
    for (const settings of [daySettings, nightSettings]) {
      expect(source(settings)).toMatchObject({ tileURLTemplate: expect.stringContaining("{z}/{x}/{y}") });
      expect(settings.data.scene.extrusion.buildingsMinimumZoom).toBe(11);
      expect(settings.data.buildingModels.minimumZoom).toBe(11);
    }
  });

  test("one source replaces the other, and null is none", () => {
    const archived = daySettings.buildingTiles({ archiveURL: "/b.pmtiles" }, { "X-Key": "1" });
    expect(source(archived)).toEqual({ archiveURL: "/b.pmtiles" });
    expect(archived.data.buildingTiles.requestHeaders).toEqual({ "X-Key": "1" });
    const addressed = archived.buildingTiles({ tileURLTemplate: template });
    expect(source(addressed)).toEqual({ tileURLTemplate: template });
    expect(addressed.data.buildingTiles.requestHeaders).toEqual({});
    expect(source(addressed.buildingTiles(null))).toBeNull();
  });

  test("the budgets hold whichever source is named", () => {
    const settings = daySettings.buildingTilesSettings({ memoryBudgetInBytes: 5, diskCacheSizeInBytes: 6 }).buildingTiles({ tileURLTemplate: template });
    expect(settings.data.buildingTiles).toMatchObject({ memoryBudgetInBytes: 5, diskCacheSizeInBytes: 6, tileURLTemplate: template });
  });

  test("the limits of the houses' parts come from the style file, and are set one by one", () => {
    const { partLimits } = daySettings.data.buildingTiles;
    expect(partLimits).toEqual({ tileTriangles: 150000, tilePlacements: 32768, tileShapes: 512, tileBytes: 4194304, frameTriangles: 320000, framePlacements: 65536, frameDrawCalls: 1024 });
    expect(nightSettings.data.buildingTiles.partLimits).toEqual(partLimits);
    const lowered = daySettings.modelPartLimits({ frameTriangles: 1000, tileShapes: -4 });
    expect(lowered.data.buildingTiles.partLimits).toEqual({ ...partLimits, frameTriangles: 1000, tileShapes: 0 });
    expect(lowered.data.buildingTiles, "the rest of the group stays").toMatchObject({ memoryBudgetInBytes: daySettings.data.buildingTiles.memoryBudgetInBytes, tileURLTemplate: daySettings.data.buildingTiles.tileURLTemplate });
    expect(daySettings.modelPartLimits({ frameTriangles: Number.NaN }).data.buildingTiles.partLimits, "what is no number is left").toEqual(partLimits);
    expect(lowered.buildingTiles({ tileURLTemplate: template }).data.buildingTiles.partLimits, "whichever source is named").toEqual(lowered.data.buildingTiles.partLimits);
  });

  test("other limits of the parts apply to the open map", () => {
    const plan = planSettingsApplication(daySettings, daySettings.modelPartLimits({ frameDrawCalls: 512 }));
    expect([...plan.changedDomains]).toEqual(["buildingTiles"]);
    expect([...plan.actions]).toEqual(["liveApply"]);
    expect(planSettingsApplication(daySettings, daySettings.modelPartLimits({})).changedDomains.size).toBe(0);
  });

  test("another source applies to the open map, and buildings or none prepares the map's tiles again", () => {
    const plan = planSettingsApplication(daySettings, daySettings.buildingTiles({ tileURLTemplate: template }));
    expect([...plan.changedDomains]).toEqual(["buildingTiles"]);
    expect([...plan.actions]).toEqual(["liveApply"]);
    for (const [from, to] of [[daySettings, daySettings.buildingTiles(null)], [daySettings.buildingTiles(null), daySettings]] as const) {
      const other = planSettingsApplication(from, to);
      expect(other.requiresRendererRecreation).toBe(false);
      expect([...other.actions]).toEqual(["invalidateCaches", "rebuildPreparedData"]);
    }
  });
});
