// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// Ported from `ModelTileLightingTests`: how the models of the model tiles
// are lit by the darkness, and the app's handle on it.

import { describe, expect, test } from "vitest";
import type { ModelLight, ModelLightingSettings } from "../../../configuration/model-lighting-settings.ts";
import { ImmersiveMapProjection } from "../../../geo/immersive-map-projection.ts";
import { daySettings, fogSettings, nightSettings } from "../../../testing/day-settings.ts";
import { ModelTileFrameLighting } from "./model-tile-frame-lighting.ts";
import { ModelTileDarkness } from "./model-tile-darkness.ts";
import { ModelTileLightingUniform } from "./model-tile-lighting-uniform.ts";

const day = daySettings.scene.modelLighting;

function uniform(darkness: number, settings: ModelLightingSettings = day): number[][] {
  // Written over another frame's: nothing of it stays.
  const floats = new Float32Array(ModelTileLightingUniform.byteLength / 4).fill(7);
  ModelTileLightingUniform.write(floats, settings, darkness, 16);
  return Array.from({ length: floats.length / 4 }, (_, i) => [...floats.subarray(i * 4, i * 4 + 4)]);
}

/** The codes that burn at a darkness. */
function burning(darkness: number): number[] {
  return uniform(darkness)
    .slice(1)
    .flatMap((light, code) => (light[3]! > 0 ? [code] : []));
}

function expectClose(actual: readonly number[], expected: readonly number[]): void {
  expect(actual.length).toBe(expected.length);
  actual.forEach((value, i) => expect(value).toBeCloseTo(expected[i]!, 6));
}

describe("the models' lighting", () => {
  test("the Web block keeps the shared lighting and adds the live sun, daylight and sky", () => {
    const data = new Float32Array(ModelTileFrameLighting.byteLength / 4).fill(7);
    const offset = ModelTileLightingUniform.byteLength / 4;
    const fog = fogSettings({ skyColor: [0.4, 0.66, 1], horizonColor: { 12: [1, 1, 1], 16: [0.97, 0.96, 0.98] } });
    const scene = { ...daySettings.scene, fog, light: { direction: [0, -3, 4] as const } };
    const flat = { pan: [0, 0] as const, renderMapSize: ImmersiveMapProjection.earthCircumferenceMeters };
    ModelTileFrameLighting.write(data, scene, 0.25, 16, flat);
    expect([...data.slice(0, offset)]).toEqual(uniform(0.25).flat());
    expectClose([...data.slice(offset)], [0, -0.6, 0.8, 0.75, 0.4, 0.66, 1, 1, 0.97, 0.96, 0.98, day.glassReflection]);
    // This slot follows the active style, even after a frame with different reflection.
    ModelTileFrameLighting.write(data, { ...scene, modelLighting: { ...day, glassReflection: 0.375 } }, 0.25, 16, flat);
    expect(data[offset + 11]).toBe(0.375);
    // The app can set darkness without changing the sky or the style.
    ModelTileFrameLighting.write(data, scene, 1, 16, flat);
    expect(data[offset + 3]).toBe(0);
    ModelTileFrameLighting.write(data, { ...scene, light: { direction: [0, 0, 0] } }, 0, 16, flat);
    expect([...data.slice(offset, offset + 4)]).toEqual([0, 0, 0, 1]);
  });

  test("the same storey of a model is shaded at the same height across zooms and latitudes", () => {
    const data = new Float32Array(ModelTileFrameLighting.byteLength / 4);
    const metersPerUnit = ModelTileLightingUniform.byteLength / 4 + 7;
    const pan = ImmersiveMapProjection.flatPan(ImmersiveMapProjection.worldMercator(Math.PI / 3, 0));
    const renderMapSize = ImmersiveMapProjection.earthCircumferenceMeters;
    ModelTileFrameLighting.write(data, daySettings.scene, 0, 15, { pan, renderMapSize });
    expect(60 * data[metersPerUnit]!).toBeCloseTo(30);
    ModelTileFrameLighting.write(data, daySettings.scene, 0, 16, { pan, renderMapSize: renderMapSize * 2 });
    expect(120 * data[metersPerUnit]!).toBeCloseTo(30);
  });

  test("the day leaves the models as they are", () => {
    expect(uniform(0)).toEqual([[1, 1, 1, 0], ...Array.from({ length: 24 }, () => [0, 0, 0, 0])]);
  });

  test("the walls darken evenly to the night's tint", () => {
    expectClose(uniform(0.5)[0]!, [0.6, 0.605, 0.635, 1]);
    expectClose(uniform(1)[0]!, [0.2, 0.21, 0.27, 1]);
    expect(uniform(0.05)[0]![3], "dark a little, and no light burns yet").toBe(0);
  });

  test("the lights switch at their thresholds", () => {
    expect(burning(0.1)).toEqual([]);
    expect(burning(0.11), "a threshold is the first darkness the light burns at").toEqual([0, 4, 6, 10, 12, 15, 17]);
    expect(burning(0.4)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect(burning(0.55), "and the first it is out at").toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16, 17]);
    expect(burning(0.73)).toEqual([0, 1, 2, 3, 4, 5, 7, 8, 10, 14, 15, 17]);
    expect(burning(1)).toEqual([0, 1, 2, 3, 4, 5, 15, 17]);
  });

  test("a light has its own colour or the texture's", () => {
    const lights = uniform(0.4).slice(1);
    expectClose(lights[0]!, [0.54, 0.4212, 0.2592, 1]);
    expect(lights[17], "a sign keeps the colour of its texel").toEqual([1, 1, 1, 2]);
  });

  test("a row past the codes is not read", () => {
    const light: ModelLight = { on: 0, off: null, color: null, brightness: 1 };
    expect(uniform(1, { ...day, lights: Array.from({ length: 30 }, () => light) })).toHaveLength(25);
  });
});

