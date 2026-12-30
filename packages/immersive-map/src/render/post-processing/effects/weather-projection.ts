// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The rain and the snow as numbers, a port of the Swift
 * `WeatherEffect.visibility`, its particle count, `ParticleMotion`,
 * `WeatherPipeline.Projection` and the uniform of `WeatherPipeline.draw`:
 * what weather.wgsl reads of a frame. Nothing here touches the GPU
 * (`WeatherPipeline` does).
 *
 * Gravity, the wind and the camera's offset are in the same coordinates:
 * x and y in points before the perspective division, z in clip w. Where
 * the Swift engine computes in single precision the values here are
 * rounded to it at the same steps (`Math.fround`), and where it computes in
 * double they are left as they are.
 */

import { RenderCamera } from "../../../camera/render-camera.ts";
import { smooth } from "../../../math/scalar.ts";
import type { Vec2, Vec3 } from "../../../math/vec.ts";
import type { PostProcessingFrameSettings, PostProcessingScene } from "../post-processing-effect.ts";

const f32 = Math.fround;

/** The margin round the frame, in points: it keeps even the longest streak offscreen when it wraps around the field. */
export const weatherMargin = 24;
/** The field's near face, in clip w. */
export const weatherNearPlane = 0.24;
/** The loop every particle makes a whole number of trips in, in seconds. */
export const weatherLoopSeconds = 512;
/** No frame draws more particles, however large (an export). */
export const weatherParticleLimit = 16_384;

/**
 * Mirrors `Weather` in weather.wgsl, pinned by its test:
 *
 * ```wgsl
 * struct Weather {
 *   downAndTilt: vec4f,                      // 0
 *   east: vec4f,                             // 16
 *   offsetAndNear: vec4f,                    // 32
 *   inverseField: vec4f,                     // 48
 *   sizeScaleAndPhase: vec4f,                // 64
 *   intensityWindVisibilityAndSnow: vec4f,   // 80
 *   marginAndLoop: vec4f,                    // 96
 * }                                          // 112
 * ```
 */
export const WeatherUniformLayout = {
  byteLength: 112,
  downAndTilt: 0,
  east: 16,
  offsetAndNear: 32,
  inverseField: 48,
  sizeScaleAndPhase: 64,
  intensityWindVisibilityAndSnow: 80,
  marginAndLoop: 96,
} as const;

/**
 * How much of the weather the camera sees, 0 to 1. The rain, the snow and
 * their sky's tint belong below the cloud layer: they fade in over one zoom
 * after the globe has fully unrolled, and show at every zoom with the globe
 * disabled. Nothing on the sphere.
 */
export function weatherVisibility(scene: PostProcessingScene | undefined): number {
  if (scene === undefined) return 1;
  if (scene.surface !== "flat") return 0;
  if (!scene.presentation.isGlobeEnabled) return 1;
  const start = scene.presentation.automaticTransitionStartZoom + scene.presentation.automaticTransitionSpan;
  return f32(smooth(scene.zoom - start));
}

/** The frame's size in points, by its size in pixels and the pixels a point (never under a hundredth). */
export function weatherSize(drawWidth: number, drawHeight: number, pixelsPerPoint: number): { readonly size: Vec2; readonly pixelsPerPoint: number } {
  const scale = Math.max(f32(pixelsPerPoint), f32(0.01));
  return { size: [f32(f32(drawWidth) / scale), f32(f32(drawHeight) / scale)], pixelsPerPoint: scale };
}

/** The box the particles live in: the frame with its margin, and the depth from the near face to clip w 1. */
export function weatherField(size: Vec2): Vec3 {
  return [f32(size[0] + 2 * weatherMargin), f32(size[1] + 2 * weatherMargin), f32(1 - f32(weatherNearPlane))];
}

/** The intensity a frame draws by: the setting held at 1. */
export function weatherIntensity(settings: PostProcessingFrameSettings): number {
  return f32(Math.min(settings.weatherIntensity, 1));
}

/** The wind a frame draws by: the setting held between -1 and 1, none for a value that is no number. */
export function weatherWind(settings: PostProcessingFrameSettings): number {
  return Number.isFinite(settings.weatherWind) ? f32(Math.min(Math.max(settings.weatherWind, -1), 1)) : 0;
}

