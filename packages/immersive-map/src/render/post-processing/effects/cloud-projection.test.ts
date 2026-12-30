// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The clouds' numbers against the Swift `CloudEffect.visibility` and
// `CloudPipeline.Projection`, with the uniform's layout pinned against
// clouds.wgsl and its rays against the globe's own projection.

import { describe, expect, test } from "vitest";
import { FrameCameraStateResolver } from "../../../camera/frame-camera-state-resolver.ts";
import { ImmersiveMapCameraState } from "../../../camera/immersive-map-camera-state.ts";
import { RenderCamera } from "../../../camera/render-camera.ts";
import { ImmersiveMapProjection } from "../../../geo/immersive-map-projection.ts";
import { GlobeFrameConstants } from "../../../globe/globe-frame-constants.ts";
import { GlobeLight } from "../../../globe/globe-light.ts";
import { GlobeSunDirection } from "../../../globe/globe-sun-direction.ts";
import { mat4Identity, mat4Multiply, mat4TransformVec4 } from "../../../math/matrix.ts";
import { PresentationStateResolver } from "../../../presentation/presentation-state-resolver.ts";
import { daySettings, globeLightSettings, presentationSettings } from "../../../testing/day-settings.ts";
import { eyeInGlobeRadii, type PostProcessingScene } from "../post-processing-effect.ts";
import cloudSource from "../shaders/clouds.wgsl?raw";
import { CloudUniformLayout, cloudDriftAngle, cloudDriftPeriodSeconds, cloudVisibility, writeCloudDrift, writeCloudProjection } from "./cloud-projection.ts";

const f32 = Math.fround;
const L = CloudUniformLayout;

/** A scene of a camera far over a globe of radius 100: the eye three radii from the centre. */
function sceneWith(overrides: Partial<PostProcessingScene> = {}): PostProcessingScene {
  return {
    surface: "spherical",
    globe: { panX: 0, panY: 0, radius: 100, transition: 0 },
    flat: { pan: [0, 0], renderMapSize: 0 },
    eye: [0, 0, 200],
    projectionView: mat4Identity(),
    light: globeLightSettings(),
    zoom: 1,
    lightTransition: 0,
    presentation: presentationSettings({ automaticTransitionStartZoom: 6 }),
    ...overrides,
  };
}

/** The scene a real camera makes of a state, as the map's frame does, with the globe's own clip matrix. */
function cameraScene(center: readonly [number, number], zoom: number, bearing: number, pitch: number) {
  const settings = daySettings.data;
  const state = ImmersiveMapCameraState.make([center[0], center[1]], zoom, bearing, pitch);
  const presentation = PresentationStateResolver.resolve(state, settings.presentation);
  const resolver = new FrameCameraStateResolver(settings);
  resolver.setCameraState(state);
  const frame = resolver.makeFrameState(800, 600, presentation.presentationState.transition, 1)!;
  const globe = presentation.globeRenderState.globeUniform;
  const scene: PostProcessingScene = {
    surface: presentation.renderSurfaceMode,
    globe,
    flat: presentation.flatRenderState,
    eye: frame.cameraEye,
    projectionView: frame.cameraMatrices.projectionView,
    light: settings.scene.globeLight,
    zoom,
    lightTransition: presentation.presentationState.transition,
    presentation: settings.presentation,
  };
  const gpuCamera = mat4Multiply(mat4Identity(), RenderCamera.gpuClipDepthAdjustment, frame.cameraMatrices.projectionView);
  return { scene, constants: GlobeFrameConstants.make(globe, gpuCamera) };
}

/** The whole uniform, as a plan and its tick write it between them. */
function writeCloudUniform(target: Float32Array, scene: PostProcessingScene, visibility: number, coverage: number, time: number): boolean {
  if (!writeCloudProjection(target, scene, visibility)) return false;
  writeCloudDrift(target, time, coverage);
  return true;
}

