// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The weather's numbers against the Swift `WeatherEffect`, its
// `ParticleMotion` and `WeatherPipeline.Projection`, with the uniform's
// layout pinned against weather.wgsl and the projection against the
// camera the map really draws by.

import { describe, expect, test } from "vitest";
import { FrameCameraStateResolver } from "../../../camera/frame-camera-state-resolver.ts";
import { ImmersiveMapCameraState } from "../../../camera/immersive-map-camera-state.ts";
import { RenderCamera } from "../../../camera/render-camera.ts";
import { defaultAppState } from "../../../configuration/view-settings.ts";
import { mat4Identity } from "../../../math/matrix.ts";
import type { Vec2, Vec3 } from "../../../math/vec.ts";
import { PresentationStateResolver } from "../../../presentation/presentation-state-resolver.ts";
import { daySettings, globeLightSettings, postProcessingSettings, presentationSettings } from "../../../testing/day-settings.ts";
import type { PostProcessingFrameSettings, PostProcessingScene } from "../post-processing-effect.ts";
import weatherSource from "../shaders/weather.wgsl?raw";
import {
  ParticleMotion,
  weatherField,
  weatherIntensity,
  weatherLoopSeconds,
  weatherMargin,
  weatherNearPlane,
  weatherParticleCount,
  weatherParticleLimit,
  weatherPhase,
  weatherProjection,
  weatherSize,
  WeatherUniformLayout,
  weatherVisibility,
  weatherWind,
  writeWeatherUniform,
} from "./weather-projection.ts";

const f32 = Math.fround;
const L = WeatherUniformLayout;
const size: Vec2 = [800, 600];
const field = weatherField(size);

const withWeather = (state: Partial<PostProcessingFrameSettings>): PostProcessingFrameSettings => ({ ...postProcessingSettings(), ...defaultAppState.postProcessing, ...state });

/** A flat scene with a camera straight down from 100 units over a map 4096 wide. */
function sceneWith(overrides: Partial<PostProcessingScene> = {}): PostProcessingScene {
  return {
    surface: "flat",
    globe: { panX: 0, panY: 0, radius: 100, transition: 1 },
    flat: { pan: [0, 0], renderMapSize: 4096 },
    eye: [0, 0, 100],
    projectionView: mat4Identity(),
    light: globeLightSettings(),
    zoom: 12,
    lightTransition: 1,
    presentation: presentationSettings({ isGlobeEnabled: true, automaticTransitionStartZoom: 5, automaticTransitionSpan: 1 }),
    ...overrides,
  };
}

/** The scene a real camera makes of a state on a frame of `size` points, as the map's frame does. */
function cameraScene(center: Vec2, zoom: number, bearing: number, pitch: number): PostProcessingScene {
  const settings = daySettings.data;
  const state = ImmersiveMapCameraState.make([center[0], center[1]], zoom, bearing, pitch);
  const presentation = PresentationStateResolver.resolve(state, settings.presentation);
  const resolver = new FrameCameraStateResolver(settings);
  resolver.setCameraState(state);
  const frame = resolver.makeFrameState(size[0], size[1], presentation.presentationState.transition, 1)!;
  return {
    surface: presentation.renderSurfaceMode,
    globe: presentation.globeRenderState.globeUniform,
    flat: { pan: [presentation.flatRenderState.pan[0], presentation.flatRenderState.pan[1]], renderMapSize: presentation.flatRenderState.renderMapSize },
    eye: [frame.cameraEye[0]!, frame.cameraEye[1]!, frame.cameraEye[2]!],
    projectionView: Float64Array.from(frame.cameraMatrices.projectionView),
    light: settings.scene.globeLight,
    zoom,
    lightTransition: presentation.presentationState.transition,
    presentation: settings.presentation,
  };
}

