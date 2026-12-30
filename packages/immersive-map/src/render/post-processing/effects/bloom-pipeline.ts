// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The glow around the bright parts of the world
 * (`PostProcessingSettings.bloomEnabled`), a port of the Swift
 * `BloomPipeline`: the pipelines of bloom.wgsl, the small textures of the
 * glow and the draws of its passes.
 *
 * The finished world (the post-processing's input) is read once into a
 * picture a quarter of its size that keeps what is brighter than the
 * threshold, that picture is halved twice, and the three are mixed back
 * from the smallest up. The result is added over the picture the
 * post-processing has carried into the frame's target (`drawAdd`), before
 * the overlay's layers, so the labels stay sharp.
 *
 * Its textures hold a sixteenth of the frame's pixels and less, five passes
 * over about a sixth of the frame in all. They are half floats: a dim
 * haze over a dark map shows the steps of eight bits.
 */

import type { PostProcessingFrameSettings } from "../post-processing-effect.ts";
import { makePostProcessingPipeline, type PostProcessingBuild } from "../post-processing-pipeline-states.ts";
import bloomSource from "../shaders/bloom.wgsl?raw";

/** The textures' format: filtered and drawn into on every WebGPU device. */
const format: GPUTextureFormat = "rgba16float";

/** The frame's size over this is the narrowest of the glow's textures. */
const firstDivisor = 4;

/** The frame's size divided for the widest of the glow's textures. */
const levelCount = 3;

/** One of the glow's own passes, into the texture it names. */
export interface BloomStep {
  readonly label: string;
  readonly target: GPUTexture;
  readonly pipeline: GPURenderPipeline;
  readonly group: GPUBindGroup;
}

/** The small textures of the glow for a world of one size, with the passes that fill them. */
export interface BloomTextures {
  /** The world the passes read: the textures are made again when it is another. */
  readonly world: GPUTexture;
  /** The bright parts at a quarter, an eighth and a sixteenth, then the two mixes on the way back up. */
  readonly textures: readonly GPUTexture[];
  /** The passes in the order they run: the bright parts read, two halvings, two mixes back. */
  readonly steps: readonly BloomStep[];
  /** The finished glow, as `drawAdd` reads it. */
  readonly result: GPUBindGroup;
}

export class BloomPipeline {
  private readonly device: GPUDevice;
  private readonly narrowLayout: GPUBindGroupLayout;
  private readonly wideLayout: GPUBindGroupLayout;
  private readonly prefilter: GPURenderPipeline;
  private readonly down: GPURenderPipeline;
  private readonly up: GPURenderPipeline;
  private readonly add: GPURenderPipeline;
  private readonly sampler: GPUSampler;
  private readonly uniform: GPUBuffer;
  private readonly values = new Float32Array(4);

  constructor(build: PostProcessingBuild) {
    const { device } = build;
    this.device = device;
    const module = device.createShaderModule({ label: "bloom", code: bloomSource });
    const entries: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
    ];
    this.narrowLayout = device.createBindGroupLayout({ label: "bloom", entries });
    this.wideLayout = device.createBindGroupLayout({ label: "bloom up", entries: [...entries, { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: {} }] });
    const step = (label: string, fragment: string, layout: GPUBindGroupLayout): GPURenderPipeline =>
      makePostProcessingPipeline(build, { label, module, vertex: "bloomVertex", fragment, layout, destination: "texture", format });
    this.prefilter = step("bloom prefilter", "bloomPrefilterFragment", this.narrowLayout);
    this.down = step("bloom down", "bloomDownFragment", this.narrowLayout);
    this.up = step("bloom up", "bloomUpFragment", this.wideLayout);
    // The glow's colour added, the frame's alpha kept: with transparent space it is the map's coverage.
    this.add = makePostProcessingPipeline(build, { label: "bloom add", module, vertex: "bloomVertex", fragment: "bloomAddFragment", layout: this.narrowLayout, destination: "output", blend: "add" });
    this.sampler = device.createSampler({ label: "bloom", minFilter: "linear", magFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
    this.uniform = device.createBuffer({ label: "bloom", size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  /** The glow's values for the frames to come, written when one of them changes. */
  apply(settings: PostProcessingFrameSettings): void {
    const { values } = this;
    if (values[0] === Math.fround(settings.bloomThreshold) && values[1] === Math.fround(settings.bloomScatter) && values[2] === Math.fround(settings.bloomIntensity) && values[3] === 1) return;
    values[0] = settings.bloomThreshold;
    values[1] = settings.bloomScatter;
    values[2] = settings.bloomIntensity;
    // Marks the buffer as written: the first values may all be zero.
    values[3] = 1;
    this.device.queue.writeBuffer(this.uniform, 0, values);
  }

  /** One of the glow's own passes. */
  draw(step: BloomStep, pass: GPURenderPassEncoder): void {
    pass.setPipeline(step.pipeline);
    pass.setBindGroup(0, step.group);
    pass.draw(3);
  }

  /** The finished glow added over the picture in the pass's target. After the passes of the same frame. */
  drawAdd(textures: BloomTextures, pass: GPURenderPassEncoder): void {
    pass.setPipeline(this.add);
    pass.setBindGroup(0, textures.result);
    pass.draw(3);
  }

  /**
   * The glow's textures for a world of `world`'s size: three that halve
   * from a quarter of the frame down, and two for the mixes on the way back.
   */
  makeTextures(world: GPUTexture): BloomTextures {
    const { device } = this;
    const sizes: [number, number][] = [];
    let [width, height] = [Math.max(1, Math.ceil(world.width / firstDivisor)), Math.max(1, Math.ceil(world.height / firstDivisor))];
    for (let level = 0; level < levelCount; level++) {
      sizes.push([width, height]);
      [width, height] = [Math.max(1, Math.ceil(width / 2)), Math.max(1, Math.ceil(height / 2))];
    }
    const texture = (label: string, level: number): GPUTexture =>
      device.createTexture({ label, size: sizes[level]!, format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const downs = sizes.map((_, level) => texture(`bloom down ${level}`, level));
    // The mix at each level but the widest, which is its own.
    const ups = sizes.slice(0, -1).map((_, level) => texture(`bloom up ${level}`, level));
    const narrow = (source: GPUTexture): GPUBindGroup =>
      device.createBindGroup({
        label: "bloom",
        layout: this.narrowLayout,
        entries: [
          { binding: 0, resource: source.createView() },
          { binding: 1, resource: this.sampler },
          { binding: 2, resource: { buffer: this.uniform } },
        ],
      });
    const wide = (source: GPUTexture, wider: GPUTexture): GPUBindGroup =>
      device.createBindGroup({
        label: "bloom up",
        layout: this.wideLayout,
        entries: [
          { binding: 0, resource: source.createView() },
          { binding: 1, resource: this.sampler },
          { binding: 2, resource: { buffer: this.uniform } },
          { binding: 3, resource: wider.createView() },
        ],
      });
    const steps: BloomStep[] = [{ label: "Bloom prefilter", target: downs[0]!, pipeline: this.prefilter, group: narrow(world) }];
    for (let level = 1; level < levelCount; level++) {
      steps.push({ label: `Bloom down ${level}`, target: downs[level]!, pipeline: this.down, group: narrow(downs[level - 1]!) });
    }
    for (let level = levelCount - 2; level >= 0; level--) {
      const wider = level === levelCount - 2 ? downs[level + 1]! : ups[level + 1]!;
      steps.push({ label: `Bloom up ${level}`, target: ups[level]!, pipeline: this.up, group: wide(downs[level]!, wider) });
    }
    return { world, textures: [...downs, ...ups], steps, result: narrow(ups[0]!) };
  }

  destroy(): void {
    this.uniform.destroy();
  }
}