describe("cloudVisibility", () => {
  test("a far camera over the resting globe sees them whole", () => {
    expect(cloudVisibility(sceneWith())).toBe(1);
  });

  test("the plane has none, nor a frame with no scene, nor a globe of no radius", () => {
    expect(cloudVisibility(sceneWith({ surface: "flat" }))).toBe(0);
    expect(cloudVisibility(undefined)).toBe(0);
    expect(cloudVisibility(sceneWith({ globe: { panX: 0, panY: 0, radius: 0, transition: 0 } }))).toBe(0);
  });

  test("they fade over the three zooms before the unroll, and are gone by it", () => {
    expect(cloudVisibility(sceneWith({ zoom: 3 }))).toBe(1);
    expect(cloudVisibility(sceneWith({ zoom: 4.5 }))).toBeCloseTo(0.5, 12);
    expect(cloudVisibility(sceneWith({ zoom: 5.25 }))).toBeCloseTo(1 - 0.75 * 0.75 * (3 - 1.5), 12);
    expect(cloudVisibility(sceneWith({ zoom: 6 }))).toBe(0);
    expect(cloudVisibility(sceneWith({ zoom: 9 }))).toBe(0);
  });

  test("an unroll that starts sooner ends the fade sooner, one that starts later does not carry it past zoom 6", () => {
    expect(cloudVisibility(sceneWith({ presentation: presentationSettings({ automaticTransitionStartZoom: 4 }), zoom: 2.5 }))).toBeCloseTo(0.5, 12);
    expect(cloudVisibility(sceneWith({ presentation: presentationSettings({ automaticTransitionStartZoom: 4 }), zoom: 4 }))).toBe(0);
    expect(cloudVisibility(sceneWith({ presentation: presentationSettings({ automaticTransitionStartZoom: 9 }), zoom: 4.5 }))).toBeCloseTo(0.5, 12);
    expect(cloudVisibility(sceneWith({ presentation: presentationSettings({ automaticTransitionStartZoom: 9 }), zoom: 6 }))).toBe(0);
  });

  test("they fade as the eye nears the surface, by its height in planet radii", () => {
    // The eye over the world's origin, which lies on the front of the globe: the height is z / radius.
    const atHeight = (height: number) => cloudVisibility(sceneWith({ eye: [0, 0, height * 100] }));
    expect(atHeight(0.19)).toBe(1);
    expect(atHeight(0.5)).toBe(1);
    expect(atHeight((0.035 + 0.19) / 2)).toBeCloseTo(0.5, 12);
    expect(atHeight(0.035)).toBe(0);
    expect(atHeight(0.01)).toBe(0);
    // Off the axis the distance from the centre counts, not z alone.
    const eye = eyeInGlobeRadii(sceneWith({ eye: [60, 0, -20] }));
    expect(eye).toEqual([0.6, 0, 0.8]);
    expect(cloudVisibility(sceneWith({ eye: [60, 0, -20] }))).toBe(0);
  });

  test("the two fades multiply", () => {
    expect(cloudVisibility(sceneWith({ zoom: 4.5, eye: [0, 0, ((0.035 + 0.19) / 2) * 100] }))).toBeCloseTo(0.25, 12);
  });
});

describe("cloudDriftAngle", () => {
  test("once round in a period", () => {
    expect(cloudDriftAngle(0)).toBe(0);
    expect(cloudDriftAngle(cloudDriftPeriodSeconds / 4)).toBeCloseTo(Math.PI / 2, 12);
    expect(cloudDriftAngle(cloudDriftPeriodSeconds * 3 + cloudDriftPeriodSeconds / 2)).toBeCloseTo(Math.PI, 9);
    expect(cloudDriftPeriodSeconds).toBe(1800);
  });
});

