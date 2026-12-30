// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/** The pipelines of FXAA (fxaa.wgsl) and its one draw, a port of the Swift `FXAAPipeline`. */

import type { PostProcessingDestination } from "../post-processing-effect.ts";
import { type PostProcessingBuild, PostProcessingPipelineStates } from "../post-processing-pipeline-states.ts";
import fxaaSource from "../shaders/fxaa.wgsl?raw";

export class FXAAPipeline {
  private readonly device: GPUDevice;
  private readonly layout: GPUBindGroupLayout;
  private readonly states: PostProcessingPipelineStates;
  private readonly sampler: GPUSampler;
  /** A group a picture read, made when it is first read and gone with it. */
  private readonly groups = new WeakMap<GPUTexture, GPUBindGroup>();

  constructor(build: PostProcessingBuild) {
    const { device } = build;
    this.device = device;
    const module = device.createShaderModule({ label: "fxaa", code: fxaaSource });
    this.layout = device.createBindGroupLayout({
      label: "fxaa",
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      ],
    });
    this.states = new PostProcessingPipelineStates(build, { label: "fxaa", module, vertex: "postProcessingVertex", fragment: "fxaaFragment", layout: this.layout });
    this.sampler = device.createSampler({ label: "fxaa", minFilter: "linear", magFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
  }

  draw(source: GPUTexture, destination: PostProcessingDestination, pass: GPURenderPassEncoder): void {
    let group = this.groups.get(source);
    if (group === undefined) {
      group = this.device.createBindGroup({
        label: "fxaa",
        layout: this.layout,
        entries: [
          { binding: 0, resource: source.createView() },
          { binding: 1, resource: this.sampler },
        ],
      });
      this.groups.set(source, group);
    }
    pass.setPipeline(this.states.state(destination));
    pass.setBindGroup(0, group);
    pass.draw(3);
  }
}