describe("weatherVisibility", () => {
  test("a frame with no scene shows it whole, the sphere not at all", () => {
    expect(weatherVisibility(undefined)).toBe(1);
    expect(weatherVisibility(sceneWith({ surface: "spherical" }))).toBe(0);
    expect(weatherVisibility(sceneWith({ surface: "spherical", presentation: presentationSettings({ isGlobeEnabled: false }) }))).toBe(0);
  });

  test("it fades in over one zoom after the globe has unrolled", () => {
    // The unroll starts at 5 and spans 1.
    expect(weatherVisibility(sceneWith({ zoom: 5.5 }))).toBe(0);
    expect(weatherVisibility(sceneWith({ zoom: 6 }))).toBe(0);
    expect(weatherVisibility(sceneWith({ zoom: 6.25 }))).toBe(f32(0.25 * 0.25 * (3 - 0.5)));
    expect(weatherVisibility(sceneWith({ zoom: 6.5 }))).toBe(0.5);
    expect(weatherVisibility(sceneWith({ zoom: 7 }))).toBe(1);
    expect(weatherVisibility(sceneWith({ zoom: 15 }))).toBe(1);
    const later = presentationSettings({ isGlobeEnabled: true, automaticTransitionStartZoom: 7, automaticTransitionSpan: 2 });
    expect(weatherVisibility(sceneWith({ zoom: 9, presentation: later }))).toBe(0);
    expect(weatherVisibility(sceneWith({ zoom: 9.5, presentation: later }))).toBe(0.5);
  });

  test("with the globe disabled the flat map shows it at every zoom", () => {
    const flatOnly = presentationSettings({ isGlobeEnabled: false, automaticTransitionStartZoom: 5, automaticTransitionSpan: 1 });
    for (const zoom of [0, 3, 6, 12]) expect(weatherVisibility(sceneWith({ zoom, presentation: flatOnly }))).toBe(1);
  });
});

describe("the weather's frame", () => {
  test("the size is in points, by a scale never under a hundredth", () => {
    expect(weatherSize(1600, 1200, 2)).toEqual({ size: [800, 600], pixelsPerPoint: 2 });
    expect(weatherSize(800, 600, 1)).toEqual({ size: [800, 600], pixelsPerPoint: 1 });
    expect(weatherSize(1179, 2556, 3)).toEqual({ size: [393, 852], pixelsPerPoint: 3 });
    expect(weatherSize(10, 20, 0)).toEqual({ size: [f32(10 / f32(0.01)), f32(20 / f32(0.01))], pixelsPerPoint: f32(0.01) });
  });

  test("the field is the frame with its margin, and the depth from the near face to clip w 1", () => {
    expect([weatherMargin, weatherLoopSeconds, weatherParticleLimit]).toEqual([24, 512, 16_384]);
    expect(field).toEqual([848, 648, f32(1 - f32(0.24))]);
    expect(weatherNearPlane).toBe(0.24);
  });

  test("the intensity is held at 1, the wind between -1 and 1, and a wind that is no number is none", () => {
    expect(weatherIntensity(withWeather({ weatherIntensity: 0.7 }))).toBe(f32(0.7));
    expect(weatherIntensity(withWeather({ weatherIntensity: 4 }))).toBe(1);
    expect(weatherWind(withWeather({ weatherWind: 0.25 }))).toBe(0.25);
    expect(weatherWind(withWeather({ weatherWind: -3 }))).toBe(-1);
    expect(weatherWind(withWeather({ weatherWind: 3 }))).toBe(1);
    expect(weatherWind(withWeather({ weatherWind: Number.NaN }))).toBe(0);
    expect(weatherWind(withWeather({ weatherWind: Number.POSITIVE_INFINITY }))).toBe(0);
  });
});

