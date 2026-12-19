// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { closedRange } from "../../math/closed-range.ts";
import { clampedModelDepthBias, hasModelTiles, maximumModelDepthBias } from "../../configuration/model-archive-settings.ts";
import type { ModelArchiveSettings } from "../../configuration/model-archive-settings.ts";
import { zoomCurveValue } from "../../configuration/zoom-curve.ts";
import type { ImmersiveMapZoomCurve } from "../../configuration/zoom-curve.ts";
import { formatFixed } from "./debug-overlay-geometry.ts";
import { DebugOverlayZoomCurveAxes } from "./debug-overlay-zoom-curve-editing.ts";

const depthBiasAxes = DebugOverlayZoomCurveAxes.of(closedRange(0, 22), closedRange(0, maximumModelDepthBias));

/**
 * The 3D buildings tab's graph axes and titles (the Swift
 * `DebugOverlayModelArchiveSettingsPlanner`). The panel edits the depth bias
 * of the buildings' models from the model tiles
 * (`ModelArchiveSettings.depthBias`) live, on a graph over the zoom like the
 * air's, and how dark it is for them (`ModelLightingSettings.darkness`) on
 * a slider. Nothing else has either. A map without model tiles shows
 * `absentTitle`.
 */
export const DebugOverlayModelArchiveSettingsPlanner = {
  /** The bias over the zoom, zero to the setting's own ceiling. */
  depthBiasAxes,
  groupTitle: "3D building models",
  absentTitle: "No model tiles on this map",
  /** The day to the night. */
  darknessRange: closedRange(0, 1),

  darknessTitle(darkness: number): string {
    return `Darkness ${formatFixed(darkness, 2)}`;
  },

  depthBiasTitle(depthBias: ImmersiveMapZoomCurve, cameraZoom: number): string {
    return DebugOverlayModelArchiveSettingsPlanner.depthBiasText(zoomCurveValue(depthBias, cameraZoom));
  },

  depthBiasText(depthBias: number): string {
    return `Depth bias ${formatFixed(depthBias, 3)}`;
  },

  /** The bias the panel shows: the settings', `undefined` on a map without one. */
  depthBias(archive: ModelArchiveSettings): ImmersiveMapZoomCurve | undefined {
    return hasModelTiles(archive) ? archive.depthBias : undefined;
  },

  /** The curve the graph draws: the settings' bias, faintly on a map without model tiles (the graph then disabled). */
  displayedDepthBias(archive: ModelArchiveSettings): ImmersiveMapZoomCurve {
    return archive.depthBias;
  },

  /** The graph's edited curve, held under the ceiling as the settings hold it. */
  edited(curve: ImmersiveMapZoomCurve): ImmersiveMapZoomCurve {
    return clampedModelDepthBias(curve);
  },
} as const;
