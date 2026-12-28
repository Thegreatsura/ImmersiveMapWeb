// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { GeoScreenPlaceMath } from "../geo/geo-screen-place-math.ts";
import { GeoScreenProjectionFrameConstants } from "../geo/geo-screen-projection-math.ts";
import { ImmersiveMapProjection } from "../geo/immersive-map-projection.ts";
import { LayerPickMath } from "../layers/selection/layer-pick-math.ts";
import type { Vec2 } from "../math/vec.ts";
import type { ResolvedPresentationState } from "../presentation/resolved-presentation-state.ts";
import type { ImmersiveMapCameraState } from "./immersive-map-camera-state.ts";
import { RenderCamera } from "./render-camera.ts";
import { RenderCameraPoseResolver } from "./render-camera-pose-resolver.ts";
import { eyeDistanceInRenderUnits } from "./surface-scale-math.ts";

export interface ZoomAnchorInput {
  /** Gesture point in view coordinates (top-left origin, CSS pixels). */
  readonly anchorPoint: Vec2;
  readonly viewportSize: Vec2;
  readonly before: ImmersiveMapCameraState;
  readonly after: ImmersiveMapCameraState;
  readonly resolve: (state: ImmersiveMapCameraState) => ResolvedPresentationState;
  /** 0 zooms into the screen centre, 1 keeps the point under the cursor fixed. */
  readonly anchorFactor: number;
  /** Where the point the camera looks at is drawn from the middle of the view, in CSS pixels, x right and y down (`CameraPadding.centerOffset`). */
  readonly centerOffset?: Vec2;
}

const halfFovTangent = Math.tan(RenderCamera.verticalFovRadians / 2);

export const ZoomAnchorMath = {
  compensatedCenterWorldMercator(input: ZoomAnchorInput): Vec2 {
    const [width, height] = input.viewportSize;
    const { before, after, anchorFactor, anchorPoint, resolve } = input;
    const center = before.centerWorldMercator;
    if (!(width > 0 && height > 0 && anchorFactor > 0) || before.zoom === after.zoom) return center;

    // From the point the camera looks at, the middle moved by the padding, y up.
    const [offsetX, offsetY] = input.centerOffset ?? [0, 0];
    const x = anchorPoint[0] - width / 2 - offsetX;
    const y = height / 2 + offsetY - anchorPoint[1];
    if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0)) return center;

    const start = resolve(before);
    const end = resolve(after);
    let shift: Vec2;
    if (start.screenSpaceProjectionMode === "flat" && end.screenSpaceProjectionMode === "flat") {
      // A zoom can also constrain the pitch or bearing. Intersect both
      // views with the ground and shift the centre by the difference.
      const a = groundOffset(before, start.flatRenderState.renderMapSize, height, x, y);
      const b = groundOffset(after, end.flatRenderState.renderMapSize, height, x, y);
      if (a === null || b === null) return center;
      shift = [a[0] - b[0], a[1] - b[1]];
    } else {
      const target = globeCenter(input, start);
      if (target === undefined) return center;
      const dx = target[0] - center[0];
      shift = [dx - Math.round(dx), target[1] - center[1]];
    }
    return [
      ImmersiveMapProjection.wrapNormalizedWorldX(center[0] + shift[0] * anchorFactor),
      ImmersiveMapProjection.clampNormalizedWorldY(center[1] + shift[1] * anchorFactor),
    ];
  },
} as const;

/** Offset from the camera target in normalized Mercator on the plane. */
function groundOffset(state: ImmersiveMapCameraState, mapSize: number, height: number, x: number, y: number): Vec2 | null {
  // In camera-aligned axes the eye is at (0, -d sin(p), d cos(p)).
  // Intersect the cursor ray with z = 0. At or above the horizon there
  // is no ground to anchor, so leave the zoom centred.
  const cosPitch = Math.cos(state.pitch);
  const rayScale = 2 * halfFovTangent / height;
  const denominator = cosPitch - y * rayScale * Math.sin(state.pitch);
  if (!(denominator > 1e-6)) return null;
  const scale = eyeDistanceInRenderUnits(state.zoom) * rayScale / (mapSize * denominator);
  if (!Number.isFinite(scale)) return null;
  const right = x * cosPitch * scale;
  const forward = y * scale;
  const cos = Math.cos(state.bearing);
  const sin = Math.sin(state.bearing);
  // Rotate by the bearing and flip north to Mercator's south.
  return [right * cos - forward * sin, -right * sin - forward * cos];
}

/**
 * The globe and its unroll change shape with the centre. Solve twice with
 * the renderer's projection: first for the place under the cursor, then
 * for the centre that puts that same place back under it. Rebuild the pose
 * from the gesture state since several wheel events can precede one frame.
 */
function globeCenter(input: ZoomAnchorInput, start: ResolvedPresentationState): Vec2 | undefined {
  const [width, height] = input.viewportSize;
  const pixel: Vec2 = [input.anchorPoint[0], height - input.anchorPoint[1]];
  const camera = new RenderCamera();
  const [offsetX, offsetY] = input.centerOffset ?? [0, 0];
  camera.recalculateProjection(width / height, [(2 * offsetX) / width, (-2 * offsetY) / height]);
  const pose = new RenderCameraPoseResolver();
  function projection(view: ResolvedPresentationState): GeoScreenProjectionFrameConstants {
    pose.requestUpdate();
    pose.updateIfNeeded(camera, view.semanticWorldState.cameraState, view.presentationState.transition);
    return new GeoScreenProjectionFrameConstants(width, height, { matrix: camera.cameraMatrix!, eye: camera.eye }, view);
  }
  const original = projection(start);
  const place = LayerPickMath.place(pixel, input.before.centerWorldMercator, (world) => GeoScreenPlaceMath.project(world, original), 0.001);
  if (place === undefined) return undefined;
  return LayerPickMath.place(pixel, place.world, (centerWorldMercator) => {
    const view = input.resolve({ ...input.after, centerWorldMercator });
    return GeoScreenPlaceMath.project(place.world, projection(view));
  }, 0.001)?.world;
}
