// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import type { Mat4 } from "../math/matrix.ts";
import type { Vec2, Vec3 } from "../math/vec.ts";

/**
 * The ground shade (`ShadowSettings.groundShadeStrength`): the flat ground
 * darkens next to what stands on it, whatever the sun does. The casters
 * around the camera, the buildings and the models, are drawn once from
 * straight above into a depth map of their roofs, the heights, and the
 * ground's mask reads their coverage at three scales from the pyramid
 * built by GroundShadeFilter (ground-shadow-mask.wgsl).
 *
 * The window is a square of the plane around the place the camera looks at,
 * its side a power of two of the map's size and its middle on a grid of the
 * map, so while the camera pans within a step and keeps its height the
 * heights drawn stay right, and a frame draws them again only when the
 * window moved or a caster came, went or rose.
 */
export const GroundShade = {
  /** The height a depth of 0 stands for, in metres: no caster is taller. */
  topMeters: 3000,
  /** How far under the plane a depth of 1 lies, in metres. */
  floorMeters: 8,
  /** The window's half side in distances from the eye to the place it looks at, before the rounding up to a power of two. */
  halfInEyeDistances: 1.5,
  /** The steps of the window's half its middle moves by. */
  stepsInHalf: 8,
  /** At a city zoom, retain a visible band at the wall and a softer one across the street. */
  contactInEyeDistances: 0.003,
  nearInEyeDistances: 0.004,
  wideInEyeDistances: 0.009,

  /**
   * The frame's window: `undefined` without a strength, a camera or a
   * reach.
   */
  window(input: {
    readonly strength: number;
    readonly reachMeters: number;
    /** The weights of the band at the wall, the close one and the wide one. */
    readonly weights: Vec3;
    readonly cameraEye: Vec3;
    readonly flatRenderPan: Vec2;
    readonly renderMapSize: number;
    readonly unitsPerMeter: number;
    readonly resolution: number;
  }): GroundShadeWindow | undefined {
    const { strength, reachMeters, weights, cameraEye, flatRenderPan, renderMapSize, unitsPerMeter, resolution } = input;
    const eyeDistance = Math.hypot(cameraEye[0], cameraEye[1], cameraEye[2]);
    const halfMapSize = renderMapSize * 0.5;
    if (!(strength > 0) || !(reachMeters > 0) || !(eyeDistance > 0) || !(halfMapSize > 0) || !(unitsPerMeter > 0) || !(resolution > 0)) return undefined;
    // In halves of the map, as the pan is: the same window at any size the map is drawn at.
    const requiredHalf = Math.max(GroundShade.halfInEyeDistances * eyeDistance, 2 * reachMeters * unitsPerMeter);
    const halfInMaps = 2 ** Math.ceil(Math.log2(requiredHalf / halfMapSize));
    if (!Number.isFinite(halfInMaps) || !(halfInMaps > 0)) return undefined;
    const step = halfInMaps / GroundShade.stepsInHalf;
    // A place of the map stands at its own coordinate plus the pan east and minus it north: the camera looks at the world's origin.
    const anchoredX = Math.round(-flatRenderPan[0] / step) * step;
    const anchoredY = Math.round(flatRenderPan[1] / step) * step;
    const half = halfInMaps * halfMapSize;
    // The first level averages 2x2 roof texels. Choose the blur widths
    // continuously in metres, including across a change of window scale.
    const texelMeters = (2 * half) / Math.floor(resolution / 2) / unitsPerMeter;
    const eyeMeters = eyeDistance / unitsPerMeter;
    const contact = Math.hypot(Math.min(0.035 * reachMeters, 1), GroundShade.contactInEyeDistances * eyeMeters);
    const near = Math.hypot(Math.min(0.12 * reachMeters, 6), GroundShade.nearInEyeDistances * eyeMeters);
    const wide = Math.hypot(0.4 * reachMeters, GroundShade.wideInEyeDistances * eyeMeters);
    const level = (width: number) => Math.max(0, Math.log2(width / (0.5 * texelMeters)));
    return {
      key: `${halfInMaps}|${anchoredX}|${anchoredY}|${resolution}`,
      center: [(anchoredX + flatRenderPan[0]) * halfMapSize, (anchoredY - flatRenderPan[1]) * halfMapSize],
      half,
      strength: Math.min(strength, 1),
      levels: [level(contact), level(near), level(wide)],
      weights: [Math.max(weights[0], 0) || 0, Math.max(weights[1], 0) || 0, Math.max(weights[2], 0) || 0],
      inverseFadeRadius: 1 / (eyeDistance * GroundShade.halfInEyeDistances * 0.93),
      unitsPerMeter,
    };
  },

  /**
   * World to clip of the camera straight above a window: east to the right,
   * north up, `topMeters` at a depth of 0 and `floorMeters` under the plane
   * at 1.
   */
  projectionView(out: Mat4, window: GroundShadeWindow): Mat4 {
    const top = GroundShade.topMeters * window.unitsPerMeter;
    const range = (GroundShade.topMeters + GroundShade.floorMeters) * window.unitsPerMeter;
    out.fill(0);
    out[0] = 1 / window.half;
    out[5] = 1 / window.half;
    out[10] = -1 / range;
    out[12] = -window.center[0] / window.half;
    out[13] = -window.center[1] / window.half;
    out[14] = top / range;
    out[15] = 1;
    return out;
  },
} as const;

/** The ground shade's window of a frame. */
export interface GroundShadeWindow {
  /** Names the heights the window reads: two frames of one key read the same ones. */
  readonly key: string;
  /** The window's middle in the frame's world. */
  readonly center: Vec2;
  /** Its half side in world units. */
  readonly half: number;
  readonly strength: number;
  /** Fractional mip levels for the contact, near and wide shade. */
  readonly levels: Vec3;
  /** How much each of the three weighs. */
  readonly weights: Vec3;
  /** Fade about the view centre, independent of the snap and the rounded window size. */
  readonly inverseFadeRadius: number;
  readonly unitsPerMeter: number;
}
