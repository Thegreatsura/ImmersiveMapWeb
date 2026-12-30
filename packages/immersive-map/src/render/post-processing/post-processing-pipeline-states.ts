// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The pipelines of the post-processing's draws, a port of the Swift
 * `PostProcessingPipelineStates.swift`: one fullscreen draw built for the
 * place it lands in (`PostProcessingDestination`) with the blend it lands
 * by, and the draw that carries a picture across as it is
 * (`PostProcessingCarryPipeline`, carry.wgsl).
 */

import type { PostProcessingDestination } from "./post-processing-effect.ts";
import carrySource from "./shaders/carry.wgsl?raw";

/** What every pipeline of the post-processing is built for: the renderer's device and its frame's formats. */
export interface PostProcessingBuild {
  readonly device: GPUDevice;
  /** The format of the frame's target, which the input and the pictures kept for it share. */
  readonly colorFormat: GPUTextureFormat;
  /** The depth of the overlay pass, which a draw of the `output` destination is part of (`FrameEngine`). */
  readonly overlayDepthFormat: GPUTextureFormat;
}

/**
 * How a draw lands on what its target holds.
 *
 * - `replace`: every pixel written as it is.
 * - `add`: the colour added, the target's alpha kept.
 * - `overMap`: a premultiplied colour over the map, masked by the map's
 *   coverage (the colour by the target's alpha and one minus the source's),
 *   the target's alpha kept.
 * - `premultiplied`: an overlay already drawn on a transparent background,
 *   over the target in both the colour and the alpha.
 */
export type PostProcessingBlend = "replace" | "add" | "overMap" | "premultiplied";

/** The blend state of a blend, `undefined` for `replace`. */
export function postProcessingBlendState(blend: PostProcessingBlend): GPUBlendState | undefined {
  switch (blend) {
    case "replace":
      return undefined;
    case "add":
      // With transparent space the target's alpha is the map's coverage. Neither the glow nor the weather changes it.
      return { color: { operation: "add", srcFactor: "one", dstFactor: "one" }, alpha: { operation: "add", srcFactor: "zero", dstFactor: "one" } };
    case "overMap":
      return { color: { operation: "add", srcFactor: "dst-alpha", dstFactor: "one-minus-src-alpha" }, alpha: { operation: "add", srcFactor: "zero", dstFactor: "one" } };
    case "premultiplied":
      // The labels, the grid and the pins blend their straight colour by
      // (src-alpha, one-minus-src-alpha) and their alpha by (one,
      // one-minus-src-alpha): on transparent black that leaves the
      // premultiplied sum of them, which lands on the target by the same
      // "over" as each of them would have, alpha included.
      return { color: { operation: "add", srcFactor: "one", dstFactor: "one-minus-src-alpha" }, alpha: { operation: "add", srcFactor: "one", dstFactor: "one-minus-src-alpha" } };
  }
}

export interface PostProcessingPipelineDescriptor {
  readonly label: string;
  readonly module: GPUShaderModule;
  readonly vertex: string;
  readonly fragment: string;
  readonly layout: GPUBindGroupLayout;
  readonly destination: PostProcessingDestination;
  /** The format of the target, the frame's when left out. */
  readonly format?: GPUTextureFormat;
  /** `replace` when left out. */
  readonly blend?: PostProcessingBlend;
  /** A list of triangles when left out. */
  readonly topology?: GPUPrimitiveTopology;
}

/** One pipeline, for an effect that draws into one kind of place only. */
export function makePostProcessingPipeline(build: PostProcessingBuild, descriptor: PostProcessingPipelineDescriptor): GPURenderPipeline {
  const { device } = build;
  const blend = postProcessingBlendState(descriptor.blend ?? "replace");
  return device.createRenderPipeline({
    label: descriptor.label,
    layout: device.createPipelineLayout({ label: descriptor.label, bindGroupLayouts: [descriptor.layout] }),
    vertex: { module: descriptor.module, entryPoint: descriptor.vertex },
    fragment: { module: descriptor.module, entryPoint: descriptor.fragment, targets: [{ format: descriptor.format ?? build.colorFormat, ...(blend ? { blend } : {}) }] },
    primitive: { topology: descriptor.topology ?? "triangle-list" },
    // The overlay pass has a depth, which the draw neither tests nor writes.
    ...(descriptor.destination === "output" ? { depthStencil: { format: build.overlayDepthFormat, depthWriteEnabled: false, depthCompare: "always" as const } } : {}),
  });
}

/**
 * The pipeline of one fullscreen draw of the post-processing, built for
 * both places such a draw can land.
 */
export class PostProcessingPipelineStates {
  private readonly texture: GPURenderPipeline;
  private readonly output: GPURenderPipeline;

  constructor(build: PostProcessingBuild, descriptor: Omit<PostProcessingPipelineDescriptor, "destination">) {
    this.texture = makePostProcessingPipeline(build, { ...descriptor, label: `${descriptor.label} into a texture`, destination: "texture" });
    this.output = makePostProcessingPipeline(build, { ...descriptor, destination: "output" });
  }

  state(destination: PostProcessingDestination): GPURenderPipeline {
    return destination === "texture" ? this.texture : this.output;
  }
}

/**
 * Carries a picture into the pass's target as it is: the system's own draw
 * for a frame in which no effect rewrites the picture, and for the pictures
 * a moving effect is drawn between while the scene rests
 * (`PostProcessingSystem.plan`).
 */
export class PostProcessingCarryPipeline {
  private readonly device: GPUDevice;
  private readonly layout: GPUBindGroupLayout;
  private readonly state: GPURenderPipeline;
  private readonly overlayState: GPURenderPipeline;
  private readonly sampler: GPUSampler;
  /** A group a picture, made when it is first carried and gone with it. */
  private readonly groups = new WeakMap<GPUTexture, GPUBindGroup>();

  constructor(build: PostProcessingBuild) {
    const { device } = build;
    this.device = device;
    const module = device.createShaderModule({ label: "carry", code: carrySource });
    this.layout = device.createBindGroupLayout({
      label: "carry",
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      ],
    });
    const descriptor = { module, vertex: "carryVertex", fragment: "carryFragment", layout: this.layout, destination: "output" as const };
    this.state = makePostProcessingPipeline(build, { ...descriptor, label: "carry" });
    this.overlayState = makePostProcessingPipeline(build, { ...descriptor, label: "carry overlay", blend: "premultiplied" });
    // Texel for pixel: the source and the target are of one size.
    this.sampler = device.createSampler({ label: "carry", minFilter: "nearest", magFilter: "nearest", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
  }

  /** `source` as it is, or over what the target holds when it is an overlay drawn on a transparent background. */
  draw(pass: GPURenderPassEncoder, source: GPUTexture, asOverlay = false): void {
    let group = this.groups.get(source);
    if (group === undefined) {
      group = this.device.createBindGroup({
        label: "carry",
        layout: this.layout,
        entries: [
          { binding: 0, resource: source.createView() },
          { binding: 1, resource: this.sampler },
        ],
      });
      this.groups.set(source, group);
    }
    pass.setPipeline(asOverlay ? this.overlayState : this.state);
    pass.setBindGroup(0, group);
    pass.draw(3);
  }
}