describe("weatherParticleCount", () => {
  test("three particles for each 390 square points of the field in the rain, each 570 in the snow, by the intensity", () => {
    // 848 * 648 = 549504 square points.
    expect(weatherParticleCount(field, 1, false)).toBe(Math.floor((3 * 549504) / 390));
    expect(weatherParticleCount(field, 1, true)).toBe(Math.floor((3 * 549504) / 570));
    expect(weatherParticleCount(field, 0.5, false)).toBe(Math.floor((3 * 549504 * 0.5) / 390));
    expect(weatherParticleCount(field, f32(0.7), true)).toBe(2024);
    expect(weatherParticleCount(field, f32(0.7), false)).toBe(2958);
  });

  test("never over the limit, which a large export reaches, and none at no intensity", () => {
    const large = weatherField([3840, 2160]);
    expect(weatherParticleCount(large, 1, false)).toBe(16_384);
    expect(weatherParticleCount(large, 1, true)).toBe(16_384);
    expect(weatherParticleCount(field, 0, false)).toBe(0);
    expect(weatherParticleCount(field, Number.NaN, false)).toBe(0);
    expect(weatherParticleCount(field, -1, false)).toBe(0);
  });
});

describe("weatherProjection", () => {
  test("with no scene: straight down the screen, the view fully tilted", () => {
    const projection = weatherProjection(undefined, size, field, [1, 2, 3]);
    expect(projection.downAndTilt).toEqual([0, 1, 0, 1]);
    expect(projection.east).toEqual([1, 0, 0]);
    expect(projection.offsetAndNear).toEqual([1, 2, 3, f32(0.24)]);
    expect(projection.inverseField).toEqual([f32(1 / 848), f32(1 / 648), f32(1 / field[2])]);
  });

  test("the columns of the matrix, x and y to points with y down and w kept, by the focal length", () => {
    // Column 0 (east) is (2, 3, ., 5) and column 2 (up) is (-7, 11, ., -0.6).
    const projectionView = new Float64Array(16);
    projectionView.set([2, 3, 0, 5], 0);
    projectionView.set([-7, 11, 0, -0.6], 8);
    const projection = weatherProjection(sceneWith({ projectionView }), size, field, [0, 0, 0]);
    const inverseFocalLength = (2 * Math.tan(Math.PI / 8)) / 600;
    const scale = [400 * inverseFocalLength, -300 * inverseFocalLength, inverseFocalLength];
    expect(projection.east[0]).toBeCloseTo(2 * scale[0]!, 6);
    expect(projection.east[1]).toBeCloseTo(3 * scale[1]!, 6);
    expect(projection.east[2]).toBeCloseTo(5 * scale[2]!, 8);
    expect(projection.downAndTilt[0]).toBeCloseTo(7 * scale[0]!, 6);
    expect(projection.downAndTilt[1]).toBeCloseTo(-11 * scale[1]!, 6);
    expect(projection.downAndTilt[2]).toBeCloseTo(0.6 * scale[2]!, 8);
    // The tilt is the sine of the angle whose cosine is the way down's w.
    expect(projection.downAndTilt[3]).toBeCloseTo(0.8, 6);
    // A w past 1 gives no tilt, not a root of a negative.
    projectionView.set([0, 0, 0, -1.5], 8);
    expect(weatherProjection(sceneWith({ projectionView }), size, field, [0, 0, 0]).downAndTilt[3]).toBe(0);
  });

  test("by the map's own camera, straight down and unturned: east is one point a point to the right, down is into the screen", () => {
    const scene = cameraScene([0.55, 0.35], 14, 0, 0);
    expect(scene.surface).toBe("flat");
    const projection = weatherProjection(scene, size, field, [0, 0, 0]);
    // One world unit east at unit depth is a focal length on the screen:
    // this holds only for the angle the camera's projection is made of.
    expect(projection.east[0]).toBeCloseTo(1, 5);
    expect(projection.east[1]).toBeCloseTo(0, 5);
    expect(projection.east[2]).toBeCloseTo(0, 8);
    expect(projection.downAndTilt[0]).toBeCloseTo(0, 5);
    expect(projection.downAndTilt[1]).toBeCloseTo(0, 5);
    // Down is away from the eye: a unit of it is a unit of clip w.
    expect(projection.downAndTilt[2]).toBeCloseTo((2 * Math.tan(RenderCamera.verticalFovRadians / 2)) / 600, 8);
    expect(projection.downAndTilt[3]).toBeCloseTo(0, 3);
  });

  test("by the map's own camera, pitched and turned: the tilt is the sine of the pitch, and down falls down the screen", () => {
    const pitch = 0.9;
    const scene = cameraScene([0.55, 0.35], 14, 0.7, pitch);
    const projection = weatherProjection(scene, size, field, [0, 0, 0]);
    expect(projection.downAndTilt[3]).toBeCloseTo(Math.sin(pitch), 4);
    // Screen y grows downward: gravity has a positive y and no sideways part, whichever way the camera is turned.
    expect(projection.downAndTilt[0]).toBeCloseTo(0, 5);
    expect(projection.downAndTilt[1]).toBeCloseTo(Math.sin(pitch), 4);
    expect(projection.downAndTilt[2]).toBeCloseTo((Math.cos(pitch) * 2 * Math.tan(RenderCamera.verticalFovRadians / 2)) / 600, 7);
    // East is a unit on the ground, turned with the bearing.
    const east = projection.east;
    expect(Math.hypot(east[0], east[1] / Math.cos(pitch))).toBeCloseTo(1, 1);
  });
});

