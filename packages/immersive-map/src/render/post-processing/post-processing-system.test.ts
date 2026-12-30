// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The post-processing's plan against the Swift `PostProcessingSystem.plan`:
// which textures a combination of effects holds, what a frame and a kept
// tick draw, and when the kept pictures go.

import { describe, expect, test } from "vitest";
import { defaultAppState } from "../../configuration/view-settings.ts";
import { type FakeTexture, makeFakeDevice } from "../../testing/fake-gpu.ts";
import { postProcessingSettings } from "../../testing/day-settings.ts";
import type { PostProcessingEffect, PostProcessingEffectPlan, PostProcessingFrame, PostProcessingFrameSettings, PostProcessingScene, PostProcessingTick } from "./post-processing-effect.ts";
import { type PostProcessingCache, type PostProcessingFramePlan, PostProcessingSystem } from "./post-processing-system.ts";

const pass = {} as GPURenderPassEncoder;
const settings: PostProcessingFrameSettings = { ...postProcessingSettings(), ...defaultAppState.postProcessing };
const tick: PostProcessingTick = { time: 7, settings };

type Kind = "rewrite" | "addition" | "animation";

/** An effect of one kind that writes what it is asked into `log`. */
class FakeEffect implements PostProcessingEffect {
  enabled = true;
  seen = 1;
  /** Whether it can draw: a picture of its own may still be on its way. */
  ready = true;
  released = 0;
  frames: PostProcessingFrame[] = [];
  own: FakeTexture | undefined;

  constructor(
    readonly name: string,
    private readonly kind: Kind,
    private readonly log: string[],
    private readonly device: GPUDevice,
  ) {}

  isEnabled(): boolean {
    return this.enabled;
  }

  visibility(): number {
    return this.seen;
  }

  plan(frame: PostProcessingFrame): PostProcessingEffectPlan | undefined {
    this.frames.push(frame);
    if (!this.ready) return undefined;
    const { name, log } = this;
    switch (this.kind) {
      case "rewrite":
        return { kind: "rewrite", draw: (source, destination) => void log.push(`${name}: ${source.label} -> ${destination}`) };
      case "addition": {
        const own = (this.own ??= this.device.createTexture({ label: `${name} own`, size: [1, 1], format: "rgba16float", usage: 0 }) as unknown as FakeTexture);
        return {
          kind: "addition",
          passes: [{ label: `${name} pass`, target: own as unknown as GPUTexture, draw: () => void log.push(`${name}: make of ${frame.world.label}`) }],
          draw: () => void log.push(`${name}: add`),
        };
      }
      case "animation":
        return { kind: "animation", draw: (at) => void log.push(`${name}: at ${at.time}`) };
    }
  }

  releaseResources(): void {
    this.released++;
    if (this.own) this.own.destroyed = true;
    this.own = undefined;
  }
}

function make(kinds: readonly (readonly [string, Kind])[]) {
  const { device, textures } = makeFakeDevice();
  const log: string[] = [];
  const effects = kinds.map(([name, kind]) => new FakeEffect(name, kind, log, device));
  const carry = { draw: (_pass: GPURenderPassEncoder, source: GPUTexture, asOverlay = false) => void log.push(`carry ${source.label}${asOverlay ? " as overlay" : ""}`) };
  const system = new PostProcessingSystem(device, "bgra8unorm", effects, carry);
  /** The labels of the system's own textures still held. */
  const held = () => textures.filter((texture) => !texture.destroyed && texture.label.startsWith("post-processing")).map((texture) => texture.label.replace("post-processing ", ""));
  const plan = (cache: PostProcessingCache = "none", overrides: { settings?: PostProcessingFrameSettings; width?: number; height?: number; scene?: PostProcessingScene } = {}) =>
    system.plan({ settings: overrides.settings ?? settings, drawWidth: overrides.width ?? 800, drawHeight: overrides.height ?? 600, pixelsPerPoint: 2, scene: overrides.scene, cache });
  /** Runs a frame's passes and its output, and gives back what was drawn, pass by pass. */
  const draw = (framePlan: PostProcessingFramePlan, at: PostProcessingTick = tick) => {
    log.length = 0;
    const drawn: string[][] = [];
    for (const step of framePlan.passes) {
      step.draw(pass);
      drawn.push([`[${step.label} into ${step.target.label}${step.destination === "output" ? " with depth" : ""}]`, ...log.splice(0)]);
    }
    framePlan.drawOutput(at, pass);
    drawn.push(["[output]", ...log.splice(0)]);
    return drawn;
  };
  /** A later tick: the output alone. */
  const replay = (framePlan: PostProcessingFramePlan, time: number) => {
    log.length = 0;
    framePlan.drawOutput({ time, settings }, pass);
    return log.splice(0);
  };
  return { system, effects, textures, held, plan, draw, replay };
}

