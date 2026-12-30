// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The pipelines of the post-processing against the Swift
// `PostProcessingPipelineStates`: the blends, the two destinations, and the
// carry of a kept picture, with carry.wgsl's bindings pinned.

import { describe, expect, test } from "vitest";
import { makeFakeDevice, makeFakePass } from "../../testing/fake-gpu.ts";
import { makePostProcessingPipeline, type PostProcessingBuild, postProcessingBlendState, PostProcessingCarryPipeline, PostProcessingPipelineStates } from "./post-processing-pipeline-states.ts";
import carrySource from "./shaders/carry.wgsl?raw";

function makeBuild(): PostProcessingBuild & { textures: ReturnType<typeof makeFakeDevice>["textures"] } {
  const { device, textures } = makeFakeDevice();
  return { device, colorFormat: "bgra8unorm", overlayDepthFormat: "depth32float", textures };
}

const descriptorOf = (pipeline: GPURenderPipeline) => pipeline as unknown as GPURenderPipelineDescriptor;
const targetOf = (pipeline: GPURenderPipeline) => [...descriptorOf(pipeline).fragment!.targets][0]!;

/** `source` blended onto `destination` by a blend state, colour and alpha, as the GPU does it. */
function blended(blend: GPUBlendState | undefined, source: readonly number[], destination: readonly number[]): number[] {
  if (blend === undefined) return [...source];
  const factor = (name: GPUBlendFactor | undefined): number => {
    switch (name) {
      case "one":
        return 1;
      case "zero":
        return 0;
      case "src-alpha":
        return source[3]!;
      case "one-minus-src-alpha":
        return 1 - source[3]!;
      case "dst-alpha":
        return destination[3]!;
      default:
        throw new Error(`a factor the test does not know: ${name}`);
    }
  };
  const color = [0, 1, 2].map((channel) => source[channel]! * factor(blend.color.srcFactor) + destination[channel]! * factor(blend.color.dstFactor));
  return [...color, source[3]! * factor(blend.alpha.srcFactor) + destination[3]! * factor(blend.alpha.dstFactor)];
}