describe("the cloud uniform", () => {
  test("mirrors Clouds in clouds.wgsl field for field", () => {
    const body = /struct Clouds \{([^}]*)\}/.exec(cloudSource)![1]!;
    const fields = [...body.matchAll(/^\s*(\w+): (\w+),/gm)].map((m) => [m[1], m[2]]);
    expect(fields).toEqual([
      ["rays", "mat4x4f"],
      ["eyeAndVisibility", "vec4f"],
      ["lightAndStrength", "vec4f"],
      ["nightColorAndSoftness", "vec4f"],
      ["rotationAndCoverage", "vec4f"],
    ]);
    expect([L.rays, L.eyeAndVisibility, L.lightAndStrength, L.nightColorAndSoftness, L.rotationAndCoverage, L.byteLength]).toEqual([0, 64, 80, 96, 112, 128]);
    expect(cloudSource).toContain("@group(0) @binding(0) var<uniform> clouds: Clouds;");
    expect(cloudSource).toContain("@group(0) @binding(1) var cloudMask: texture_cube<f32>;");
    expect(cloudSource).toContain("@group(0) @binding(2) var cloudSampler: sampler;");
  });

  test("packs the eye, the visibility, the drift and the coverage", () => {
    const target = new Float32Array(L.byteLength / 4).fill(7);
    const globe = { panX: 0.3, panY: -0.2, radius: 100, transition: 0 };
    const scene = sceneWith({ globe, eye: [30, -40, 150] });
    expect(writeCloudUniform(target, scene, 0.6, 0.4, cloudDriftPeriodSeconds / 6)).toBe(true);
    // The eye from the centre, in radii, turned into the earth-fixed frame by the pan rotation.
    const rotation = GlobeSunDirection.globeRotationMatrix(globe);
    const eye = mat4TransformVec4(rotation, [0.3, -0.4, 2.5, 0]);
    const e = L.eyeAndVisibility / 4;
    expect([...target.slice(e, e + 4)]).toEqual([f32(eye[0]), f32(eye[1]), f32(eye[2]), f32(0.6)]);
    expect(Math.hypot(target[e]!, target[e + 1]!, target[e + 2]!)).toBeCloseTo(Math.hypot(0.3, 0.4, 2.5), 6);
    const r = L.rotationAndCoverage / 4;
    expect([...target.slice(r, r + 4)]).toEqual([f32(Math.cos(Math.PI / 3)), f32(Math.sin(Math.PI / 3)), f32(0.4), 0]);
    // A coverage over 1 is held at 1.
    writeCloudUniform(target, scene, 0.6, 3, 0);
    expect([...target.slice(r, r + 4)]).toEqual([1, 0, 1, 0]);
  });

  test("the light is the globe's, with the sun in its earth-fixed direction whichever way the globe is turned", () => {
    const light = globeLightSettings({ isEnabled: true, strength: 0.8, subsolarLatitudeDegrees: 20, subsolarLongitudeDegrees: 75 });
    const sun = GlobeSunDirection.earthDirection(20, 75);
    const expected = GlobeLight.resolve(light, sun, "spherical", 0, 2);
    expect(expected.lightAndStrength[3]).toBeCloseTo(0.8, 12);
    for (const panX of [0, 0.4, -0.9]) {
      const target = new Float32Array(L.byteLength / 4);
      writeCloudUniform(target, sceneWith({ light, zoom: 2, globe: { panX, panY: 0.3, radius: 100, transition: 0 } }), 1, 0.5, 0);
      expect([...target.slice(L.lightAndStrength / 4, L.lightAndStrength / 4 + 4)]).toEqual(expected.lightAndStrength.map(f32));
      expect([...target.slice(L.nightColorAndSoftness / 4, L.nightColorAndSoftness / 4 + 4)]).toEqual(expected.nightColorAndSoftness.map(f32));
    }
    // The light is gone as the tiles' is: off, and as the unroll starts.
    const target = new Float32Array(L.byteLength / 4);
    writeCloudUniform(target, sceneWith({ light, zoom: 2, lightTransition: GlobeLight.morphFadeOutEnd }), 1, 0.5, 0);
    expect(target[L.lightAndStrength / 4 + 3]).toBe(0);
    writeCloudUniform(target, sceneWith({ light: globeLightSettings({ isEnabled: false }), zoom: 2 }), 1, 0.5, 0);
    expect(target[L.lightAndStrength / 4 + 3]).toBe(0);
  });

  test("the projection leaves the drift alone, and the drift the projection: a tick rewrites only what moves", () => {
    const target = new Float32Array(L.byteLength / 4).fill(7);
    const scene = sceneWith({ eye: [30, -40, 150] });
    expect(writeCloudProjection(target, scene, 0.6)).toBe(true);
    const r = L.rotationAndCoverage / 4;
    expect([...target.slice(r, r + 4)]).toEqual([7, 7, 7, 7]);
    const projected = [...target.slice(0, r)];
    writeCloudDrift(target, 300, 0.4);
    expect([...target.slice(0, r)]).toEqual(projected);
    expect(target[r + 2]).toBe(f32(0.4));
  });

  test("a camera with no inverse writes nothing", () => {
    const target = new Float32Array(L.byteLength / 4).fill(7);
    expect(writeCloudUniform(target, sceneWith({ projectionView: new Float64Array(16) }), 1, 0.5, 0)).toBe(false);
    expect([...target]).toEqual(new Array(32).fill(7));
  });

  test("the rays of a pixel point from the eye at the tile direction the globe draws there", () => {
    const cameras = [
      cameraScene([0.5, 0.5], 1.5, 0, 0),
      cameraScene([0.71, 0.36], 2.5, 0.6, 0),
      cameraScene([0.12, 0.64], 3.2, -1.1, 0.5),
    ];
    for (const { scene, constants } of cameras) {
      expect(scene.surface).toBe("spherical");
      const target = new Float32Array(L.byteLength / 4);
      expect(writeCloudUniform(target, scene, 1, 0.5, 0)).toBe(true);
      // As the shader reads them: f32, column-major.
      const rays = Float64Array.from(target.slice(0, 16));
      const e = L.eyeAndVisibility / 4;
      const eye = [target[e]!, target[e + 1]!, target[e + 2]!] as const;
      // The earth-fixed direction of the view's centre, and directions round it.
      const latitude = scene.globe.panY * ImmersiveMapProjection.maxMercatorLatitude;
      const longitude = -scene.globe.panX * Math.PI;
      let checked = 0;
      for (const [dLatitude, dLongitude] of [[0, 0], [0.12, 0], [-0.1, 0.15], [0.05, -0.2], [-0.15, -0.1]] as const) {
        const [lat, lon] = [latitude + dLatitude, longitude + dLongitude];
        const d = [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)] as const;
        // Where the globe's vertex stage draws this direction (globe.wgsl: sphereClip * vec4(direction, 1)).
        const clip = mat4TransformVec4(constants.sphereClip, [d[0], d[1], d[2], 1]);
        expect(clip[3]).toBeGreaterThan(0);
        const ndc = [clip[0] / clip[3], clip[1] / clip[3]] as const;
        if (Math.abs(ndc[0]) > 1 || Math.abs(ndc[1]) > 1) continue;
        // The side of the planet facing the eye.
        const toPoint = [d[0] - eye[0], d[1] - eye[1], d[2] - eye[2]] as const;
        if (toPoint[0] * d[0] + toPoint[1] * d[1] + toPoint[2] * d[2] >= 0) continue;
        // What the cloud vertex stage hands the fragment for that pixel (clouds.wgsl: rays * vec4(clip, 1, 1)).
        const ray = mat4TransformVec4(rays, [ndc[0], ndc[1], 1, 1]);
        const rayLength = Math.hypot(ray[0], ray[1], ray[2]);
        const pointLength = Math.hypot(...toPoint);
        for (let axis = 0; axis < 3; axis++) expect(ray[axis]! / rayLength).toBeCloseTo(toPoint[axis]! / pointLength, 4);
        checked++;
      }
      expect(checked).toBeGreaterThanOrEqual(3);
    }
  });
});