describe("PostProcessingSystem off", () => {
  test("no effect on: no plan, no texture, and each effect is told to let go", () => {
    const { effects, plan, textures } = make([["FXAA", "rewrite"], ["Clouds", "animation"]]);
    for (const effect of effects) effect.enabled = false;
    expect(plan("worldAndOverlay")).toBeUndefined();
    expect(textures).toEqual([]);
    expect(effects.map((effect) => effect.released)).toEqual([1, 1]);
    expect(effects.flatMap((effect) => effect.frames)).toEqual([]);
  });

  test("the master switch turns every effect off, whatever each one says", () => {
    const { effects, plan, held } = make([["FXAA", "rewrite"], ["Bloom", "addition"], ["Clouds", "animation"]]);
    expect(plan("worldAndOverlay")).toBeDefined();
    expect(held()).toEqual(["input", "overlay", "background"]);
    expect(effects[1]!.own).toBeDefined();
    expect(plan("worldAndOverlay", { settings: { ...settings, isEnabled: false } })).toBeUndefined();
    expect(held()).toEqual([]);
    expect(effects.map((effect) => effect.released)).toEqual([1, 1, 1]);
    expect(effects[1]!.own).toBeUndefined();
  });

  test("a frame of no size has no plan", () => {
    const { plan, textures } = make([["FXAA", "rewrite"]]);
    expect(plan("none", { width: 0 })).toBeUndefined();
    expect(plan("none", { height: 0.4 })).toBeUndefined();
    expect(textures).toEqual([]);
  });

  test("an effect out of sight is skipped and keeps what it holds", () => {
    const { effects, plan, held } = make([["Clouds", "animation"]]);
    effects[0]!.seen = 0;
    expect(plan("world")).toBeUndefined();
    expect(held()).toEqual([]);
    expect(effects[0]!.released).toBe(0);
    expect(effects[0]!.frames).toEqual([]);
  });

  test("an effect that cannot draw yet is let go, and alone leaves no plan", () => {
    const { effects, plan, held } = make([["Clouds", "animation"]]);
    effects[0]!.ready = false;
    expect(plan("world")).toBeUndefined();
    expect(held()).toEqual([]);
    expect(effects[0]!.released).toBe(1);
    effects[0]!.ready = true;
    expect(plan("world")?.isAnimated).toBe(true);
    expect(held()).toEqual(["input"]);
  });
});

