// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The glow around the bright parts of the world
 * (`PostProcessingSettings.bloomEnabled`), the passes of `bloom.wgsl`.
 *
 * The finished world (the post-processing input) is read once into a
 * picture a quarter of its size that keeps what is brighter than the
 * threshold, that picture is halved twice, and the three are mixed back
 * from the smallest up. The result is then added over the world as it is
 * carried into the drawable (`drawComposite`, or `drawAdd` after FXAA),
 * before the overlay's layers, so the labels stay sharp.
 *
 * Its pictures hold a sixteenth of the frame's pixels and less, five passes
 * over about a sixth of the frame in all. They are half floats: a dim
 * haze over a dark map shows the steps of eight bits. Nothing here is made
 * until a map first turns the glow on.
 */

import type { PostProcessingSettings } from "../../configuration/view-settings.ts";
import type { BloomPasses } from "../frame-engine.ts";
import bloomSource from "./shaders/bloom.wgsl?raw";

/** The pictures' format: filtered and drawn into on every WebGPU device. */
const format: GPUTextureFormat = "rgba16float";

/** The frame's size divided for the widest of the glow's pictures. */
const levelCount = 3;

interface Pictures {
  readonly input: GPUTexture;
  /** The bright parts at a quarter, an eighth and a sixteenth, then the two mixes on the way back up. */
  readonly textures: readonly GPUTexture[];
  /** A pass each, in order: the view it draws into and the group it reads. */
  readonly steps: readonly { readonly label: string; readonly pipeline: GPURenderPipeline; readonly view: GPUTextureView; readonly group: GPUBindGroup }[];
  /** The finished glow, as `drawAdd` reads it. */
  readonly result: GPUBindGroup;
  /** The world as it was drawn with the finished glow, as `drawComposite` reads them. */
  readonly world: GPUBindGroup;
}

export class BloomChain implements BloomPasses {
  /** The bright parts read, two halvings, two mixes back. */
  readonly passCount = 1 + (levelCount - 1) * 2;
  private readonly narrowLayout: GPUBindGroupLayout;
  private readonly wideLayout: GPUBindGroupLayout;
  private readonly prefilter: GPURenderPipeline;
  private readonly down: GPURenderPipeline;
  private readonly up: GPURenderPipeline;
  private readonly add: GPURenderPipeline;
  private readonly composite: GPURenderPipeline;
  private readonly sampler: GPUSampler;
  private readonly uniform: GPUBuffer;
  private readonly values = new Float32Array(4);
  private pictures: Pictures | undefined;

