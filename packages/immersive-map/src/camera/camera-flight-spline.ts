// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import type { CameraSettings } from "../configuration/camera-settings.ts";
import { CameraFlightMath } from "../math/camera-flight-math.ts";
import { CameraBearingConstraintResolver } from "./camera-constraint-resolver.ts";
import { validWaypoints, type CameraFlightOptions } from "./immersive-map-camera-position.ts";
import { ImmersiveMapCameraState } from "./immersive-map-camera-state.ts";

interface Knot {
  readonly time: number;
  /** Mercator x and y, bearing, pitch and zoom. */
  readonly value: number[];
  readonly rate: number[];
}

/** Cubic Hermite segments with a shared velocity per waypoint, in seconds. */
export class CameraFlightSpline {
  private constructor(private readonly knots: Knot[]) {}

  static make(start: ImmersiveMapCameraState, target: ImmersiveMapCameraState, options: CameraFlightOptions, settings: CameraSettings): CameraFlightSpline | null {
    const points = validWaypoints(options);
    if (!points.length) return null;
    const knots: Knot[] = [];
    let previous = start;
    let x = start.centerWorldMercator[0];
    let bearing = start.bearing;
    function append(time: number, state: ImmersiveMapCameraState): void {
      x += CameraFlightMath.shortestWrappedWorldDelta(previous.centerWorldMercator[0], state.centerWorldMercator[0]);
      bearing += CameraFlightMath.shortestBearingDelta(previous.bearing, state.bearing);
      knots.push({ time, value: [x, state.centerWorldMercator[1], bearing, state.pitch, state.zoom], rate: [0, 0, 0, 0, 0] });
      previous = state;
    }
    append(0, start);
    for (const point of points) append(point.at, ImmersiveMapCameraState.fromPosition(point.position, settings));
    append(options.duration, target);
    for (let i = 1; i < knots.length - 1; ++i) {
      const a = knots[i - 1]!, b = knots[i]!, c = knots[i + 1]!;
      const left = (j: number) => (b.value[j]! - a.value[j]!) / (b.time - a.time);
      const right = (j: number) => (c.value[j]! - b.value[j]!) / (c.time - b.time);
      // Bisect the turn, limiting the tangent by the speeds of both legs.
      const u = Math.hypot(left(0), left(1)), v = Math.hypot(right(0), right(1));
      if (u > 0 && v > 0) {
        for (let j = 0; j < 2; ++j) b.rate[j] = (left(j) / u + right(j) / v) / (1 / u + 1 / v);
      }
      // Only the component that reverses or holds comes to rest.
      for (let j = 2; j < 5; ++j) {
        if (left(j) * right(j) > 0) b.rate[j] = 2 / (1 / left(j) + 1 / right(j));
      }
    }
    return new CameraFlightSpline(knots);
  }

  stateAt(time: number): ImmersiveMapCameraState {
    let low = 0, high = this.knots.length - 1;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (this.knots[mid]!.time <= time) low = mid;
      else high = mid;
    }
    const a = this.knots[low]!, b = this.knots[high]!;
    const duration = b.time - a.time;
    const t = Math.min(1, Math.max(0, (time - a.time) / duration));
    const blend = t * t * (3 - 2 * t);
    const outgoing = duration * t * (1 - t) * (1 - t);
    const incoming = -duration * t * t * (1 - t);
    const sample = (j: number) => a.value[j]! + (b.value[j]! - a.value[j]!) * blend + a.rate[j]! * outgoing + b.rate[j]! * incoming;
    return ImmersiveMapCameraState.make([sample(0), sample(1)], sample(4), CameraBearingConstraintResolver.normalized(sample(2)), sample(3));
  }
}