describe("PostProcessingSystem with the scene moving (no cache)", () => {
  test("one rewrite reads the input and writes the frame's target: the input alone is held", () => {
    const { plan, draw, held } = make([["FXAA", "rewrite"]]);
    const framePlan = plan()!;
    expect(framePlan.input.label).toBe("post-processing input");
    expect([framePlan.input.width, framePlan.input.height]).toEqual([800, 600]);
    expect(framePlan.isAnimated).toBe(false);
    expect(framePlan.canReplay).toBe(false);
    expect(framePlan.overlay).toBeUndefined();
    expect(draw(framePlan)).toEqual([["[output]", "FXAA: post-processing input -> output"]]);
    expect(held()).toEqual(["input"]);
  });

  test("an addition alone: its passes, then the world carried and the addition over it", () => {
    const { plan, draw, held } = make([["Bloom", "addition"]]);
    expect(draw(plan()!)).toEqual([
      ["[Bloom pass into Bloom own]", "Bloom: make of post-processing input"],
      ["[output]", "carry post-processing input", "Bloom: add"],
    ]);
    expect(held()).toEqual(["input"]);
  });

  test("a rewrite, an addition and two animations: the order of the output", () => {
    const { plan, draw, held } = make([["FXAA", "rewrite"], ["Bloom", "addition"], ["Clouds", "animation"], ["Weather", "animation"]]);
    const framePlan = plan()!;
    expect(framePlan.isAnimated).toBe(true);
    expect(framePlan.canReplay).toBe(false);
    expect(draw(framePlan)).toEqual([
      ["[Bloom pass into Bloom own]", "Bloom: make of post-processing input"],
      ["[output]", "FXAA: post-processing input -> output", "Bloom: add", "Clouds: at 7", "Weather: at 7"],
    ]);
    // Nothing is kept for a scene that moves.
    expect(held()).toEqual(["input"]);
  });

  test("two rewrites hold one texture between them, three and more hold two and draw by turns", () => {
    const two = make([["A", "rewrite"], ["B", "rewrite"]]);
    expect(two.draw(two.plan()!)).toEqual([
      ["[A into post-processing intermediate 0]", "A: post-processing input -> texture"],
      ["[output]", "B: post-processing intermediate 0 -> output"],
    ]);
    expect(two.held()).toEqual(["input", "intermediate 0"]);

    const four = make([["A", "rewrite"], ["B", "rewrite"], ["C", "rewrite"], ["D", "rewrite"]]);
    expect(four.draw(four.plan()!)).toEqual([
      ["[A into post-processing intermediate 0]", "A: post-processing input -> texture"],
      ["[B into post-processing intermediate 1]", "B: post-processing intermediate 0 -> texture"],
      ["[C into post-processing intermediate 0]", "C: post-processing intermediate 1 -> texture"],
      ["[output]", "D: post-processing intermediate 0 -> output"],
    ]);
    expect(four.held()).toEqual(["input", "intermediate 0", "intermediate 1"]);

    // One of the two goes: the texture between them goes with it.
    two.effects[0]!.enabled = false;
    two.plan();
    expect(two.held()).toEqual(["input"]);
  });

  test("the textures are kept from frame to frame, and made again for another size", () => {
    const { plan, textures, held } = make([["A", "rewrite"], ["B", "rewrite"]]);
    const first = plan()!;
    expect(plan()!.input).toBe(first.input);
    expect(textures.length).toBe(2);
    const resized = plan("none", { width: 1024, height: 512.9 })!;
    expect(resized.input).not.toBe(first.input);
    expect([resized.input.width, resized.input.height]).toEqual([1024, 512]);
    expect((first.input as unknown as FakeTexture).destroyed).toBe(true);
    expect(held()).toEqual(["input", "intermediate 0"]);
    expect(textures.filter((texture) => !texture.destroyed).every((texture) => texture.width === 1024 && texture.height === 512)).toBe(true);
  });

  test("an effect is handed the world, the frame's size and scale, the scene and its own visibility", () => {
    const { effects, plan } = make([["Clouds", "animation"]]);
    effects[0]!.seen = 0.4;
    const scene = { zoom: 3 } as PostProcessingScene;
    const framePlan = plan("none", { scene })!;
    expect(effects[0]!.frames).toEqual([{ world: framePlan.input, drawWidth: 800, drawHeight: 600, pixelsPerPoint: 2, settings, scene, visibility: 0.4 }]);
  });
});