  /** `overlayDepthFormat` is the depth of the overlay pass, which the last draws are part of (`FrameEngine`). */
  constructor(
    private readonly device: GPUDevice,
    colorFormat: GPUTextureFormat,
    overlayDepthFormat: GPUTextureFormat,
  ) {
    const module = device.createShaderModule({ label: "bloom", code: bloomSource });
    const entries: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
    ];
    this.narrowLayout = device.createBindGroupLayout({ label: "bloom", entries });
    this.wideLayout = device.createBindGroupLayout({ label: "bloom up", entries: [...entries, { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: {} }] });
    const pipeline = (label: string, entryPoint: string, layout: GPUBindGroupLayout, target: GPUColorTargetState, inOverlayPass = false): GPURenderPipeline =>
      device.createRenderPipeline({
        label,
        layout: device.createPipelineLayout({ label, bindGroupLayouts: [layout] }),
        vertex: { module, entryPoint: "bloomVertex" },
        fragment: { module, entryPoint, targets: [target] },
        primitive: { topology: "triangle-list" },
        // The overlay pass has a depth, which these draws neither test nor write.
        ...(inOverlayPass ? { depthStencil: { format: overlayDepthFormat, depthWriteEnabled: false, depthCompare: "always" as const } } : {}),
      });
    this.prefilter = pipeline("bloom prefilter", "bloomPrefilterFragment", this.narrowLayout, { format });
    this.down = pipeline("bloom down", "bloomDownFragment", this.narrowLayout, { format });
    this.up = pipeline("bloom up", "bloomUpFragment", this.wideLayout, { format });
    // The glow's colour added, the frame's alpha kept: with transparent space it is the map's coverage.
    this.add = pipeline(
      "bloom add",
      "bloomAddFragment",
      this.narrowLayout,
      { format: colorFormat, blend: { color: { srcFactor: "one", dstFactor: "one" }, alpha: { srcFactor: "zero", dstFactor: "one" } } },
      true,
    );
    this.composite = pipeline("bloom composite", "bloomCompositeFragment", this.wideLayout, { format: colorFormat }, true);
    this.sampler = device.createSampler({ label: "bloom", minFilter: "linear", magFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
    this.uniform = device.createBuffer({ label: "bloom", size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  /** The glow's values for the frames to come, written when one of them changes. */
  apply(settings: PostProcessingSettings): void {
    const { values } = this;
    if (values[0] === Math.fround(settings.bloomThreshold) && values[1] === Math.fround(settings.bloomScatter) && values[2] === Math.fround(settings.bloomIntensity) && values[3] === 1) return;
    values[0] = settings.bloomThreshold;
    values[1] = settings.bloomScatter;
    values[2] = settings.bloomIntensity;
    // Marks the buffer as written: the first values may all be zero.
    values[3] = 1;
    this.device.queue.writeBuffer(this.uniform, 0, values);
  }

  encode(encoder: GPUCommandEncoder, input: GPUTexture, timestamps: (label: string) => { timestampWrites?: GPURenderPassTimestampWrites }): void {
    for (const step of this.ensurePictures(input).steps) {
      const pass = encoder.beginRenderPass({
        label: step.label,
        colorAttachments: [{ view: step.view, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: "clear", storeOp: "store" }],
        ...timestamps(step.label),
      });
      pass.setPipeline(step.pipeline);
      pass.setBindGroup(0, step.group);
      pass.draw(3);
      pass.end();
    }
  }

  /** The world with the glow over it into the pass's target, in one draw: for a frame FXAA does not carry across. After `encode` of the same frame. */
  drawComposite(pass: GPURenderPassEncoder, input: GPUTexture): void {
    pass.setPipeline(this.composite);
    pass.setBindGroup(0, this.ensurePictures(input).world);
    pass.draw(3);
  }

  /** The glow added over what FXAA has drawn. After `encode` of the same frame. */
  drawAdd(pass: GPURenderPassEncoder, input: GPUTexture): void {
    pass.setPipeline(this.add);
    pass.setBindGroup(0, this.ensurePictures(input).result);
    pass.draw(3);
  }

  /** Lets the pictures go: the glow was turned off, and comes back with new ones. */
  release(): void {
    for (const texture of this.pictures?.textures ?? []) texture.destroy();
    this.pictures = undefined;
  }

  destroy(): void {
    this.release();
    this.uniform.destroy();
  }

  /** The pictures for a world of `input`'s size, made again when it is another texture. */
  private ensurePictures(input: GPUTexture): Pictures {
    if (this.pictures?.input === input) return this.pictures;
    this.release();
    const { device } = this;
    const sizes: [number, number][] = [];
    let [width, height] = [Math.max(1, Math.ceil(input.width / 4)), Math.max(1, Math.ceil(input.height / 4))];
    for (let level = 0; level < levelCount; level++) {
      sizes.push([width, height]);
      [width, height] = [Math.max(1, Math.ceil(width / 2)), Math.max(1, Math.ceil(height / 2))];
    }
    const picture = (label: string, level: number): GPUTexture =>
      device.createTexture({ label, size: sizes[level]!, format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const downs = sizes.map((_, level) => picture(`bloom down ${level}`, level));
    // The mix at each level but the widest, which is its own.
    const ups = sizes.slice(0, -1).map((_, level) => picture(`bloom up ${level}`, level));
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
    const steps: { label: string; pipeline: GPURenderPipeline; view: GPUTextureView; group: GPUBindGroup }[] = [
      { label: "bloom prefilter", pipeline: this.prefilter, view: downs[0]!.createView(), group: narrow(input) },
    ];
    for (let level = 1; level < levelCount; level++) {
      steps.push({ label: `bloom down ${level}`, pipeline: this.down, view: downs[level]!.createView(), group: narrow(downs[level - 1]!) });
    }
    for (let level = levelCount - 2; level >= 0; level--) {
      const wider = level === levelCount - 2 ? downs[level + 1]! : ups[level + 1]!;
      steps.push({ label: `bloom up ${level}`, pipeline: this.up, view: ups[level]!.createView(), group: wide(downs[level]!, wider) });
    }
    this.pictures = { input, textures: [...downs, ...ups], steps, result: narrow(ups[0]!), world: wide(input, ups[0]!) };
    return this.pictures;
  }
}
