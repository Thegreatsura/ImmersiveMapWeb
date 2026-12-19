// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { isModelLightLit, maximumModelLightCount, type ModelLightingSettings } from "../../../configuration/model-lighting-settings.ts";
import { colorCurveValue } from "../../../configuration/zoom-curve.ts";

/** What a light's `w` says of it. */
export const ModelTileLightState = {
  /** It does not burn: the texel is a wall. */
  unlit: 0,
  /** It burns in the colour of `xyz`. */
  ownColor: 1,
  /** It burns in the texture's colour, multiplied by `xyz`. */
  textureColor: 2,
} as const;

/**
 * What the models of the model tiles are lit by in a frame, the CPU side of
 * `ModelTileLighting` in model-tile.wgsl and a port of the Swift
 * `ModelTileLightingUniform`: the walls' factor in `xyz` with, in `w`,
 * whether any light burns, then a `vec4f` a code. Which lights burn is
 * decided here, once a frame and in 64 bits, so the shader only looks its
 * texel's code up.
 */
export const ModelTileLightingUniform = {
  /** The walls' `vec4f` and one a code. */
  byteLength: 16 * (1 + maximumModelLightCount),

  /**
   * Writes the uniform into `target`, `byteLength` long. `darkness` is the
   * frame's, the app's or the style's, and `zoom` the camera's.
   */
  write(target: Float32Array, settings: ModelLightingSettings, darkness: number, zoom: number): void {
    target.fill(0);
    const tint = colorCurveValue(settings.nightTint, zoom);
    // Exactly one at darkness 0, so the day is the texture's colour.
    for (let channel = 0; channel < 3; channel++) target[channel] = 1 + (tint[channel]! - 1) * darkness;
    const count = Math.min(settings.lights.length, maximumModelLightCount);
    for (let code = 0; code < count; code++) {
      const light = settings.lights[code]!;
      if (!isModelLightLit(light, darkness)) continue;
      const offset = 4 * (1 + code);
      for (let channel = 0; channel < 3; channel++) target[offset + channel] = (light.color?.[channel] ?? 1) * light.brightness;
      target[offset + 3] = light.color === null ? ModelTileLightState.textureColor : ModelTileLightState.ownColor;
      target[3] = 1;
    }
  },
} as const;
