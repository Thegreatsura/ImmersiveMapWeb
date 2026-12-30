// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The engine's effects against the Swift `FXAAEffect`, `BloomEffect`,
// `CloudEffect` and `WeatherEffect`: what each plans of a frame, what it
// draws, and what it holds and lets go.

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { defaultAppState } from "../../../configuration/view-settings.ts";
import { mat4Identity } from "../../../math/matrix.ts";
import { globeLightSettings, postProcessingSettings, presentationSettings } from "../../../testing/day-settings.ts";
import { makeFakeDevice, makeFakePass } from "../../../testing/fake-gpu.ts";
import type { PostProcessingFrame, PostProcessingFrameSettings, PostProcessingScene } from "../post-processing-effect.ts";
import { postProcessingBlendState } from "../post-processing-pipeline-states.ts";
import bloomSource from "../shaders/bloom.wgsl?raw";
import fxaaSource from "../shaders/fxaa.wgsl?raw";
import { BloomEffect } from "./bloom-effect.ts";
import { CloudEffect } from "./cloud-effect.ts";
import { cloudDriftPeriodSeconds, CloudUniformLayout } from "./cloud-projection.ts";
import { FXAAEffect } from "./fxaa-effect.ts";
import { WeatherEffect } from "./weather-effect.ts";
import { WeatherUniformLayout } from "./weather-projection.ts";

const f32 = Math.fround;

const withValues = (values: Partial<PostProcessingFrameSettings> = {}): PostProcessingFrameSettings => ({ ...postProcessingSettings(), ...defaultAppState.postProcessing, ...values });

function makeBuild() {
  const fake = makeFakeDevice();
  const pipelines: GPURenderPipelineDescriptor[] = [];
  const createRenderPipeline = fake.device.createRenderPipeline.bind(fake.device);
  fake.device.createRenderPipeline = (descriptor) => {
    pipelines.push(descriptor);
    return createRenderPipeline(descriptor);
  };
  const build = { device: fake.device, colorFormat: "bgra8unorm" as const, overlayDepthFormat: "depth32float" as const };
  const world = fake.device.createTexture({ label: "world", size: [800, 600], format: "bgra8unorm", usage: 0 });
  const frame = (overrides: Partial<PostProcessingFrame> = {}): PostProcessingFrame => ({ world, drawWidth: 800, drawHeight: 600, pixelsPerPoint: 1, settings: withValues(), scene: undefined, visibility: 1, ...overrides });
  /** The last values written to the buffer of a label, as floats. */
  const written = (label: string): number[] => [...new Float32Array(fake.writes.filter((write) => write.buffer.label === label).at(-1)!.data)];
  return { ...fake, build, pipelines, world, frame, written };
}

const globeScene = (overrides: Partial<PostProcessingScene> = {}): PostProcessingScene => ({
  surface: "spherical",
  globe: { panX: 0, panY: 0, radius: 100, transition: 0 },
  flat: { pan: [0, 0], renderMapSize: 0 },
  eye: [0, 0, 200],
  projectionView: mat4Identity(),
  light: globeLightSettings(),
  zoom: 1,
  lightTransition: 0,
  presentation: presentationSettings({ isGlobeEnabled: true, automaticTransitionStartZoom: 5, automaticTransitionSpan: 1 }),
  ...overrides,
});

const flatScene = (overrides: Partial<PostProcessingScene> = {}): PostProcessingScene =>
  globeScene({ surface: "flat", flat: { pan: [0, 0], renderMapSize: 4096 }, eye: [0, 0, 100], zoom: 12, ...overrides });