describe("postProcessingBlendState", () => {
  test("replace writes every pixel as it is", () => {
    expect(postProcessingBlendState("replace")).toBeUndefined();
  });

  test("add adds the colour and keeps the target's alpha", () => {
    expect(blended(postProcessingBlendState("add"), [0.1, 0.2, 0.3, 0.9], [0.4, 0.4, 0.4, 0.6])).toEqual([0.5, 0.6000000000000001, 0.7, 0.6]);
  });

  test("overMap lays a premultiplied colour over the map, masked by the map's coverage, and keeps the target's alpha", () => {
    const blend = postProcessingBlendState("overMap");
    // Over transparent space nothing lands.
    expect(blended(blend, [0.2, 0.2, 0.2, 0.5], [0, 0, 0, 0])).toEqual([0, 0, 0, 0]);
    // Over the opaque map: the plain "over" of a premultiplied colour.
    expect(blended(blend, [0.2, 0.2, 0.2, 0.5], [0.6, 0.4, 0.2, 1])).toEqual([0.5, 0.4, 0.30000000000000004, 1]);
  });

  test("premultiplied carries an overlay drawn on transparent black exactly as its layers would have landed", () => {
    // The labels', the grid's and the pins' blend: a straight colour over what is there.
    const over: GPUBlendState = {
      color: { operation: "add", srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" },
      alpha: { operation: "add", srcFactor: "one", dstFactor: "one-minus-src-alpha" },
    };
    const layers = [
      [0.9, 0.1, 0.2, 0.6],
      [0.1, 0.8, 0.3, 0.35],
      [1, 1, 1, 1 / 3],
    ];
    // An opaque map, a translucent one, and transparent space.
    for (const picture of [[0.3, 0.5, 0.7, 1], [0.12, 0.2, 0.28, 0.4], [0, 0, 0, 0]]) {
      const direct = layers.reduce((target, layer) => blended(over, layer, target), picture);
      const kept = layers.reduce((target, layer) => blended(over, layer, target), [0, 0, 0, 0]);
      const carried = blended(postProcessingBlendState("premultiplied"), kept, picture);
      carried.forEach((value, channel) => expect(value).toBeCloseTo(direct[channel]!, 12));
    }
  });
});

describe("the pipelines of a draw", () => {
  const module = {} as GPUShaderModule;
  const layout = {} as GPUBindGroupLayout;

  test("a texture's pipeline has no depth, the output's has the overlay's, neither tested nor written", () => {
    const build = makeBuild();
    const states = new PostProcessingPipelineStates(build, { label: "fxaa", module, vertex: "v", fragment: "f", layout });
    const texture = descriptorOf(states.state("texture"));
    const output = descriptorOf(states.state("output"));
    expect(texture.label).toBe("fxaa into a texture");
    expect(texture.depthStencil).toBeUndefined();
    expect(output.label).toBe("fxaa");
    expect(output.depthStencil).toEqual({ format: "depth32float", depthWriteEnabled: false, depthCompare: "always" });
    for (const pipeline of [states.state("texture"), states.state("output")]) {
      expect(targetOf(pipeline)).toEqual({ format: "bgra8unorm" });
      expect(descriptorOf(pipeline).primitive).toEqual({ topology: "triangle-list" });
      expect(descriptorOf(pipeline).multisample).toBeUndefined();
    }
  });

  test("the format, the blend and the topology are the draw's own when given", () => {
    const build = makeBuild();
    const pipeline = makePostProcessingPipeline(build, { label: "weather", module, vertex: "v", fragment: "f", layout, destination: "output", blend: "overMap", topology: "triangle-strip", format: "rgba16float" });
    expect(targetOf(pipeline)).toEqual({ format: "rgba16float", blend: postProcessingBlendState("overMap") });
    expect(descriptorOf(pipeline).primitive).toEqual({ topology: "triangle-strip" });
  });
});

describe("PostProcessingCarryPipeline", () => {
  test("carry.wgsl has the entry points and the bindings the pipeline names", () => {
    expect(carrySource).toMatch(/@vertex\s+fn carryVertex\(/);
    expect(carrySource).toMatch(/@fragment\s+fn carryFragment\(/);
    expect(carrySource).toMatch(/@group\(0\) @binding\(0\) var \w+: texture_2d<f32>;/);
    expect(carrySource).toMatch(/@group\(0\) @binding\(1\) var \w+: sampler;/);
  });

  test("a picture is drawn as it is, an overlay over what is there, both by the output's pipelines", () => {
    const build = makeBuild();
    const carry = new PostProcessingCarryPipeline(build);
    const source = build.device.createTexture({ label: "kept", size: [4, 4], format: "bgra8unorm", usage: 0 });
    const { pass, plainDraws } = makeFakePass();
    carry.draw(pass, source);
    carry.draw(pass, source, true);
    expect(plainDraws.map((draw) => [draw.pipeline, draw.vertexCount, draw.instanceCount])).toEqual([
      ["carry", 3, 1],
      ["carry overlay", 3, 1],
    ]);
  });

  test("the group of a picture is made once", () => {
    const build = makeBuild();
    let groups = 0;
    const createBindGroup = build.device.createBindGroup.bind(build.device);
    build.device.createBindGroup = (descriptor) => {
      groups++;
      return createBindGroup(descriptor);
    };
    const carry = new PostProcessingCarryPipeline(build);
    const first = build.device.createTexture({ label: "first", size: [4, 4], format: "bgra8unorm", usage: 0 });
    const second = build.device.createTexture({ label: "second", size: [4, 4], format: "bgra8unorm", usage: 0 });
    const { pass } = makeFakePass();
    carry.draw(pass, first);
    carry.draw(pass, first, true);
    carry.draw(pass, first);
    expect(groups).toBe(1);
    carry.draw(pass, second);
    expect(groups).toBe(2);
  });
});