describe("PostProcessingSystem with the scene at rest (a cache)", () => {
  test("static effects alone are never replayed and keep nothing more", () => {
    const { plan, held } = make([["FXAA", "rewrite"], ["Bloom", "addition"]]);
    const framePlan = plan("worldAndOverlay")!;
    expect(framePlan.isAnimated).toBe(false);
    expect(framePlan.canReplay).toBe(false);
    expect(framePlan.overlay).toBeUndefined();
    expect(held()).toEqual(["input"]);
  });

  test("an animation alone over a world with no overlay: the input is its background", () => {
    const { plan, draw, replay, held } = make([["Clouds", "animation"]]);
    const framePlan = plan("world")!;
    expect(framePlan.canReplay).toBe(true);
    expect(framePlan.overlay).toBeUndefined();
    expect(framePlan.passes).toEqual([]);
    expect(draw(framePlan)).toEqual([["[output]", "carry post-processing input", "Clouds: at 7"]]);
    expect(replay(framePlan, 9)).toEqual(["carry post-processing input", "Clouds: at 9"]);
    expect(held()).toEqual(["input"]);
  });

  test("an animation alone under an overlay: the overlay is kept, and carried over the effect", () => {
    const { plan, replay, held } = make([["Weather", "animation"]]);
    const framePlan = plan("worldAndOverlay")!;
    expect(framePlan.canReplay).toBe(true);
    expect(framePlan.overlay?.label).toBe("post-processing overlay");
    expect([framePlan.overlay!.width, framePlan.overlay!.height]).toEqual([800, 600]);
    expect(framePlan.passes).toEqual([]);
    expect(replay(framePlan, 9)).toEqual(["carry post-processing input", "Weather: at 9", "carry post-processing overlay as overlay"]);
    expect(held()).toEqual(["input", "overlay"]);
  });

  test("an animation with static effects: they are drawn once into the background, and a tick draws none of them", () => {
    const { plan, draw, replay, held } = make([["FXAA", "rewrite"], ["Bloom", "addition"], ["Clouds", "animation"], ["Weather", "animation"]]);
    const framePlan = plan("worldAndOverlay")!;
    expect(framePlan.canReplay).toBe(true);
    expect(draw(framePlan)).toEqual([
      ["[Bloom pass into Bloom own]", "Bloom: make of post-processing input"],
      ["[Static effects into post-processing background with depth]", "FXAA: post-processing input -> output", "Bloom: add"],
      ["[output]", "carry post-processing background", "Clouds: at 7", "Weather: at 7", "carry post-processing overlay as overlay"],
    ]);
    expect(replay(framePlan, 8)).toEqual(["carry post-processing background", "Clouds: at 8", "Weather: at 8", "carry post-processing overlay as overlay"]);
    expect(held()).toEqual(["input", "overlay", "background"]);
  });

  test("the background is kept for an addition alone too, and not for an animation alone", () => {
    const withAddition = make([["Bloom", "addition"], ["Clouds", "animation"]]);
    expect(withAddition.draw(withAddition.plan("world")!)).toEqual([
      ["[Bloom pass into Bloom own]", "Bloom: make of post-processing input"],
      ["[Static effects into post-processing background with depth]", "carry post-processing input", "Bloom: add"],
      ["[output]", "carry post-processing background", "Clouds: at 7"],
    ]);
    expect(withAddition.held()).toEqual(["input", "background"]);
  });

  test("with several rewrites the background takes the last one, read from the texture before it", () => {
    const { plan, draw, held } = make([["A", "rewrite"], ["B", "rewrite"], ["Clouds", "animation"]]);
    expect(draw(plan("world")!)).toEqual([
      ["[A into post-processing intermediate 0]", "A: post-processing input -> texture"],
      ["[Static effects into post-processing background with depth]", "B: post-processing intermediate 0 -> output"],
      ["[output]", "carry post-processing background", "Clouds: at 7"],
    ]);
    expect(held()).toEqual(["input", "intermediate 0", "background"]);
  });

  test("a tick reads the settings and the time it is given, not the plan's", () => {
    const { effects, plan } = make([["Clouds", "animation"]]);
    const seen: PostProcessingTick[] = [];
    effects[0]!.plan = () => ({ kind: "animation", draw: (at) => void seen.push(at) });
    const framePlan = plan("world")!;
    const later: PostProcessingTick = { time: 99, settings: { ...settings, cloudCoverage: 0.9 } };
    framePlan.drawOutput(later, pass);
    expect(seen).toEqual([later]);
  });
});

