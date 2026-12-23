// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { GlobeCameraPanInertiaMath } from "../../math/globe-camera-pan-inertia-math.ts";
import type { GlobeCameraPanInertiaConfiguration } from "./globe-camera-pan-inertia.ts";

/** One frame of the glide: the zoom levels it adds, negative for a pinch that closed, and whether it carries on. */
export interface PinchZoomInertiaStep {
  readonly zoomDelta: number;
  readonly isActive: boolean;
}

/** The glide under way. */
interface Glide {
  /** How fast the fingers part now, in CSS pixels per second, never negative. */
  spreadSpeed: number;
  /** How far apart the fingers are taken to be now, in CSS pixels. */
  fingerDistance: number;
  /** 1 for a pinch that opened, -1 for one that closed. */
  readonly direction: number;
  lastTickTime: number;
}

/**
 * The zoom a pinch leaves behind as the fingers lift, a port of the Swift
 * `PinchZoomInertia`: the map goes on zooming and slows to a stop, as it
 * glides on after a drag.
 *
 * The fingers are taken to glide on apart at the speed they had, slowing by
 * the half-life of the pan's inertia, and the map zooms as that glide spreads
 * them: by the logarithm of how many times further apart they get. A pinch
 * that closed zooms out by as much. So the same settings (`globePanInertia*`)
 * say when a lift is fast enough, how long the glide lasts and where it
 * stops, for the drag and the pinch alike.
 */
export class PinchZoomInertia {
  private glide: Glide | null = null;

  constructor(private configuration: GlobeCameraPanInertiaConfiguration) {}

  get active(): boolean {
    return this.glide !== null;
  }

  updateConfiguration(configuration: GlobeCameraPanInertiaConfiguration): boolean {
    this.configuration = configuration;
    if (!configuration.isEnabled) {
      this.cancel();
    }
    return this.active;
  }

  /**
   * The fingers lifted `fingerDistance` CSS pixels apart, parting at
   * `spreadVelocity` pixels per second (closing when negative). False when
   * that is too slow or the inertia is off.
   */
  start(spreadVelocity: number, fingerDistance: number, currentTime: number): boolean {
    const speed = Math.abs(spreadVelocity);
    const { isEnabled, activationVelocity, maximumInitialVelocity } = this.configuration;
    if (!isEnabled || !Number.isFinite(speed) || !Number.isFinite(fingerDistance) || !(fingerDistance > 0) || !(speed >= activationVelocity)) {
      this.cancel();
      return false;
    }
    this.glide = {
      spreadSpeed: maximumInitialVelocity > 0 ? Math.min(speed, maximumInitialVelocity) : speed,
      fingerDistance,
      direction: spreadVelocity < 0 ? -1 : 1,
      lastTickTime: currentTime,
    };
    return true;
  }

  advance(currentTime: number): PinchZoomInertiaStep {
    const glide = this.glide;
    if (glide === null) {
      return { zoomDelta: 0, isActive: false };
    }
    const deltaTime = GlobeCameraPanInertiaMath.clampedDeltaTime(currentTime - glide.lastTickTime);
    glide.lastTickTime = currentTime;
    if (!(deltaTime > 0)) {
      return { zoomDelta: 0, isActive: true };
    }
    const spread = glide.fingerDistance + glide.spreadSpeed * deltaTime;
    const zoomDelta = glide.direction * Math.log2(spread / glide.fingerDistance);
    glide.fingerDistance = spread;
    glide.spreadSpeed = GlobeCameraPanInertiaMath.decayedVelocity([glide.spreadSpeed, 0], deltaTime, this.configuration.halfLife)[0];
    if (glide.spreadSpeed <= this.configuration.stopVelocity) {
      this.cancel();
    }
    return { zoomDelta, isActive: this.active };
  }

  cancel(): void {
    this.glide = null;
  }
}
