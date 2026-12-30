// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The frame's passes round the post-processing, against the Swift
// `RenderPassGraph` and `RenderFramePassEncoder`: where the world is drawn,
// where the overlay's layers land, and what a tick of an animation encodes.

import { describe, expect, test } from "vitest";
import { makeFakeDevice, makeFakePass } from "../testing/fake-gpu.ts";
import type { GpuContext } from "./core/gpu-context.ts";
import type { RenderLayer, RenderPassAvailability } from "./core/render-layer.ts";
import { type FrameContext, FrameEngine, type FrameSetup, type RenderSubsystem } from "./frame-engine.ts";
import type { PostProcessingTick } from "./post-processing/post-processing-effect.ts";
import type { PostProcessingFramePlan } from "./post-processing/post-processing-system.ts";

interface RecordedPass {
  readonly label: string;
  /** The label of the colour target, its load operation, and whether it resolves into another. */
  readonly target: string;
  readonly load: string;
  readonly resolve: string | undefined;
  readonly depth: string | undefined;
  /** What was drawn in the pass, in order. */
  readonly drawn: string[];
}

const availability: RenderPassAvailability = {
  renderSurfaceMode: "flat",
  labelsEnabled: false,
  pinsEnabled: false,
  debugOverlayEnabled: false,
  starfieldEnabled: false,
  sceneModelsEnabled: false,
  appLayersEnabled: false,
  tileGridEnabled: false,
};

function makeEngine() {
  const fake = makeFakeDevice();
  const passes: RecordedPass[] = [];
  let submits = 0;
  let current: RecordedPass | undefined;
  const view = (texture: { label: string }) => ({ label: texture.label });
  const device = Object.assign(fake.device, {
    createCommandEncoder: () => ({
      beginRenderPass(descriptor: GPURenderPassDescriptor) {
        const color = [...descriptor.colorAttachments][0]!;
        const recorded: RecordedPass = {
          label: descriptor.label ?? "",
          target: (color.view as unknown as { label: string }).label,
          load: color.loadOp,
          resolve: (color.resolveTarget as unknown as { label: string } | undefined)?.label,
          depth: (descriptor.depthStencilAttachment?.view as unknown as { label: string } | undefined)?.label,
          drawn: [],
        };
        passes.push(recorded);
        current = recorded;
        return { ...makeFakePass().pass, end: () => undefined, setViewport: () => undefined, setScissorRect: () => undefined };
      },
      finish: () => ({}),
    }),
  });
  (device.queue as unknown as { submit: () => void }).submit = () => void submits++;
  const gpu = { device, adapterInfo: {}, capabilities: { timestampQuery: false }, colorFormat: "bgra8unorm", depthStencilFormat: "depth24plus-stencil8" } as unknown as GpuContext;
  const drawable = { label: "drawable", width: 800, height: 600, createView: () => view({ label: "drawable" }) };
  const context = { configure: () => undefined, getCurrentTexture: () => drawable } as unknown as GPUCanvasContext;
  const engine = new FrameEngine(gpu, context);
  const updates: string[] = [];
  /** A subsystem that owns layers, enables the overlay's when it has them, and writes what it draws. */
  const subsystem = (name: string, layers: RenderLayer[]): RenderSubsystem => ({
    name,
    layers,
    update: () => void updates.push(name),
    contributeAvailability: (a) => {
      if (layers.includes("labels")) a.labelsEnabled = true;
      if (layers.includes("pins")) a.pinsEnabled = true;
    },
    encode: (layer) => void current!.drawn.push(layer),
  });
  const frameContext = (frameNumber: number) => ({ frameNumber, drawWidth: 800, drawHeight: 600, pixelsPerPoint: 1, drawParameters: engine.drawParameters }) as unknown as FrameContext;
  const texture = (label: string) => device.createTexture({ label, size: [800, 600], format: "bgra8unorm", usage: 0 });
  const tick: PostProcessingTick = { time: 5, settings: {} as PostProcessingTick["settings"] };
  /** A plan whose draws write their names into the pass they are called in. */
  const plan = (options: { overlay?: boolean; background?: boolean } = {}): PostProcessingFramePlan => {
    const background = options.background ? texture("background") : undefined;
    return {
      input: texture("input"),
      passes: [
        { label: "Bloom prefilter", target: texture("bloom"), draw: () => void current!.drawn.push("bloom prefilter") },
        ...(background ? [{ label: "Static effects", target: background, destination: "output" as const, draw: () => void current!.drawn.push("static effects") }] : []),
      ],
      isAnimated: true,
      canReplay: options.background === true,
      overlay: options.overlay ? texture("overlay") : undefined,
      drawOutput: (at) => void current!.drawn.push(`output at ${at.time}`),
    };
  };
  const frame = (setup: Partial<FrameSetup> = {}) => {
    passes.length = 0;
    updates.length = 0;
    return engine.frame({ availability, sampleCount: 1, ...setup } as FrameSetup, 800, 600, frameContext);
  };
  return { engine, passes, updates, subsystem, frame, plan, tick, submits: () => submits };
}

