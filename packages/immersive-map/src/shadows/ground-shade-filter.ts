// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { GroundShade } from "./ground-shade.ts";
import { ShadowCascadeAtlas } from "./shadow-cascade-atlas.ts";
import source from "./shaders/ground-shade-filter.wgsl?raw";

/**
 * Roof heights and the filtered coverage the ground reads. Only the first
 * pass reads the depth, once per 2x2 block. Subsequent passes halve the
 * side again, so all levels together cost a third of the depth map's
 * pixels. The frame reuses them until it draws the roofs again.
 */
export class GroundShadeFilter {
  private readonly heights: GPUTexture;
  readonly heightsView: GPUTextureView;
  private readonly coverage: GPUTexture;
  readonly view: GPUTextureView;
  private readonly steps: { pipeline: GPURenderPipeline; target: GPUTextureView; group: GPUBindGroup }[] = [];

  private firstLevel = 0;
  private readyLevels = 0;

  constructor(device: GPUDevice, readonly resolution: number, depthSampler: GPUSampler, linearSampler: GPUSampler) {
    const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    this.heights = device.createTexture({ label: "ground shade heights", size: [resolution, resolution], format: ShadowCascadeAtlas.depthFormat, usage });
    this.heightsView = this.heights.createView();
    const side = Math.floor(resolution / 2);
    const format = "rg8unorm";
    // The widest blur is smaller than an eighth of the window.
    const mipLevelCount = Math.max(1, Math.ceil(Math.log2(side)) - 1);
    this.coverage = device.createTexture({ label: "ground shade coverage", size: [side, side], mipLevelCount, format, usage });
    this.view = this.coverage.createView();

    const module = device.createShaderModule({ label: "ground shade filter", code: source });
    const pipeline = (entryPoint: string, constants: Record<string, number>) =>
      device.createRenderPipeline({
        label: entryPoint,
        layout: "auto",
        vertex: { module, entryPoint: "shadeVertex" },
        fragment: { module, entryPoint, constants, targets: [{ format }] },
      });
    const footprints = pipeline("shadeFootprints", { topMeters: GroundShade.topMeters, spanMeters: GroundShade.topMeters + GroundShade.floorMeters });
    const downsample = pipeline("shadeDownsample", {});
    let previous = this.heightsView;
    for (let level = 0; level < mipLevelCount; level++) {
      const stage = level === 0 ? footprints : downsample;
      const binding = level === 0 ? 0 : 2;
      const target = this.coverage.createView({ baseMipLevel: level, mipLevelCount: 1 });
      const group = device.createBindGroup({
        label: "ground shade filter",
        layout: stage.getBindGroupLayout(0),
        entries: [
          { binding, resource: previous },
          { binding: binding + 1, resource: level === 0 ? depthSampler : linearSampler },
        ],
      });
      this.steps.push({ pipeline: stage, target, group });
      previous = target;
    }
  }

  /** Build only as far as the coarser of the two levels the widest sample blends. */
  plan(redraw: boolean, widestLevel: number): void {
    this.firstLevel = redraw ? 0 : this.readyLevels;
    this.readyLevels = Math.max(this.firstLevel, Math.min(this.steps.length, Math.ceil(widestLevel) + 1));
  }

  get passCount(): number {
    return this.readyLevels - this.firstLevel;
  }

  encode(encoder: GPUCommandEncoder, timestamps: (label: string) => { timestampWrites?: GPURenderPassTimestampWrites }): void {
    for (let i = this.firstLevel; i < this.readyLevels; i++) {
      const { pipeline, target, group } = this.steps[i]!;
      const pass = encoder.beginRenderPass({
        label: pipeline.label,
        colorAttachments: [{ view: target, loadOp: "clear", clearValue: [0, 0, 0, 0], storeOp: "store" }],
        ...timestamps(pipeline.label),
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.draw(3);
      pass.end();
    }
  }

  destroy(): void {
    this.heights.destroy();
    this.coverage.destroy();
  }
}