describe("FXAAEffect", () => {
  test("is on by its switch, and makes nothing until a frame needs it", () => {
    const { build, pipelines } = makeBuild();
    const effect = new FXAAEffect(build);
    expect(effect.isEnabled(withValues({ fxaaEnabled: true }))).toBe(true);
    expect(effect.isEnabled(withValues({ fxaaEnabled: false }))).toBe(false);
    expect(pipelines).toEqual([]);
  });

  test("rewrites the picture in one draw, by the pipeline of the place it lands in", () => {
    const { build, world, pipelines } = makeBuild();
    const effect = new FXAAEffect(build);
    const plan = effect.plan();
    expect(plan.kind).toBe("rewrite");
    if (plan.kind !== "rewrite") return;
    const { pass, plainDraws } = makeFakePass();
    plan.draw(world, "texture", pass);
    plan.draw(world, "output", pass);
    expect(plainDraws.map((draw) => [draw.pipeline, draw.vertexCount])).toEqual([
      ["fxaa into a texture", 3],
      ["fxaa", 3],
    ]);
    // The pipelines are made once.
    effect.plan();
    expect(pipelines.length).toBe(2);
    expect(fxaaSource).toMatch(/fn postProcessingVertex\(/);
    expect(fxaaSource).toMatch(/fn fxaaFragment\(/);
  });
});

describe("BloomEffect", () => {
  test("is on by its switch and an intensity over zero", () => {
    const { build } = makeBuild();
    const effect = new BloomEffect(build);
    expect(effect.isEnabled(withValues({ bloomEnabled: true, bloomIntensity: 0.5 }))).toBe(true);
    expect(effect.isEnabled(withValues({ bloomEnabled: false, bloomIntensity: 0.5 }))).toBe(false);
    expect(effect.isEnabled(withValues({ bloomEnabled: true, bloomIntensity: 0 }))).toBe(false);
  });

  test("five passes over small half-float textures of its own, then the glow added over the picture", () => {
    const { build, frame, textures, written } = makeBuild();
    const effect = new BloomEffect(build);
    const plan = effect.plan(frame({ settings: withValues({ bloomThreshold: 0.8, bloomScatter: 0.6, bloomIntensity: 0.4 }) }));
    expect(plan.kind).toBe("addition");
    if (plan.kind !== "addition") return;
    expect(plan.passes.map((step) => [step.label, step.target.label, step.target.width, step.target.height, step.destination])).toEqual([
      ["Bloom prefilter", "bloom down 0", 200, 150, undefined],
      ["Bloom down 1", "bloom down 1", 100, 75, undefined],
      ["Bloom down 2", "bloom down 2", 50, 38, undefined],
      ["Bloom up 1", "bloom up 1", 100, 75, undefined],
      ["Bloom up 0", "bloom up 0", 200, 150, undefined],
    ]);
    const own = textures.filter((texture) => texture.label.startsWith("bloom"));
    expect(own.length).toBe(5);
    expect(own.every((texture) => texture.format === "rgba16float")).toBe(true);
    const { pass, plainDraws } = makeFakePass();
    for (const step of plan.passes) step.draw(pass);
    plan.draw(pass);
    expect(plainDraws.map((draw) => draw.pipeline)).toEqual(["bloom prefilter", "bloom down", "bloom down", "bloom up", "bloom up", "bloom add"]);
    expect(written("bloom")).toEqual([f32(0.8), f32(0.6), f32(0.4), 1]);
  });

  test("the glow is only ever added: the picture under it is carried by the system", () => {
    const { build, frame, pipelines } = makeBuild();
    new BloomEffect(build).plan(frame());
    const add = pipelines.find((pipeline) => pipeline.label === "bloom add")!;
    expect(add.fragment!.entryPoint).toBe("bloomAddFragment");
    expect([...add.fragment!.targets][0]).toEqual({ format: "bgra8unorm", blend: postProcessingBlendState("add") });
    expect(add.depthStencil?.format).toBe("depth32float");
    for (const entry of ["bloomVertex", "bloomPrefilterFragment", "bloomDownFragment", "bloomUpFragment", "bloomAddFragment"]) expect(bloomSource).toContain(`fn ${entry}(`);
    expect(bloomSource).not.toContain("bloomCompositeFragment");
    expect(pipelines.map((pipeline) => pipeline.fragment!.entryPoint)).toEqual(["bloomPrefilterFragment", "bloomDownFragment", "bloomUpFragment", "bloomAddFragment"]);
  });

  test("its textures are kept from frame to frame, follow another world, and go when it is let go", () => {
    const { build, device, frame, textures, writes } = makeBuild();
    const effect = new BloomEffect(build);
    effect.plan(frame());
    effect.plan(frame());
    expect(textures.filter((texture) => texture.label.startsWith("bloom")).length).toBe(5);
    // The values are written when one of them changes.
    expect(writes.length).toBe(1);
    effect.plan(frame({ settings: withValues({ bloomIntensity: 0.9 }) }));
    expect(writes.length).toBe(2);
    const resized = device.createTexture({ label: "world", size: [401, 301], format: "bgra8unorm", usage: 0 });
    const plan = effect.plan(frame({ world: resized }));
    const live = textures.filter((texture) => texture.label.startsWith("bloom") && !texture.destroyed);
    expect(live.length).toBe(5);
    expect(textures.filter((texture) => texture.label.startsWith("bloom") && texture.destroyed).length).toBe(5);
    if (plan.kind === "addition") expect(plan.passes.map((step) => [step.target.width, step.target.height])).toEqual([[101, 76], [51, 38], [26, 19], [51, 38], [101, 76]]);
    effect.releaseResources();
    expect(textures.filter((texture) => texture.label.startsWith("bloom")).every((texture) => texture.destroyed)).toBe(true);
  });
});

describe("CloudEffect", () => {
  const cover = new Uint8Array(readFileSync(new URL("../../../../assets/blue_marble_clouds.ktx", import.meta.url)));
  const respond = (bytes: Uint8Array, ok = true) => vi.fn(async () => ({ ok, status: ok ? 200 : 404, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }));
  /** Lets a fetch that has been answered land. */
  const landed = async () => {
    for (let turn = 0; turn < 8; turn++) await Promise.resolve();
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("is on by the settings' clouds, and seen only over the globe", () => {
    const { build } = makeBuild();
    const effect = new CloudEffect(build, () => undefined);
    expect(effect.isEnabled(withValues({ cloudsEnabled: true, cloudCoverage: 0.5 }))).toBe(true);
    expect(effect.isEnabled(withValues({ cloudsEnabled: false, cloudCoverage: 0.5 }))).toBe(false);
    expect(effect.isEnabled(withValues({ cloudsEnabled: true, cloudCoverage: 0 }))).toBe(false);
    expect(effect.visibility(globeScene())).toBe(1);
    expect(effect.visibility(flatScene())).toBe(0);
    expect(effect.visibility(undefined)).toBe(0);
  });

  test("nothing is fetched or made until a frame needs the clouds, and the frame the cover lands in is asked for", async () => {
    const fetch = respond(cover);
    vi.stubGlobal("fetch", fetch);
    const { build, frame, textures, pipelines } = makeBuild();
    const onLoaded = vi.fn();
    const effect = new CloudEffect(build, onLoaded, "https://example.test/clouds.ktx");
    expect(fetch).not.toHaveBeenCalled();
    expect(effect.isLoading).toBe(false);
    // The frame goes on without clouds while the cover is on its way.
    expect(effect.plan(frame({ scene: globeScene() }))).toBeUndefined();
    expect(effect.isLoading).toBe(true);
    expect(effect.plan(frame({ scene: globeScene() }))).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith("https://example.test/clouds.ktx");
    expect(pipelines).toEqual([]);
    await landed();
    expect(effect.isLoading).toBe(false);
    expect(onLoaded).toHaveBeenCalledTimes(1);
    expect(textures.filter((texture) => texture.label === "Blue Marble clouds").map((texture) => texture.format)).toEqual(["r8unorm"]);
    expect(effect.plan(frame({ scene: globeScene() }))?.kind).toBe("animation");
  });

  test("a tick draws the clouds over the map by its own time and coverage, over the projection of the plan", async () => {
    vi.stubGlobal("fetch", respond(cover));
    const { build, frame, pipelines, written } = makeBuild();
    const effect = new CloudEffect(build, () => undefined);
    effect.plan(frame({ scene: globeScene() }));
    await landed();
    const plan = effect.plan(frame({ scene: globeScene({ eye: [0, 0, 150] }), visibility: 0.6 }))!;
    if (plan.kind !== "animation") throw new Error("the clouds are an animation");
    const clouds = pipelines.find((pipeline) => pipeline.label === "clouds")!;
    expect([...clouds.fragment!.targets][0]).toEqual({ format: "bgra8unorm", blend: postProcessingBlendState("overMap") });
    expect(clouds.depthStencil).toEqual({ format: "depth32float", depthWriteEnabled: false, depthCompare: "always" });
    const { pass, plainDraws } = makeFakePass();
    plan.draw({ time: 0, settings: withValues({ cloudCoverage: 0.4 }) }, pass);
    const L = CloudUniformLayout;
    const first = written("clouds");
    expect(first.length).toBe(32);
    expect(first.slice(L.eyeAndVisibility / 4, L.eyeAndVisibility / 4 + 4)).toEqual([0, 0, 2.5, f32(0.6)]);
    expect(first.slice(L.rotationAndCoverage / 4)).toEqual([1, 0, f32(0.4), 0]);
    // A quarter of the way round later, with the slider moved: the projection is the plan's still.
    plan.draw({ time: cloudDriftPeriodSeconds / 4, settings: withValues({ cloudCoverage: 0.9 }) }, pass);
    const second = written("clouds");
    expect(second.slice(0, L.rotationAndCoverage / 4)).toEqual(first.slice(0, L.rotationAndCoverage / 4));
    expect(second[L.rotationAndCoverage / 4]).toBeCloseTo(0, 6);
    expect(second.slice(L.rotationAndCoverage / 4 + 1)).toEqual([1, f32(0.9), 0]);
    expect(plainDraws.map((draw) => [draw.pipeline, draw.vertexCount, draw.instanceCount])).toEqual([
      ["clouds", 3, 1],
      ["clouds", 3, 1],
    ]);
  });

  test("a frame with no scene, or a camera with no inverse, draws none", async () => {
    vi.stubGlobal("fetch", respond(cover));
    const { build, frame } = makeBuild();
    const effect = new CloudEffect(build, () => undefined);
    expect(effect.plan(frame())).toBeUndefined();
    expect(effect.isLoading).toBe(false);
    effect.plan(frame({ scene: globeScene() }));
    await landed();
    expect(effect.plan(frame({ scene: globeScene({ projectionView: new Float64Array(16) }) }))).toBeUndefined();
  });

  test("let go, the cover is destroyed, and comes back with the clouds", async () => {
    const fetch = respond(cover);
    vi.stubGlobal("fetch", fetch);
    const { build, frame, textures } = makeBuild();
    const effect = new CloudEffect(build, () => undefined);
    effect.plan(frame({ scene: globeScene() }));
    await landed();
    effect.releaseResources();
    expect(textures.filter((texture) => texture.label === "Blue Marble clouds").map((texture) => texture.destroyed)).toEqual([true]);
    expect(effect.plan(frame({ scene: globeScene() }))).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(2);
    await landed();
    expect(effect.plan(frame({ scene: globeScene() }))?.kind).toBe("animation");
    expect(textures.filter((texture) => texture.label === "Blue Marble clouds").map((texture) => texture.destroyed)).toEqual([true, false]);
  });

  test("a cover that lands after the effect is let go is taken, and goes with the next frame that has no use for it", async () => {
    vi.stubGlobal("fetch", respond(cover));
    const { build, frame, textures } = makeBuild();
    const effect = new CloudEffect(build, () => undefined);
    effect.plan(frame({ scene: globeScene() }));
    effect.releaseResources();
    await landed();
    expect(textures.filter((texture) => texture.label === "Blue Marble clouds").map((texture) => texture.destroyed)).toEqual([false]);
    // The system lets an effect that is off go on every frame it plans.
    effect.releaseResources();
    expect(textures.filter((texture) => texture.label === "Blue Marble clouds").map((texture) => texture.destroyed)).toEqual([true]);
  });

  test("a cover that lands after the renderer is gone makes nothing", async () => {
    vi.stubGlobal("fetch", respond(cover));
    const { build, frame, textures } = makeBuild();
    const onLoaded = vi.fn();
    const effect = new CloudEffect(build, onLoaded);
    effect.plan(frame({ scene: globeScene() }));
    effect.destroy();
    await landed();
    expect(textures.filter((texture) => texture.label === "Blue Marble clouds")).toEqual([]);
    expect(onLoaded).not.toHaveBeenCalled();
    expect(effect.plan(frame({ scene: globeScene() }))).toBeUndefined();
  });

  test("a cover that cannot be loaded says why, once, and the map goes on without clouds", async () => {
    for (const fetch of [respond(cover, false), respond(new Uint8Array(64))]) {
      vi.stubGlobal("fetch", fetch);
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const { build, frame } = makeBuild();
      const effect = new CloudEffect(build, () => undefined);
      effect.plan(frame({ scene: globeScene() }));
      await landed();
      expect(effect.isLoading).toBe(false);
      expect(error).toHaveBeenCalledTimes(1);
      expect(effect.plan(frame({ scene: globeScene() }))).toBeUndefined();
      expect(fetch).toHaveBeenCalledTimes(1);
      error.mockRestore();
    }
  });
});

describe("WeatherEffect", () => {
  test("is on by rain or snow of some intensity, and seen only on the flat map", () => {
    const { build, pipelines } = makeBuild();
    const effect = new WeatherEffect(build);
    expect(effect.isEnabled(withValues())).toBe(false);
    expect(effect.isEnabled(withValues({ weather: "rain" }))).toBe(true);
    expect(effect.isEnabled(withValues({ weather: "snow", weatherIntensity: 0 }))).toBe(false);
    expect(effect.visibility(flatScene())).toBe(1);
    expect(effect.visibility(flatScene({ zoom: 6.5 }))).toBe(0.5);
    expect(effect.visibility(globeScene())).toBe(0);
    expect(pipelines).toEqual([]);
  });

  test("one instanced strip: the sky's tint and the particles, over the map", () => {
    const { build, frame, pipelines, written } = makeBuild();
    const effect = new WeatherEffect(build);
    const plan = effect.plan(frame({ drawWidth: 1600, drawHeight: 1200, pixelsPerPoint: 2, scene: flatScene(), visibility: 0.5 }));
    if (plan.kind !== "animation") throw new Error("the weather is an animation");
    expect(pipelines.map((pipeline) => pipeline.label)).toEqual(["weather"]);
    const weather = pipelines[0]!;
    expect(weather.primitive).toEqual({ topology: "triangle-strip" });
    expect([...weather.fragment!.targets][0]).toEqual({ format: "bgra8unorm", blend: postProcessingBlendState("overMap") });
    expect(weather.depthStencil).toEqual({ format: "depth32float", depthWriteEnabled: false, depthCompare: "always" });
    expect([weather.vertex.entryPoint, weather.fragment!.entryPoint]).toEqual(["weatherVertex", "weatherFragment"]);

    const { pass, plainDraws } = makeFakePass();
    plan.draw({ time: 128, settings: withValues({ weather: "rain", weatherIntensity: 0.7, weatherWind: 0.25 }) }, pass);
    // The field of 800 by 600 points with its margin: 2958 drops at 0.7, and the sky.
    expect(plainDraws).toMatchObject([{ pipeline: "weather", vertexCount: 4, instanceCount: 2959 }]);
    const L = WeatherUniformLayout;
    const values = written("weather");
    expect(values.length).toBe(28);
    expect(values.slice(L.sizeScaleAndPhase / 4, L.sizeScaleAndPhase / 4 + 4)).toEqual([800, 600, 2, 0.25]);
    expect(values.slice(L.intensityWindVisibilityAndSnow / 4, L.intensityWindVisibilityAndSnow / 4 + 4)).toEqual([f32(0.7), 0.25, 0.5, 0]);
    expect(values.slice(L.marginAndLoop / 4)).toEqual([24, 512, 0, 0]);
    expect(values.slice(L.inverseField / 4, L.inverseField / 4 + 4)).toEqual([f32(1 / 848), f32(1 / 648), f32(1 / f32(1 - f32(0.24))), 0]);
  });

  test("a tick follows the live controls over the kept projection: the kind, the intensity, the wind and the time", () => {
    const { build, frame, written } = makeBuild();
    const effect = new WeatherEffect(build);
    const plan = effect.plan(frame({ scene: flatScene() }));
    if (plan.kind !== "animation") return;
    const { pass, plainDraws } = makeFakePass();
    plan.draw({ time: 0, settings: withValues({ weather: "rain", weatherIntensity: 1, weatherWind: 0 }) }, pass);
    const first = written("weather");
    plan.draw({ time: 256, settings: withValues({ weather: "snow", weatherIntensity: 3, weatherWind: -7 }) }, pass);
    const second = written("weather");
    const L = WeatherUniformLayout;
    expect(second.slice(0, L.sizeScaleAndPhase / 4)).toEqual(first.slice(0, L.sizeScaleAndPhase / 4));
    expect(second[L.sizeScaleAndPhase / 4 + 3]).toBe(0.5);
    expect(second.slice(L.intensityWindVisibilityAndSnow / 4, L.intensityWindVisibilityAndSnow / 4 + 4)).toEqual([1, -1, 1, 1]);
    expect(plainDraws.map((draw) => draw.instanceCount)).toEqual([Math.floor((3 * 848 * 648) / 390) + 1, Math.floor((3 * 848 * 648) / 570) + 1]);
  });

  test("the camera carries the field from one plan to the next, and letting go forgets it", () => {
    const { build, frame, written } = makeBuild();
    const effect = new WeatherEffect(build);
    const projectionView = new Float64Array(16);
    projectionView[0] = 1;
    const tick = { time: 0, settings: withValues({ weather: "rain" }) };
    const { pass } = makeFakePass();
    const offsetAfter = (pan: number): number => {
      const plan = effect.plan(frame({ scene: flatScene({ projectionView, flat: { pan: [pan, 0], renderMapSize: 4096 } }) }));
      if (plan.kind === "animation") plan.draw(tick, pass);
      return written("weather")[WeatherUniformLayout.offsetAndNear / 4]!;
    };
    expect(offsetAfter(0)).toBe(0);
    const moved = offsetAfter(0.001);
    expect(moved).not.toBe(0);
    expect(offsetAfter(0.001)).toBe(moved);
    effect.releaseResources();
    expect(offsetAfter(0.5)).toBe(0);
  });

  test("with no scene the rain falls straight down the screen", () => {
    const { build, frame, written } = makeBuild();
    const plan = new WeatherEffect(build).plan(frame());
    const { pass } = makeFakePass();
    if (plan.kind === "animation") plan.draw({ time: 0, settings: withValues({ weather: "rain" }) }, pass);
    expect(written("weather").slice(0, 12)).toEqual([0, 1, 0, 1, 1, 0, 0, 0, 0, 0, 0, f32(0.24)]);
  });
});
