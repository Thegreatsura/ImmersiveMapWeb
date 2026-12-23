// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The zoom a pinch asks for, in levels: the logarithm of the scale, which at a
 * factor of 1 keeps the ground under the fingers, boosted by the pinch's speed
 * in the same direction.
 */
export const PinchZoomMath = {
  zoomDelta(scale: number, velocity: number, pinchZoomFactor: number, pinchZoomVelocityFactor: number, pinchZoomVelocityLimit: number): number {
    const levels = scale > 0 ? Math.log2(scale) : Number.NaN;
    if (
      !Number.isFinite(levels) ||
      !Number.isFinite(velocity) ||
      !Number.isFinite(pinchZoomFactor) ||
      !Number.isFinite(pinchZoomVelocityFactor) ||
      !Number.isFinite(pinchZoomVelocityLimit)
    ) {
      return 0;
    }

    let alignedVelocityMagnitude: number;
    if (levels === 0 || levels * velocity <= 0) {
      alignedVelocityMagnitude = 0;
    } else {
      alignedVelocityMagnitude = Math.min(Math.abs(velocity), Math.max(0, pinchZoomVelocityLimit));
    }

    const boost = 1.0 + alignedVelocityMagnitude * Math.max(0, pinchZoomVelocityFactor);
    return levels * pinchZoomFactor * boost;
  },
} as const;
