// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { expect, test } from "vitest";
import { CameraPadding } from "../configuration/camera-settings.ts";
import { mat4TransformVec4 } from "../math/matrix.ts";
import { daySettings } from "../testing/day-settings.ts";
import { CameraFlightAnimator } from "./camera-flight-animator.ts";
import { FrameCameraStateResolver } from "./frame-camera-state-resolver.ts";
import { ImmersiveMapCameraState } from "./immersive-map-camera-state.ts";

/** Where a frame draws the point the camera looks at, the render world's origin, in points from the view's top left. */
function drawnCenter(resolver: FrameCameraStateResolver, width: number, height: number, pixelsPerPoint: number): [number, number] {
  const frame = resolver.makeFrameState(width * pixelsPerPoint, height * pixelsPerPoint, 1, pixelsPerPoint)!;
  const clip = mat4TransformVec4(frame.cameraMatrices.projectionView, [0, 0, 0, 1]);
  return [((clip[0] / clip[3] + 1) / 2) * width, ((1 - clip[1] / clip[3]) / 2) * height];
}

test("the point the camera looks at is drawn in the middle of what the padding leaves", () => {
  const resolver = new FrameCameraStateResolver(daySettings.data);
  resolver.setCameraState(ImmersiveMapCameraState.make([0.52, 0.36], 15, 0.7, 0.6));
  const plain = drawnCenter(resolver, 400, 800, 2);
  expect(plain[0]).toBeCloseTo(200, 6);
  expect(plain[1]).toBeCloseTo(400, 6);

  resolver.setCameraPadding({ top: 0, left: 60, bottom: 300, right: 0 });
  const padded = drawnCenter(resolver, 400, 800, 2);
  expect(padded[0]).toBeCloseTo(230, 6);
  expect(padded[1]).toBeCloseTo(250, 6);

  resolver.setCameraPadding(CameraPadding.zero);
  expect(drawnCenter(resolver, 400, 800, 2)[1]).toBeCloseTo(400, 6);
});

test("a flight carries the padding by its own easing, and one of the padding alone is a flight", () => {
  const animator = new CameraFlightAnimator();
  const state = ImmersiveMapCameraState.make([0.3, 0.4], 9, 0, 0);
  expect(animator.start(state, state, 1, "mercatorShortestPath", "direct", 0)).toBe(false);
  expect(animator.start(state, state, 1, "mercatorShortestPath", "direct", 0, null, CameraPadding.zero, { ...CameraPadding.zero, bottom: 300 })).toBe(true);
  const middle = animator.advance(0.5)!;
  expect(middle.padding.bottom).toBeCloseTo(150, 9);
  expect(middle.cameraState.zoom).toBe(9);
  expect(animator.advance(1)).toMatchObject({ didFinish: true, padding: { bottom: 300 } });
});