describe("ParticleMotion", () => {
  /** The offset as a fraction of the field, which is what the motion keeps. */
  const share = (offset: Vec3): number[] => offset.map((value, axis) => value / field[axis]!);

  test("no scene, a map of no size and an eye at the target give none, and forget the camera", () => {
    const motion = new ParticleMotion();
    expect(motion.offset(undefined, size, field)).toEqual([0, 0, 0]);
    expect(motion.offset(sceneWith({ flat: { pan: [0, 0], renderMapSize: 0 } }), size, field)).toEqual([0, 0, 0]);
    expect(motion.offset(sceneWith({ eye: [0, 0, 0] }), size, field)).toEqual([0, 0, 0]);
    // What moved before is forgotten: the view after starts from nothing.
    motion.offset(sceneWith(), size, field);
    const moved = motion.offset(sceneWith({ flat: { pan: [0.001, 0], renderMapSize: 4096 } }), size, field);
    expect(moved[0]).not.toBe(0);
    expect(motion.offset(undefined, size, field)).toEqual([0, 0, 0]);
    expect(motion.offset(sceneWith({ flat: { pan: [0.5, 0.5], renderMapSize: 4096 } }), size, field)).toEqual([0, 0, 0]);
  });

  test("the first view and a view that has not changed leave the field where it is", () => {
    const motion = new ParticleMotion();
    const scene = sceneWith({ flat: { pan: [0.3, -0.2], renderMapSize: 4096 } });
    expect(motion.offset(scene, size, field)).toEqual([0, 0, 0]);
    expect(motion.offset(scene, size, field)).toEqual([0, 0, 0]);
    const moved = motion.offset(sceneWith({ flat: { pan: [0.3001, -0.2], renderMapSize: 4096 } }), size, field);
    expect(motion.offset(sceneWith({ flat: { pan: [0.3001, -0.2], renderMapSize: 4096 } }), size, field)).toEqual(moved);
  });

  test("a pan carries the field by the travel on the screen at the median depth, x by the matrix and y flipped", () => {
    // A matrix that maps x to clip x doubled and y to clip y tripled.
    const projectionView = new Float64Array(16);
    projectionView[0] = 2;
    projectionView[5] = 3;
    projectionView[11] = -1;
    const motion = new ParticleMotion();
    motion.offset(sceneWith({ projectionView }), size, field);
    const offset = motion.offset(sceneWith({ projectionView, flat: { pan: [0.0004, 0.0002], renderMapSize: 4096 } }), size, field);
    // The map is 40.96 eye distances wide, and the pan spans two units a world.
    const travel = [0.0002 * 40.96, -0.0001 * 40.96];
    const shift = [2 * travel[0]! * 400, -3 * travel[1]! * 300];
    expect(share(offset)[0]).toBeCloseTo((shift[0]! / 848) * 0.8, 6);
    expect(share(offset)[1]).toBeCloseTo((shift[1]! / 648) * 0.8, 6);
    expect(offset[2]).toBe(0);
  });

  test("a pan across the antimeridian is the short way round", () => {
    const projectionView = new Float64Array(16);
    projectionView[0] = 1;
    const motion = new ParticleMotion();
    motion.offset(sceneWith({ projectionView, flat: { pan: [0.9999, 0], renderMapSize: 4096 } }), size, field);
    const offset = motion.offset(sceneWith({ projectionView, flat: { pan: [-0.9999, 0], renderMapSize: 4096 } }), size, field);
    // 0.0002 of the pan's two units onward, not a world back.
    expect(share(offset)[0]).toBeCloseTo(((0.0001 * 40.96 * 400) / 848) * 0.8, 6);
  });

  test("a zoom moves the field along the view by the logarithm of the scale, however many frames it takes", () => {
    // Straight down: clip w is the depth, minus z.
    const projectionView = new Float64Array(16);
    projectionView[11] = -1;
    const at = (renderMapSize: number) => sceneWith({ projectionView, flat: { pan: [0, 0], renderMapSize } });
    const once = new ParticleMotion();
    once.offset(at(4096), size, field);
    const whole = once.offset(at(4096 * 1.2), size, field);
    expect(share(whole)[2]).toBeCloseTo((-Math.log(1.2) / field[2]) * 0.8, 6);
    expect([whole[0], whole[1]]).toEqual([0, 0]);
    const steps = new ParticleMotion();
    steps.offset(at(4096), size, field);
    steps.offset(at(4096 * 1.05), size, field);
    steps.offset(at(4096 * 1.1), size, field);
    const stepped = steps.offset(at(4096 * 1.2), size, field);
    expect(stepped[2]).toBeCloseTo(whole[2], 6);
  });

  test("only the fraction of a field is kept, the half rounded to even, so the offset never leaves half a field", () => {
    const projectionView = new Float64Array(16);
    projectionView[0] = 1;
    const motion = new ParticleMotion();
    let pan = 0;
    motion.offset(sceneWith({ projectionView }), size, field);
    for (let step = 0; step < 200; step++) {
      pan += 0.003;
      const offset = motion.offset(sceneWith({ projectionView, flat: { pan: [pan, 0], renderMapSize: 4096 } }), size, field);
      expect(Math.abs(offset[0])).toBeLessThanOrEqual(424);
    }
    // 0.0015 of a world a step at 40.96 eye distances a world, 400 points a clip unit: the sum, wrapped.
    const total = ((200 * 0.0015 * 40.96 * 400) / 848) * 0.8;
    const offset = motion.offset(sceneWith({ projectionView, flat: { pan: [pan, 0], renderMapSize: 4096 } }), size, field);
    expect(offset[0] / 848).toBeCloseTo(total - Math.round(total), 4);
  });

  test("reset forgets the camera and the phase", () => {
    const projectionView = new Float64Array(16);
    projectionView[0] = 1;
    const motion = new ParticleMotion();
    motion.offset(sceneWith({ projectionView }), size, field);
    motion.offset(sceneWith({ projectionView, flat: { pan: [0.001, 0], renderMapSize: 4096 } }), size, field);
    motion.reset();
    expect(motion.offset(sceneWith({ projectionView, flat: { pan: [0.5, 0], renderMapSize: 4096 } }), size, field)).toEqual([0, 0, 0]);
  });

  test("by the map's own camera: a pan east moves the field left by the ground's travel at the median depth", () => {
    const motion = new ParticleMotion();
    const before = cameraScene([0.5, 0.4], 15, 0, 0);
    const after = cameraScene([0.5 + 1e-6, 0.4], 15, 0, 0);
    motion.offset(before, size, field);
    const offset = motion.offset(after, size, field);
    // The ground under the eye is one eye distance away, where a point is 2 tan(fov / 2) / height of it.
    const groundPoints = (1e-6 * before.flat.renderMapSize) / Math.hypot(...before.eye) / ((2 * Math.tan(RenderCamera.verticalFovRadians / 2)) / 600);
    expect(offset[0]).toBeCloseTo(-groundPoints * 0.8, 1);
    expect(offset[1]).toBeCloseTo(0, 3);
    expect(offset[2]).toBeCloseTo(0, 6);
  });
});

