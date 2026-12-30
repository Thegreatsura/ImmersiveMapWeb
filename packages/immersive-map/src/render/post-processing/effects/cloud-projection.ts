// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The clouds of the globe as numbers, a port of the Swift
 * `CloudEffect.visibility`, `CloudPipeline.Projection` and the uniform of
 * `CloudPipeline.draw`: how much of the clouds a camera sees, and what
 * clouds.wgsl reads of a frame. Nothing here touches the GPU
 * (`CloudPipeline` does).
 *
 * The shader works in the earth-fixed directions of the globe's tiles
 * (globe.wgsl): y the pole axis, z toward longitude 0. A tile's unit
 * direction `d` stands in the world at `transpose(rotation) * d * radius`
 * moved by (0, 0, -radius) (`GlobeFrameConstants.sphereWorld`), so the pan
 * rotation carries the world back: `rotation * (world + (0, 0, radius)) /
 * radius` is earth-fixed, in planet radii.
 */

import { GlobeLight } from "../../../globe/globe-light.ts";
import { GlobeSunDirection } from "../../../globe/globe-sun-direction.ts";
import { mat4Invert } from "../../../math/mat4-invert.ts";
import { mat4Multiply } from "../../../math/matrix.ts";
import { smoothstep } from "../../../math/scalar.ts";
import { eyeInGlobeRadii, type PostProcessingScene } from "../post-processing-effect.ts";

/**
 * Mirrors `Clouds` in clouds.wgsl, pinned by its test:
 *
 * ```wgsl
 * struct Clouds {
 *   rays: mat4x4f,                  // 0
 *   eyeAndVisibility: vec4f,        // 64
 *   lightAndStrength: vec4f,        // 80
 *   nightColorAndSoftness: vec4f,   // 96
 *   rotationAndCoverage: vec4f,     // 112
 * }                                 // 128
 * ```
 */
export const CloudUniformLayout = {
  byteLength: 128,
  rays: 0,
  eyeAndVisibility: 64,
  lightAndStrength: 80,
  nightColorAndSoftness: 96,
  rotationAndCoverage: 112,
} as const;

/** How long the clouds take to drift once round the planet, in seconds. */
export const cloudDriftPeriodSeconds = 1800;

/** The zooms before the unroll the clouds fade out over. */
const zoomFadeSpan = 3;
/** The clouds are gone by this zoom whatever zoom the globe unrolls at. */
const zoomFadeEndLimit = 6;
/** The eye's height over the surface, in planet radii, the clouds fade in between. */
const heightFadeStart = 0.035;
const heightFadeEnd = 0.19;

/**
 * How much of the clouds the camera sees, 0 to 1. At high latitudes and
 * steep pitches the camera gets close to the surface sooner than its zoom
 * would suggest: the clouds fade before the eye reaches their shell in
 * either case, and before the globe begins to unroll. Nothing on the plane.
 */
export function cloudVisibility(scene: PostProcessingScene | undefined): number {
  if (scene === undefined || scene.surface !== "spherical" || !(scene.globe.radius > 0)) return 0;
  const end = Math.min(scene.presentation.automaticTransitionStartZoom, zoomFadeEndLimit);
  const byZoom = 1 - smoothstep(end - zoomFadeSpan, end, scene.zoom);
  const [x, y, z] = eyeInGlobeRadii(scene);
  const byHeight = smoothstep(heightFadeStart, heightFadeEnd, Math.hypot(x, y, z) - 1);
  const visibility = byZoom * byHeight;
  return Number.isFinite(visibility) ? visibility : 0;
}

/** The drift's angle round the pole axis at a time, in radians: once round a period. */
export function cloudDriftAngle(timeSeconds: number): number {
  return ((timeSeconds % cloudDriftPeriodSeconds) / cloudDriftPeriodSeconds) * 2 * Math.PI;
}

const inverse = new Float64Array(16);
const fromEye = new Float64Array(16);
const rays = new Float64Array(16);

/**
 * Writes what the clouds read of a scene into `target` (the uniform's
 * staging, 32 floats): everything but the drift and the coverage, the Swift
 * `CloudPipeline.Projection`. Returns false, with nothing written, for a
 * camera whose matrix has no inverse: such a frame draws no clouds.
 *
 * `rays` carries clip space to a direction from the eye, earth-fixed: the
 * inverse of the projection-view (pitch, bearing and camera padding
 * included), the eye taken off in homogeneous space, then the pan rotation.
 * The light is the globe's (`GlobeLight.resolve`) with the sun in its
 * earth-fixed direction, since the shader lights the clouds by their
 * earth-fixed normals.
 */
export function writeCloudProjection(target: Float32Array, scene: PostProcessingScene, visibility: number): boolean {
  if (!mat4Invert(inverse, scene.projectionView)) return false;
  const L = CloudUniformLayout;
  const rotation = GlobeSunDirection.globeRotationMatrix(scene.globe);
  fromEye.fill(0);
  fromEye[0] = 1;
  fromEye[5] = 1;
  fromEye[10] = 1;
  fromEye[15] = 1;
  fromEye[12] = -scene.eye[0];
  fromEye[13] = -scene.eye[1];
  fromEye[14] = -scene.eye[2];
  mat4Multiply(rays, fromEye, inverse);
  mat4Multiply(rays, rotation, rays);
  target.set(rays, L.rays / 4);

  // rotation * eye, a direction: the fourth component is 0.
  const [ex, ey, ez] = eyeInGlobeRadii(scene);
  const eye = L.eyeAndVisibility / 4;
  target[eye] = rotation[0]! * ex + rotation[4]! * ey + rotation[8]! * ez;
  target[eye + 1] = rotation[1]! * ex + rotation[5]! * ey + rotation[9]! * ez;
  target[eye + 2] = rotation[2]! * ex + rotation[6]! * ey + rotation[10]! * ez;
  target[eye + 3] = visibility;

  const sun = GlobeSunDirection.earthDirection(scene.light.subsolarLatitudeDegrees, scene.light.subsolarLongitudeDegrees);
  const light = GlobeLight.resolve(scene.light, sun, scene.surface, scene.lightTransition, scene.zoom);
  target.set(light.lightAndStrength, L.lightAndStrength / 4);
  target.set(light.nightColorAndSoftness, L.nightColorAndSoftness / 4);
  return true;
}

/** Writes what moves over a kept scene into `target`: the drift at a time of the scene's clock, and the coverage, held at 1. */
export function writeCloudDrift(target: Float32Array, timeSeconds: number, coverage: number): void {
  const angle = cloudDriftAngle(timeSeconds);
  const drift = CloudUniformLayout.rotationAndCoverage / 4;
  target[drift] = Math.cos(angle);
  target[drift + 1] = Math.sin(angle);
  target[drift + 2] = Math.min(coverage, 1);
  target[drift + 3] = 0;
}
