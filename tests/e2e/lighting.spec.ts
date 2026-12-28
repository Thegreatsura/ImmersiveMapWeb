// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { GroundShadowMaskUniformLayout, writeGroundShadowMaskUniform } from "../../packages/immersive-map/src/shadows/ground-shadow-mask.ts";
import { ShadowUniform, ShadowUniformLayout, writeShadowUniform } from "../../packages/immersive-map/src/shadows/shadow-uniform.ts";
import { mat4Identity } from "../../packages/immersive-map/src/math/matrix.ts";

// Sample the production shaders against a known depth plane in both windows.
test("street contact stays visible while distant shadows lighten", async ({ page }) => {
  const source = (name: string) => readFileSync(resolve(import.meta.dirname, "../../packages/immersive-map/src/shadows/shaders", name), "utf8");
  const shader = source("shadow.wgsl") + source("ground-shadow-mask.wgsl") + `
@group(0) @binding(7) var<storage, read_write> result: array<vec4f, 3>;

@compute @workgroup_size(1)
fn probe() {
    let wall = vec3f(1.0, 0.0, 0.0);
    let roof = vec3f(0.0, 0.0, 1.0);
    result[0] = vec4f(wallBaseShade(wall, 0.0, kWallUnknownMeters), wallBaseShade(wall, 30.0, kWallUnknownMeters), wallBaseShade(wall, 300.0, kWallUnknownMeters), wallBaseShade(roof, 0.0, kWallUnknownMeters));
    // The depth plane is at 0.25. Both test matrices map a metre to 1/1024.
    for (var i = 0u; i < 4u; i++) {
        let metres = array<f32, 4>(4.0, 100.0, 450.0, -60.0)[i];
        let p = vec3f(0.5, 0.5, 0.25 + metres / 1024.0);
        result[1][i] = groundVisibility(p, vec3f(1.0, 1.0, 1.0));
        result[2][i] = groundVisibility(p, vec3f(0.0, 1.0, 1.0));
    }
}`;
  const mask = new Float32Array(GroundShadowMaskUniformLayout.byteLength / 4);
  writeGroundShadowMaskUniform(mask, mat4Identity(), 16, 16, 1 / 1024, 1);
  const shadow = new Float32Array(ShadowUniformLayout.byteLength / 4);
  const cascade = { ...ShadowUniform.disabled.near, uvMinimum: [0, 0], uvMaximum: [1, 1], texelSizeUV: [1 / 16, 1 / 16] } as const;
  writeShadowUniform(shadow, 0, { ...ShadowUniform.disabled, strength: 0.22, near: cascade, far: cascade });
  await page.route("**/light-test", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto("/light-test");
  const samples = await page.evaluate(async ({ code, uniforms }) => {
    const adapter = await navigator.gpu.requestAdapter();
    const device = await adapter!.requestDevice();
    try {
      device.pushErrorScope("validation");
      const pipeline = await device.createComputePipelineAsync({ layout: "auto", compute: { module: device.createShaderModule({ code }), entryPoint: "probe" } });
      const texture = device.createTexture({ size: [16, 16, 2], format: "depth16unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT });
      const output = device.createBuffer({ size: 48, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const read = device.createBuffer({ size: 48, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const encoder = device.createCommandEncoder();
      for (const baseArrayLayer of [0, 1]) {
        const view = texture.createView({ dimension: "2d", baseArrayLayer, arrayLayerCount: 1 });
        encoder.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view, depthClearValue: 0.25, depthLoadOp: "clear", depthStoreOp: "store" } }).end();
      }
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          ...uniforms.map((data, binding) => {
            const buffer = device.createBuffer({ size: data.length * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
            device.queue.writeBuffer(buffer, 0, new Float32Array(data));
            return { binding, resource: { buffer } };
          }),
          { binding: 2, resource: texture.createView({ dimension: "2d-array" }) },
          { binding: 3, resource: device.createSampler({ compare: "less-equal", minFilter: "linear", magFilter: "linear" }) },
          { binding: 4, resource: device.createSampler() },
          { binding: 7, resource: { buffer: output } },
        ],
      }));
      pass.dispatchWorkgroups(1);
      pass.end();
      encoder.copyBufferToBuffer(output, 0, read, 0, output.size);
      device.queue.submit([encoder.finish()]);
      const error = await device.popErrorScope();
      if (error) throw new Error(error.message);
      await read.mapAsync(GPUMapMode.READ);
      return Array.from(new Float32Array(read.getMappedRange()));
    } finally {
      device.destroy();
    }
  }, { code: shader, uniforms: [[...mask], [...shadow]] });
  expect(samples[0]).toBeLessThan(samples[1]!);
  expect(samples[1]).toBeLessThan(0.95);
  expect(samples[2]).toBeGreaterThan(0.99);
  expect(samples[3]).toBe(1);
  expect(samples[4], "next to a caster").toBeLessThan(0.02);
  expect(samples[5]).toBeGreaterThan(0.2);
  expect(samples[5]).toBeLessThan(samples[6]!);
  expect(samples[6], "a distant silhouette").toBeGreaterThan(0.65);
  expect(samples[6]).toBeLessThan(1);
  expect(samples[7], "lit ground").toBe(1);
  expect(samples[8], "far window").toBeCloseTo(0.4, 3);
  expect(samples[11], "lit ground in the far window").toBe(1);
});