/**
 * How many particles a frame draws. About a third of the volume
 * contributes visible particles. The density on the screen is the same at
 * every size, up to the limit, which a large export reaches.
 */
export function weatherParticleCount(field: Vec3, intensity: number, snow: boolean): number {
  const area = f32(field[0] * field[1]);
  const count = Math.trunc(Math.min(weatherParticleLimit, f32(f32(f32(3 * area) * intensity) / (snow ? 570 : 390))));
  return count > 0 ? count : 0;
}

/** Rounds to the nearest whole number, a half away from zero (Swift's `rounded()`). */
function roundedAwayFromZero(value: number): number {
  return Math.sign(value) * Math.round(Math.abs(value));
}

/** Rounds to the nearest whole number, a half to the even one (Swift's `rounded(.toNearestOrEven)`). */
function roundedToEven(value: number): number {
  const floor = Math.floor(value);
  const rest = value - floor;
  if (rest < 0.5) return floor;
  if (rest > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

/**
 * The translation of the particle volume relative to the eye, the Swift
 * `ParticleMotion`: the camera moves the field once for each new view, and
 * on kept frames only the scene's clock advances it. It belongs to one map.
 */
export class ParticleMotion {
  private previous: { readonly pan: Vec2; readonly scale: number } | undefined;
  /** The fraction of a field the camera has carried the particles by, each axis within half a field. */
  private phase: [number, number, number] = [0, 0, 0];

  /** Forgets the camera: the next view starts where the particles are. */
  reset(): void {
    this.previous = undefined;
    this.phase = [0, 0, 0];
  }

  /** The field's offset for a frame of `size` points, in the field's units, moved by what the camera did since the frame before. */
  offset(scene: PostProcessingScene | undefined, size: Vec2, field: Vec3): Vec3 {
    const eye = scene?.eye;
    if (scene === undefined || eye === undefined || !(scene.flat.renderMapSize > 0) || (eye[0] === 0 && eye[1] === 0 && eye[2] === 0)) {
      this.reset();
      return [0, 0, 0];
    }
    // The map is measured in eye-to-target distances. The map and the eye
    // rebase together at whole zooms, so their ratio stays continuous.
    const distance = f32(Math.hypot(f32(eye[0]), f32(eye[1]), f32(eye[2])));
    const scale = scene.flat.renderMapSize / distance;
    const previous = this.previous;
    const pan: Vec2 = [scene.flat.pan[0], scene.flat.pan[1]];
    this.previous = { pan, scale };
    if (previous === undefined || (previous.pan[0] === pan[0] && previous.pan[1] === pan[1] && previous.scale === scale)) {
      return this.scaled(field);
    }

    // The flat pan spans two units a world. Subtracted in double before it
    // is scaled to street zoom, the longitude wrapped and the Mercator y flipped.
    const deltaX = (pan[0] - previous.pan[0]) * 0.5;
    const deltaY = (pan[1] - previous.pan[1]) * 0.5;
    const stretch = Math.sqrt(previous.scale * scale);
    const panX = (deltaX - roundedAwayFromZero(deltaX)) * stretch;
    const panY = -deltaY * stretch;
    // Zoom moves the eye along the viewing axis. Log distances add to the
    // same travel however many frames the zoom takes.
    const dolly = f32(Math.log(scale / previous.scale));
    const along = f32(dolly / distance);
    const travel: Vec3 = [f32(f32(panX) + f32(f32(eye[0]) * along)), f32(f32(panY) + f32(f32(eye[1]) * along)), f32(f32(eye[2]) * along)];
    // projectionView * (travel, 0): the clip x, y and w of a direction.
    const m = scene.projectionView;
    const clipX = f32(m[0]! * travel[0] + m[4]! * travel[1] + m[8]! * travel[2]);
    const clipY = f32(m[1]! * travel[0] + m[5]! * travel[1] + m[9]! * travel[2]);
    const clipW = f32(m[3]! * travel[0] + m[7]! * travel[1] + m[11]! * travel[2]);
    const shift: Vec3 = [f32(clipX * size[0] * 0.5), f32(-clipY * size[1] * 0.5), clipW];

    // At the median visible depth (about 0.8) the particles track the
    // ground. Only the fraction of a box is kept, so long pans keep their precision.
    for (let axis = 0; axis < 3; axis++) {
      const moved = this.phase[axis]! + f32(shift[axis]! / field[axis]!) * 0.8;
      this.phase[axis] = moved - roundedToEven(moved);
    }
    return this.scaled(field);
  }

  private scaled(field: Vec3): Vec3 {
    return [f32(f32(this.phase[0]) * field[0]), f32(f32(this.phase[1]) * field[1]), f32(f32(this.phase[2]) * field[2])];
  }
}

/** What the weather reads of a scene, the Swift `WeatherPipeline.Projection`. */
export interface WeatherProjection {
  /** The way down, and how far the view is tilted from straight down, 0 to 1. */
  readonly downAndTilt: readonly [number, number, number, number];
  /** The way east. */
  readonly east: Vec3;
  /** How far the camera has carried the field, and the field's near face in clip w. */
  readonly offsetAndNear: readonly [number, number, number, number];
  /** One over the field's size. */
  readonly inverseField: Vec3;
}

/**
 * The projection of a scene for a frame of `size` points. A speed in points
 * a second at unit depth is converted to world units, and the two clip axes
 * back to points, y down. The focal length is the camera's own
 * (`RenderCamera.verticalFovRadians`, the angle its projection is made of).
 */
export function weatherProjection(scene: PostProcessingScene | undefined, size: Vec2, field: Vec3, offset: Vec3): WeatherProjection {
  const offsetAndNear = [offset[0], offset[1], offset[2], f32(weatherNearPlane)] as const;
  const inverseField: Vec3 = [f32(1 / field[0]), f32(1 / field[1]), f32(1 / field[2])];
  if (scene === undefined) return { downAndTilt: [0, 1, 0, 1], east: [1, 0, 0], offsetAndNear, inverseField };
  const inverseFocalLength = f32((2 * f32(Math.tan(f32(RenderCamera.verticalFovRadians) * 0.5))) / size[1]);
  const scale: Vec3 = [f32(size[0] * 0.5 * inverseFocalLength), f32(-size[1] * 0.5 * inverseFocalLength), inverseFocalLength];
  // The clip x, y and w of a column of the matrix: where a world axis points.
  const direction = (x: number, y: number, w: number): Vec3 => [f32(f32(x) * scale[0]), f32(f32(y) * scale[1]), f32(f32(w) * scale[2])];
  const m = scene.projectionView;
  // Down is the world's -z, east its +x.
  const downW = f32(-m[11]!);
  const tilt = f32(Math.sqrt(Math.max(0, f32(1 - f32(downW * downW)))));
  const down = direction(-m[8]!, -m[9]!, -m[11]!);
  return { downAndTilt: [down[0], down[1], down[2], tilt], east: direction(m[0]!, m[1]!, m[3]!), offsetAndNear, inverseField };
}

/** What moves over a kept scene: the clock and the live controls. */
export interface WeatherMoment {
  /** The scene's clock, in seconds. */
  readonly time: number;
  readonly snow: boolean;
  readonly intensity: number;
  readonly wind: number;
  readonly visibility: number;
}

/** The phase of the loop at a time, 0 to 1: the time is bounded before it is rounded to single precision. */
export function weatherPhase(timeSeconds: number): number {
  return f32((timeSeconds % weatherLoopSeconds) / weatherLoopSeconds);
}

/** Writes the uniform into `target` (its staging, 28 floats) from float 0. */
export function writeWeatherUniform(target: Float32Array, projection: WeatherProjection, size: Vec2, pixelsPerPoint: number, moment: WeatherMoment): void {
  const L = WeatherUniformLayout;
  target.set(projection.downAndTilt, L.downAndTilt / 4);
  target.set(projection.east, L.east / 4);
  target[L.east / 4 + 3] = 0;
  target.set(projection.offsetAndNear, L.offsetAndNear / 4);
  target.set(projection.inverseField, L.inverseField / 4);
  target[L.inverseField / 4 + 3] = 0;
  target.set([size[0], size[1], pixelsPerPoint, weatherPhase(moment.time)], L.sizeScaleAndPhase / 4);
  target.set([moment.intensity, moment.wind, moment.visibility, moment.snow ? 1 : 0], L.intensityWindVisibilityAndSnow / 4);
  target.set([weatherMargin, weatherLoopSeconds, 0, 0], L.marginAndLoop / 4);
}
