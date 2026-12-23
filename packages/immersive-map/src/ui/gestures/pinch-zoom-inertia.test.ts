// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { describe, expect, test } from "vitest";
import { GlobeCameraPanInertiaConfiguration } from "./globe-camera-pan-inertia.ts";
import { PinchZoomInertia } from "./pinch-zoom-inertia.ts";

const configuration = (isEnabled = true): GlobeCameraPanInertiaConfiguration => new GlobeCameraPanInertiaConfiguration(isEnabled, 0.28, 450, 60, 7000);

/** The zoom of a whole glide, in frames of a sixtieth. */
function whole(spreadVelocity: number): number {
  const inertia = new PinchZoomInertia(configuration());
  expect(inertia.start(spreadVelocity, 200, 0)).toBe(true);
  let zoom = 0;
  let frame = 0;
  while (inertia.active && frame < 600) zoom += inertia.advance(++frame / 60).zoomDelta;
  expect(inertia.active).toBe(false);
  return zoom;
}

describe("PinchZoomInertia", () => {
  test("a fast lift zooms on, and a closing one zooms out by as much", () => {
    expect(whole(1000)).toBeGreaterThan(0.5);
    expect(whole(-1000)).toBeCloseTo(-whole(1000), 10);
    expect(whole(2000)).toBeGreaterThan(whole(1000));
  });

  test("a step is the fingers' glide, a long gap capped", () => {
    const inertia = new PinchZoomInertia(configuration());
    inertia.start(1000, 200, 0);
    expect(inertia.advance(0.02).zoomDelta).toBeCloseTo(Math.log2(220 / 200), 10);
    inertia.start(1000, 200, 0);
    expect(inertia.advance(5).zoomDelta).toBeCloseTo(Math.log2(250 / 200), 10);
  });

  test("a slow lift, no distance or the inertia off starts nothing", () => {
    const inertia = new PinchZoomInertia(configuration());
    expect(inertia.start(300, 200, 0)).toBe(false);
    expect(inertia.start(1000, 0, 0)).toBe(false);
    expect(inertia.start(1000, 200, 0)).toBe(true);
    expect(inertia.updateConfiguration(configuration(false))).toBe(false);
    expect(inertia.start(1000, 200, 0)).toBe(false);
  });
});
