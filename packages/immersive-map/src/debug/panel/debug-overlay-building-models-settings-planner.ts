// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { closedRange } from "../../math/closed-range.ts";
import { clampedModelDepthBias, maximumModelDepthBias } from "../../configuration/building-models-settings.ts";
import type { BuildingModelsSettings } from "../../configuration/building-models-settings.ts";
import { zoomCurveValue } from "../../configuration/zoom-curve.ts";
import type { ImmersiveMapZoomCurve } from "../../configuration/zoom-curve.ts";
import { formatFixed } from "./debug-overlay-geometry.ts";
import { DebugOverlayZoomCurveAxes } from "./debug-overlay-zoom-curve-editing.ts";

const depthBiasAxes = DebugOverlayZoomCurveAxes.of(closedRange(0, 22), closedRange(0, maximumModelDepthBias));

/**
 * The 3D buildings tab's graph axes and titles (the Swift
 * `DebugOverlayBuildingModelsSettingsPlanner`). The panel edits the depth bias
 * of the buildings' models from the model tiles
 * (`BuildingModelsSettings.depthBias`) live, on a graph over the zoom like the
 * air's, and how dark it is for them (`ModelLightingSettings.darkness`) on
 * a slider. Nothing else has either. A map with the models off
 * shows `absentTitle`.
 */
export const DebugOverlayBuildingModelsSettingsPlanner = {
  /** The bias over the zoom, zero to the setting's own ceiling. */
  depthBiasAxes,
  groupTitle: "3D building models",
  absentTitle: "No building models on this map",
  /** The day to the night. */
  darknessRange: closedRange(0, 1),

  darknessTitle(darkness: number): string {
    return `Darkness ${formatFixed(darkness, 2)}`;
  },

  depthBiasTitle(depthBias: ImmersiveMapZoomCurve, cameraZoom: number): string {
    return DebugOverlayBuildingModelsSettingsPlanner.depthBiasText(zoomCurveValue(depthBias, cameraZoom));
  },

  depthBiasText(depthBias: number): string {
    return `Depth bias ${formatFixed(depthBias, 3)}`;
  },

  /** The bias the panel shows: the settings', `undefined` on a map without one. */
  depthBias(models: BuildingModelsSettings): ImmersiveMapZoomCurve | undefined {
    return models.isEnabled ? models.depthBias : undefined;
  },

  /** The curve the graph draws: the settings' bias, faintly on a map with the models off (the graph then disabled). */
  displayedDepthBias(models: BuildingModelsSettings): ImmersiveMapZoomCurve {
    return models.depthBias;
  },

  /** The graph's edited curve, held under the ceiling as the settings hold it. */
  edited(curve: ImmersiveMapZoomCurve): ImmersiveMapZoomCurve {
    return clampedModelDepthBias(curve);
  },
} as const;