describe("the weather uniform", () => {
  test("mirrors Weather in weather.wgsl field for field", () => {
    const body = /struct Weather \{([^}]*)\}/.exec(weatherSource)![1]!;
    const fields = [...body.matchAll(/^\s*(\w+): (\w+),/gm)].map((m) => [m[1], m[2]]);
    expect(fields).toEqual([
      ["downAndTilt", "vec4f"],
      ["east", "vec4f"],
      ["offsetAndNear", "vec4f"],
      ["inverseField", "vec4f"],
      ["sizeScaleAndPhase", "vec4f"],
      ["intensityWindVisibilityAndSnow", "vec4f"],
      ["marginAndLoop", "vec4f"],
    ]);
    expect([L.downAndTilt, L.east, L.offsetAndNear, L.inverseField, L.sizeScaleAndPhase, L.intensityWindVisibilityAndSnow, L.marginAndLoop, L.byteLength]).toEqual([0, 16, 32, 48, 64, 80, 96, 112]);
    expect(weatherSource).toContain("@group(0) @binding(0) var<uniform> weather: Weather;");
    // What each component is read as.
    expect(weatherSource).toContain("weather.downAndTilt.w");
    expect(weatherSource).toContain("weather.intensityWindVisibilityAndSnow.w != 0.0");
    expect(weatherSource).toContain("weather.sizeScaleAndPhase.xy");
    expect(weatherSource).toContain("weather.sizeScaleAndPhase.z");
    expect(weatherSource).toContain("weather.intensityWindVisibilityAndSnow.x");
    expect(weatherSource).toContain("weather.intensityWindVisibilityAndSnow.z");
    expect(weatherSource).toContain("weather.marginAndLoop.x");
    expect(weatherSource).toContain("weather.marginAndLoop.y");
  });

  test("packs the projection, the frame and the moment", () => {
    const target = new Float32Array(L.byteLength / 4).fill(7);
    const projection = { downAndTilt: [0.1, 0.2, 0.3, 0.4], east: [0.5, 0.6, 0.7], offsetAndNear: [8, 9, 0.1, f32(0.24)], inverseField: [0.01, 0.02, 1.25] } as const;
    writeWeatherUniform(target, projection, [800, 600], 2, { time: 128, snow: true, intensity: 0.7, wind: -0.25, visibility: 0.5 });
    expect([...target]).toEqual(
      [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0, 8, 9, 0.1, 0.24, 0.01, 0.02, 1.25, 0, 800, 600, 2, 0.25, 0.7, -0.25, 0.5, 1, 24, 512, 0, 0].map(f32),
    );
    writeWeatherUniform(target, projection, [800, 600], 2, { time: 0, snow: false, intensity: 1, wind: 0, visibility: 1 });
    expect([...target.slice(L.intensityWindVisibilityAndSnow / 4, L.intensityWindVisibilityAndSnow / 4 + 4)]).toEqual([1, 0, 1, 0]);
  });

  test("the phase is the time within the loop, bounded before it loses its precision", () => {
    expect(weatherPhase(0)).toBe(0);
    expect(weatherPhase(256)).toBe(0.5);
    expect(weatherPhase(512)).toBe(0);
    expect(weatherPhase(512 * 1000 + 64)).toBe(0.125);
    // A clock of weeks still steps by milliseconds.
    const late = 512 * 4000;
    expect(weatherPhase(late + 100.004) - weatherPhase(late + 100)).toBeCloseTo(0.004 / 512, 8);
  });
});