describe("FrameEngine with no post-processing", () => {
  test("the world goes straight into the drawable, and the overlay's layers are drawn over it as it is", () => {
    const { engine, passes, subsystem, frame } = makeEngine();
    engine.register(subsystem("ground", ["flatMapSurface"]));
    engine.register(subsystem("labels", ["labels"]));
    expect(frame()).toBeUndefined();
    expect(passes.map((pass) => [pass.label, pass.target, pass.load, pass.drawn])).toEqual([
      ["world", "drawable", "clear", ["flatMapSurface"]],
      ["overlay", "drawable", "load", ["labels"]],
    ]);
    expect(passes[1]!.depth).toBe("overlay depth");
  });

  test("a plan asked for and not given is the same frame, and a frame with no overlay has no overlay pass", () => {
    const { engine, passes, subsystem, frame } = makeEngine();
    engine.register(subsystem("ground", ["flatMapSurface"]));
    const asked: boolean[] = [];
    expect(frame({ planPostProcessing: (hasOverlay) => void asked.push(hasOverlay) })).toBeUndefined();
    expect(asked).toEqual([false]);
    expect(passes.map((pass) => [pass.label, pass.target])).toEqual([["world", "drawable"]]);
  });
});

describe("FrameEngine with a post-processing plan", () => {
  test("the world goes into the plan's input, its passes run, and its output begins the overlay pass, under the layers", () => {
    const { engine, passes, subsystem, frame, plan, tick } = makeEngine();
    engine.register(subsystem("ground", ["flatMapSurface"]));
    engine.register(subsystem("labels", ["labels"]));
    engine.register(subsystem("pins", ["pins"]));
    const asked: boolean[] = [];
    const framePlan = plan();
    const returned = frame({
      planPostProcessing: (hasOverlay) => {
        asked.push(hasOverlay);
        return framePlan;
      },
      postProcessingTick: tick,
    });
    expect(returned).toBe(framePlan);
    expect(asked).toEqual([true]);
    expect(passes.map((pass) => [pass.label, pass.target, pass.load, pass.depth, pass.drawn])).toEqual([
      ["world", "input", "clear", "world depth-stencil", ["flatMapSurface"]],
      ["Bloom prefilter", "bloom", "clear", undefined, ["bloom prefilter"]],
      // The drawable is written whole by the output: nothing of it is loaded.
      ["overlay", "drawable", "clear", "overlay depth", ["output at 5", "labels", "pins"]],
    ]);
  });

  test("with several samples the world resolves into the plan's input", () => {
    const { engine, passes, subsystem, frame, plan, tick } = makeEngine();
    engine.register(subsystem("ground", ["flatMapSurface"]));
    frame({ sampleCount: 4, planPostProcessing: () => plan(), postProcessingTick: tick });
    expect([passes[0]!.label, passes[0]!.target, passes[0]!.resolve]).toEqual(["world", "world color", "input"]);
    expect(passes.at(-1)!.target).toBe("drawable");
  });

  test("the overlay pass is there for the output even when no layer is", () => {
    const { engine, passes, subsystem, frame, plan, tick } = makeEngine();
    engine.register(subsystem("ground", ["flatMapSurface"]));
    frame({ planPostProcessing: () => plan(), postProcessingTick: tick });
    expect(passes.at(-1)).toMatchObject({ label: "overlay", target: "drawable", load: "clear", drawn: ["output at 5"] });
  });

  test("a kept composite is drawn with the overlay's depth, by the output's pipelines", () => {
    const { engine, passes, subsystem, frame, plan, tick } = makeEngine();
    engine.register(subsystem("ground", ["flatMapSurface"]));
    frame({ planPostProcessing: () => plan({ background: true }), postProcessingTick: tick });
    expect(passes.map((pass) => [pass.label, pass.target, pass.depth])).toEqual([
      ["world", "input", "world depth-stencil"],
      ["Bloom prefilter", "bloom", undefined],
      ["Static effects", "background", "overlay depth"],
      ["overlay", "drawable", "overlay depth"],
    ]);
  });

  test("a kept overlay takes the layers, on transparent black, and the drawable takes the output alone", () => {
    const { engine, passes, subsystem, frame, plan, tick } = makeEngine();
    engine.register(subsystem("ground", ["flatMapSurface"]));
    engine.register(subsystem("labels", ["labels"]));
    engine.register(subsystem("pins", ["pins"]));
    frame({ planPostProcessing: () => plan({ overlay: true, background: true }), postProcessingTick: tick });
    expect(passes.map((pass) => [pass.label, pass.target, pass.load, pass.drawn])).toEqual([
      ["world", "input", "clear", ["flatMapSurface"]],
      ["Bloom prefilter", "bloom", "clear", ["bloom prefilter"]],
      ["Static effects", "background", "clear", ["static effects"]],
      ["overlay", "overlay", "clear", ["labels", "pins"]],
      ["postProcessing", "drawable", "clear", ["output at 5"]],
    ]);
    expect(passes[3]!.depth).toBe("overlay depth");
  });
});

describe("FrameEngine.animationFrame", () => {
  test("one pass into the drawable with the plan's output at the tick's time: no subsystem updates and no layer is drawn", () => {
    const { engine, passes, updates, subsystem, frame, plan, tick, submits } = makeEngine();
    engine.register(subsystem("ground", ["flatMapSurface"]));
    engine.register(subsystem("labels", ["labels"]));
    const framePlan = frame({ planPostProcessing: () => plan({ overlay: true, background: true }), postProcessingTick: tick })!;
    expect(updates).toEqual(["ground", "labels"]);
    expect(submits()).toBe(1);
    passes.length = 0;
    updates.length = 0;
    engine.animationFrame(framePlan, { ...tick, time: 9 });
    expect(passes).toEqual([{ label: "postProcessingAnimation", target: "drawable", load: "clear", resolve: undefined, depth: "overlay depth", drawn: ["output at 9"] }]);
    expect(updates).toEqual([]);
    expect(submits()).toBe(2);
  });
});
