// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The draw of the rain and the snow (weather.wgsl), a port of the Swift
 * `WeatherPipeline`: a single instanced strip draw. Instance zero covers
 * the sky and the ground, the other instances cover only the particles'
 * footprints.
 */

import { makePostProcessingPipeline, type PostProcessingBuild } from "../post-processing-pipeline-states.ts";
import weatherSource from "../shaders/weather.wgsl?raw";
import { WeatherUniformLayout } from "./weather-projection.ts";

export class WeatherPipeline {
  private readonly device: GPUDevice;
  private readonly state: GPURenderPipeline;
  private readonly uniform: GPUBuffer;
  private readonly group: GPUBindGroup;

  constructor(build: PostProcessingBuild) {
    const { device } = build;
    this.device = device;
    const module = device.createShaderModule({ label: "weather", code: weatherSource });
    const layout = device.createBindGroupLayout({ label: "weather", entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} }] });
    this.state = makePostProcessingPipeline(build, {
      label: "weather",
      module,
      vertex: "weatherVertex",
      fragment: "weatherFragment",
      layout,
      destination: "output",
      blend: "overMap",
      topology: "triangle-strip",
    });
    this.uniform = device.createBuffer({ label: "weather", size: WeatherUniformLayout.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.group = device.createBindGroup({ label: "weather", layout, entries: [{ binding: 0, resource: { buffer: this.uniform } }] });
  }

  /** The sky's tint and `count` particles by the uniform's values (`weather-projection.ts`), over what the pass's target holds. */
  draw(values: Float32Array, count: number, pass: GPURenderPassEncoder): void {
    this.device.queue.writeBuffer(this.uniform, 0, values);
    pass.setPipeline(this.state);
    pass.setBindGroup(0, this.group);
    pass.draw(4, count + 1);
  }

  destroy(): void {
    this.uniform.destroy();
  }
}