describe("PostProcessingSystem lets the kept pictures go", () => {
  test("when the scene moves again", () => {
    const { plan, held } = make([["FXAA", "rewrite"], ["Clouds", "animation"]]);
    plan("worldAndOverlay");
    expect(held()).toEqual(["input", "overlay", "background"]);
    const moving = plan("none")!;
    expect(moving.canReplay).toBe(false);
    expect(moving.overlay).toBeUndefined();
    expect(held()).toEqual(["input"]);
  });

  test("when the overlay empties, and when the moving effect goes or leaves sight", () => {
    const { effects, plan, held } = make([["FXAA", "rewrite"], ["Clouds", "animation"]]);
    plan("worldAndOverlay");
    plan("world");
    expect(held()).toEqual(["input", "background"]);
    effects[1]!.seen = 0;
    expect(plan("worldAndOverlay")!.canReplay).toBe(false);
    expect(held()).toEqual(["input"]);
    effects[1]!.seen = 1;
    plan("worldAndOverlay");
    expect(held()).toEqual(["input", "overlay", "background"]);
    effects[1]!.enabled = false;
    plan("worldAndOverlay");
    expect(held()).toEqual(["input"]);
  });

  test("when the static effects go, the background goes and the overlay stays", () => {
    const { effects, plan, held } = make([["FXAA", "rewrite"], ["Clouds", "animation"]]);
    const first = plan("worldAndOverlay")!;
    effects[0]!.enabled = false;
    const second = plan("worldAndOverlay")!;
    expect(second.overlay).toBe(first.overlay);
    expect(held()).toEqual(["input", "overlay"]);
  });

  test("a kept scene keeps its pictures from one resting frame to the next, and remakes them all for another size", () => {
    const { plan, textures, held } = make([["FXAA", "rewrite"], ["Clouds", "animation"]]);
    const first = plan("worldAndOverlay")!;
    const again = plan("worldAndOverlay")!;
    expect(again.overlay).toBe(first.overlay);
    expect(textures.length).toBe(3);
    const resized = plan("worldAndOverlay", { width: 400, height: 300 })!;
    expect(resized.overlay).not.toBe(first.overlay);
    expect(held()).toEqual(["input", "overlay", "background"]);
    expect(textures.filter((texture) => !texture.destroyed).every((texture) => texture.width === 400 && texture.height === 300)).toBe(true);
    expect(textures.filter((texture) => texture.destroyed).length).toBe(3);
  });

  test("releaseResources lets go of everything, the effects' own included, and the next frame makes it again", () => {
    const { system, effects, plan, held, textures } = make([["Bloom", "addition"], ["Clouds", "animation"]]);
    plan("worldAndOverlay");
    system.releaseResources();
    expect(textures.every((texture) => texture.destroyed)).toBe(true);
    expect(effects.map((effect) => effect.released)).toEqual([1, 1]);
    plan("worldAndOverlay");
    expect(held()).toEqual(["input", "overlay", "background"]);
  });
});

describe("PostProcessingSystem.standardEffects", () => {
  test("the engine's effects in the order they run, none of which makes anything until a frame needs it", () => {
    const { device, textures, buffers } = makeFakeDevice();
    const effects = PostProcessingSystem.standardEffects({ device, colorFormat: "bgra8unorm", overlayDepthFormat: "depth32float" }, () => undefined);
    expect(effects.map((effect) => effect.name)).toEqual(["FXAA", "Bloom", "Clouds", "Weather"]);
    expect(textures).toEqual([]);
    expect(buffers).toEqual([]);
  });
});
