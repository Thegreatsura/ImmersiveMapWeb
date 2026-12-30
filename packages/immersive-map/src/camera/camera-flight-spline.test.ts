// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { expect, test } from "vitest";
import { CameraPadding } from "../configuration/camera-settings.ts";
import { daySettings } from "../testing/day-settings.ts";
import { CameraFlightAnimator } from "./camera-flight-animator.ts";
import { CameraFlightSpline } from "./camera-flight-spline.ts";
import { CameraFlightOptions, ImmersiveMapCameraPosition } from "./immersive-map-camera-position.ts";
import { ImmersiveMapCameraState } from "./immersive-map-camera-state.ts";

const position = ImmersiveMapCameraPosition.make;
const settings = daySettings.data.camera;
const state = (p: ImmersiveMapCameraPosition) => ImmersiveMapCameraState.fromPosition(p, settings);

test("a right angle at an uneven time carries velocity across the waypoint", () => {
  const start = state(position(0, 0, 9, -0.2));
  const corner = position(0, 1, 10, 0, 0.1);
  const end = state(position(3, 1, 13, 0.6, 0.4));
  const options = CameraFlightOptions.passingThrough(4, [{ at: 1, position: corner }]);
  const animator = new CameraFlightAnimator();
  const spline = CameraFlightSpline.make(start, end, options, settings);
  expect(animator.start(start, end, 4, "mercatorShortestPath", options.altitudeStyle, 100, spline)).toBe(true);
  const dt = 0.001;
  const a = animator.advance(101 - dt)!.cameraState;
  const b = animator.advance(101)!.cameraState;
  const c = animator.advance(101 + dt)!.cameraState;
  expect(b).toEqual(state(corner));
  for (const [before, at, after, speed] of [
    [a.zoom, b.zoom, c.zoom, 1],
    [a.pitch, b.pitch, c.pitch, 0.1],
    [a.bearing, b.bearing, c.bearing, 0.2],
  ] as const) {
    expect((at - before) / dt).toBeCloseTo(speed, 2);
    expect((after - at) / dt).toBeCloseTo(speed, 2);
  }
  for (const j of [0, 1] as const) {
    const incoming = (b.centerWorldMercator[j] - a.centerWorldMercator[j]) / dt;
    const outgoing = (c.centerWorldMercator[j] - b.centerWorldMercator[j]) / dt;
    expect(Math.abs(incoming)).toBeGreaterThan(0.001);
    expect(Math.abs(incoming - outgoing)).toBeLessThan(1e-5);
  }
  expect(animator.advance(104.1)).toEqual({ cameraState: end, padding: CameraPadding.zero, didFinish: true });
  expect(animator.isActive).toBe(false);
});

test("invalid keys are skipped and the curve crosses the date line without zoom overshoot", () => {
  const middle = { at: 2, position: position(0, -180, 14) };
  const options = CameraFlightOptions.passingThrough(4, [
    { ...middle, at: 0 }, middle, middle, { ...middle, at: 1 }, { ...middle, at: NaN },
    { at: 3, position: position(NaN, 3, 4) }, { ...middle, at: 4 },
  ]);
  expect(options.waypoints).toEqual([middle]);
  const spline = CameraFlightSpline.make(state(position(0, 178, 10, -0.3)), state(position(0, -178, 8, 0.3)), options, settings)!;
  for (let i = 0; i <= 240; ++i) {
    const p = ImmersiveMapCameraState.cameraPosition(spline.stateAt(i / 60));
    expect(Math.abs(p.longitudeDegrees)).toBeGreaterThan(177.999);
    expect(Math.abs(p.bearing)).toBeLessThan(0.301);
    expect(p.zoom).toBeGreaterThanOrEqual(8);
    expect(p.zoom).toBeLessThanOrEqual(14);
  }
});
