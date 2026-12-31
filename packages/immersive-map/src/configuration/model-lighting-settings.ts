// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import type { Rgb } from "./color.ts";
import type { RgbCurve } from "./zoom-curve.ts";

/** The codes a model's texture can name, and so the most lights that are read. A row past them has no code. */
export const maximumModelLightCount = 24;

/**
 * A light of the models' windows or signs (`ModelLightingSettings`). It
 * burns at its full brightness from `on` to `off`, with no fade at either
 * end, and neither a shadow nor the night's tint darkens it. The ground fog
 * veils it.
 */
export interface ModelLight {
  /** The darkness the light switches on at, itself included. */
  readonly on: number;
  /** The darkness the light switches off at, itself included. Null for a light that burns to the end of the night. */
  readonly off: number | null;
  /** The light's colour, RGB in `0...1`. Null for the texture's own colour, as a sign has. */
  readonly color: Rgb | null;
  /** What the light's colour is multiplied by. */
  readonly brightness: number;
}

/**
 * The evening and the night of the models of the model tiles
 * (`BuildingModelsSettings`): their walls darken evenly with `darkness`, and
 * the lights in their windows and signs switch on and off at thresholds of
 * it. Only those models: the extruded buildings, the ground, the roads and
 * the app's own scene models take the colours of the style and do not
 * follow it, so a map that turns to night changes its style as well.
 * Applies live, with nothing loaded or prepared again.
 */
export interface ModelLightingSettings {
  /**
   * How dark it is, 0 for the day and 1 for the night, the evening about
   * 0.4. A value outside the range is held to it. 0 in the day's file and 1
   * in the night's. To change it while the map runs, call
   * `ImmersiveMap.setDarkness`, whose value holds over this one.
   */
  readonly darkness: number;
  /**
   * What a model's colour is multiplied by at `darkness` 1, RGB in `0...1`.
   * At 0 the colour is the texture's own, and between the two the factor
   * runs evenly. A window that is lit does not take it. Lower it for a
   * blacker night, raise it to keep the models readable.
   */
  readonly nightTint: RgbCurve;
  /**
   * The lights the models' textures name by their place here, the first for
   * the code 0. A code with no row never lights, and at most
   * `maximumModelLightCount` rows are read.
   */
  readonly lights: readonly ModelLight[];
  /**
   * How much of the sky the glass of a curtain wall reflects by day,
   * `0...1`: a gradient from the horizon's colour to the sky's
   * (`FogSettings`), most at grazing angles, and the sun's glint. At 0 the
   * glass is its own colour alone. It fades with the darkness. 1 in the
   * day's file.
   */
  readonly glassReflection: number;
}

/** A darkness held to `0...1`, `undefined` for one that is not a finite number. */
export function clampedModelDarkness(darkness: number): number | undefined {
  return Number.isFinite(darkness) ? Math.min(Math.max(darkness, 0), 1) : undefined;
}

/** Whether the light burns at a darkness. */
export function isModelLightLit(light: ModelLight, darkness: number): boolean {
  return darkness >= light.on && (light.off === null || darkness < light.off);
}
