// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { clampedModelDarkness } from "../../../configuration/model-lighting-settings.ts";

/** The one seam between the models' lighting and whoever holds the app's darkness, the map. The frame reads it once. */
export interface ModelTileDarknessSource {
  /** The darkness the app set over the style's, `undefined` for the style's own (`ModelLightingSettings.darkness`). */
  readonly appDarkness: number | undefined;
}

/**
 * The darkness the app set for the models (`ImmersiveMap.setDarkness`), the
 * map's side of it: the Swift `ImmersiveMapDarknessController` and its
 * runtime. The map keeps it across its renderers and through a change of
 * the settings, and is asked for a frame when the value is another.
 */
export class ModelTileDarkness implements ModelTileDarknessSource {
  private value: number | undefined;

  constructor(private readonly requestFrame: () => void) {}

  get appDarkness(): number | undefined {
    return this.value;
  }

  /** Sets the darkness over the style's, held to `0...1`. One that is not a finite number is refused. */
  setDarkness(darkness: number): void {
    const clamped = clampedModelDarkness(darkness);
    if (clamped !== undefined) this.take(clamped);
  }

  /** Gives the darkness back to the style. */
  useStyleDarkness(): void {
    this.take(undefined);
  }

  private take(value: number | undefined): void {
    if (this.value === value) return;
    this.value = value;
    this.requestFrame();
  }
}