describe("the models' lighting in the settings", () => {
  test("the engine's files part in the darkness alone", () => {
    expect(day.darkness).toBe(0);
    expect(nightSettings.scene.modelLighting).toEqual({ ...day, darkness: 1 });
  });

  test("the darkness is held to its range", () => {
    expect(daySettings.modelLighting({ darkness: 3 }).scene.modelLighting.darkness).toBe(1);
    expect(daySettings.modelLighting({ darkness: -3 }).scene.modelLighting.darkness).toBe(0);
    expect(daySettings.edit((s) => void (s.scene.modelLighting.darkness = 3)).scene.modelLighting.darkness).toBe(1);
    expect(nightSettings.modelLighting({ darkness: Number.NaN }).scene.modelLighting.darkness).toBe(1);
    expect(nightSettings.modelLighting({}).scene.modelLighting.darkness, "omitted is the file's").toBe(1);
  });
});

describe("the app's darkness", () => {
  test("a value is held to the range, and one that is no number is refused", () => {
    const darkness = new ModelTileDarkness(() => undefined);
    expect(darkness.appDarkness).toBeUndefined();
    darkness.setDarkness(1.5);
    expect(darkness.appDarkness).toBe(1);
    darkness.setDarkness(-1);
    expect(darkness.appDarkness).toBe(0);
    darkness.setDarkness(0.4);
    darkness.setDarkness(Number.NaN);
    darkness.setDarkness(Number.POSITIVE_INFINITY);
    expect(darkness.appDarkness).toBe(0.4);
  });

  test("only a change asks for a frame", () => {
    let frames = 0;
    const darkness = new ModelTileDarkness(() => void (frames += 1));
    darkness.setDarkness(0.4);
    darkness.setDarkness(0.4);
    darkness.setDarkness(Number.NaN);
    expect(frames).toBe(1);
    darkness.useStyleDarkness();
    darkness.useStyleDarkness();
    expect(frames).toBe(2);
    expect(darkness.appDarkness).toBeUndefined();
  });
});
