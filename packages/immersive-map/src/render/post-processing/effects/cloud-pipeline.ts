// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The draw of the clouds (clouds.wgsl), a port of the Swift
 * `CloudPipeline`: a single fullscreen draw over the finished world. The
 * camera and the sun are in the same earth-fixed coordinates as the globe's
 * tile vertices (`cloud-projection.ts`).
 */

import { makePostProcessingPipeline, type PostProcessingBuild } from "../post-processing-pipeline-states.ts";
import cloudSource from "../shaders/clouds.wgsl?raw";
import type { CloudMask } from "./cloud-mask.ts";
import { CloudUniformLayout } from "./cloud-projection.ts";

/** The cover on the GPU with the group that reads it. */
export interface CloudCover {
  readonly texture: GPUTexture;
  readonly group: GPUBindGroup;
}

export class CloudPipeline {
  private readonly device: GPUDevice;
  private readonly layout: GPUBindGroupLayout;
  private readonly state: GPURenderPipeline;
  private readonly sampler: GPUSampler;
  private readonly uniform: GPUBuffer;

  constructor(build: PostProcessingBuild) {
    const { device } = build;
    this.device = device;
    const module = device.createShaderModule({ label: "clouds", code: cloudSource });
    this.layout = device.createBindGroupLayout({
      label: "clouds",
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { viewDimension: "cube" } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      ],
    });
    this.state = makePostProcessingPipeline(build, { label: "clouds", module, vertex: "cloudVertex", fragment: "cloudFragment", layout: this.layout, destination: "output", blend: "overMap" });
    this.sampler = device.createSampler({ label: "clouds", minFilter: "linear", magFilter: "linear", mipmapFilter: "linear" });
    this.uniform = device.createBuffer({ label: "clouds", size: CloudUniformLayout.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  /** The cover's levels into one cube, the widest first, as its texels lie. */
  makeCover(mask: CloudMask): CloudCover {
    const { device } = this;
    const texture = device.createTexture({
      label: "Blue Marble clouds",
      size: [mask.size, mask.size, 6],
      mipLevelCount: mask.levels.length,
      format: "r8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    mask.levels.forEach((texels, level) => {
      const width = Math.max(1, mask.size >> level);
      device.queue.writeTexture({ texture, mipLevel: level }, texels, { bytesPerRow: width, rowsPerImage: width }, [width, width, 6]);
    });
    const group = device.createBindGroup({
      label: "clouds",
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: this.uniform } },
        { binding: 1, resource: texture.createView({ dimension: "cube" }) },
        { binding: 2, resource: this.sampler },
      ],
    });
    return { texture, group };
  }

  /** The clouds by the uniform's values (`cloud-projection.ts`), over what the pass's target holds. */
  draw(values: Float32Array, cover: CloudCover, pass: GPURenderPassEncoder): void {
    this.device.queue.writeBuffer(this.uniform, 0, values);
    pass.setPipeline(this.state);
    pass.setBindGroup(0, cover.group);
    pass.draw(3);
  }

  destroy(): void {
    this.uniform.destroy();
  }
}
