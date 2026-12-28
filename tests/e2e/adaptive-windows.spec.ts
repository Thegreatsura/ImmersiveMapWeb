// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { clipDistanceVariant } from "../../packages/immersive-map/src/globe/clip-distance-variant.ts";

// Pan over two bays so the fine and paired patterns both complete a period.
// Sample the production coverage function, including its unmodified night path.
test("daytime windows lose only unresolved detail and keep their mean glass area", async ({ page }) => {
  const file = resolve(import.meta.dirname, "../../packages/immersive-map/src/scene-models/shaders/model-tile.wgsl");
  const source = readFileSync(file, "utf8");
  const requires = /^\/\/ requires: (.+)$/m.exec(source)![1]!.split(" ");
  const module = clipDistanceVariant([...requires.map(name => readFileSync(resolve(dirname(file), name), "utf8")), source].join("\n"), false);
  const code = module + `
@group(0) @binding(30) var<storage, read_write> samples: array<vec4f, 256>;

fn pane(at: vec2f, shape: u32, rate: vec2f, day: f32) -> vec3f {
    return drawnWindowCoverage(at, shape, rate, 1.0, rate, day);
}

@compute @workgroup_size(64)
fn pan(@builtin(local_invocation_index) i: u32) {
    let x = (f32(i) + 0.5) / 32.0;
    let cell = vec2f(x, 0.5);
    let shape = 9u | (5u << 4u); // 9/16 of a bay by 7/10 of a storey
    let medium = vec2f(0.28, 0.06);
    let paired = vec2f(0.55, 0.06);
    let far = pane(cell, shape, vec2f(1.1), 1.0);
    samples[i] = vec4f(pane(cell, shape, vec2f(0.06), 1.0).x, pane(cell, shape, medium, 0.0).x,
                       pane(cell, shape, medium, 1.0).x, pane(cell, shape, paired, 1.0).x);
    samples[i + 64u] = vec4f(far.x, far.z, pane(cell, shape | 128u, vec2f(1.1), 1.0).x,
                             pane(cell, shape, medium, 0.5).x);
    samples[i + 128u] = vec4f(pane(vec2f(0.5, x), shape, vec2f(1.1, 0.06), 1.0).x,
                              pane(cell, shape, vec2f(0.06, 1.1), 1.0).x,
                              pane(cell, shape, paired, 1.0).z, pane(cell, shape, vec2f(0.06), 1.0).z);
    // Continuity through the changes of scale, including the disappearing arch.
    let f = 0.05 + x * 0.5;
    let at = vec2f(0.32, 0.76);
    samples[i + 192u] = vec4f(pane(at, shape, vec2f(f), 1.0).x, pane(at, shape, vec2f(f + 0.0001), 1.0).x,
                              pane(at, shape | 128u, vec2f(f), 1.0).x, pane(at, shape | 128u, vec2f(f + 0.0001), 1.0).x);
}`;
  await page.route("**/window-test", route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto("/window-test");
  const [original, day] = await page.evaluate(async code => {
    const adapter = await navigator.gpu.requestAdapter();
    const device = await adapter!.requestDevice();
    try {
      const module = device.createShaderModule({ code });
      const size = 256 * 16;
      async function run(constants: Record<string, number>) {
        const pipeline = await device.createComputePipelineAsync({ layout: "auto", compute: { module, entryPoint: "pan", constants } });
        const output = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
        const read = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 30, resource: { buffer: output } }] }));
        pass.dispatchWorkgroups(1);
        pass.end();
        encoder.copyBufferToBuffer(output, 0, read, 0, size);
        device.queue.submit([encoder.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        return Array.from(new Float32Array(read.getMappedRange()));
      }
      return [await run({}), await run({ kAdaptiveWindowDetail: 1 })] as const;
    } finally {
      device.destroy();
    }
  }, code);
  const channels = (data: number[]) => {
    const lane = (n: number) => Array.from({ length: 64 }, (_, i) => data[256 * Math.floor(n / 4) + 4 * i + n % 4]!);
    return {
      near: lane(0), night: lane(1), medium: lane(2), paired: lane(3),
      far: lane(4), farTint: lane(5), farArch: lane(6), dusk: lane(7),
      floors: lane(8), bays: lane(9), pairedTint: lane(10), nearTint: lane(11),
      zoom: lane(12), nextZoom: lane(13), arch: lane(14), nextArch: lane(15),
    };
  };
  const off = channels(original);
  const on = channels(day);
  const span = (a: number[]) => Math.max(...a) - Math.min(...a);
  const mean = (a: number[]) => a.reduce((sum, v) => sum + v, 0) / a.length;
  const deviation = (a: number[], b: number[]) => Math.max(...a.map((x, i) => Math.abs(x - b[i]!)));
  const slope = (a: number[]) => Math.max(...a.map((v, i) => Math.abs(v - a[(i + 1) % a.length]!)));
  const width = 9 / 16, height = 0.7;
  expect(day.every(v => Number.isFinite(v) && v >= 0 && v <= 1)).toBe(true);
  expect(deviation(on.near, off.near)).toBeLessThan(1e-5);
  expect(deviation(on.night, off.night)).toBeLessThan(1e-5);
  expect(deviation(on.night, off.medium), "default off").toBeLessThan(1e-5);
  expect(mean(on.medium)).toBeCloseTo(width, 4);
  expect(slope(on.medium)).toBeLessThan(slope(off.medium) * 0.7);
  expect(span(on.medium)).toBeGreaterThan(0.4);
  expect(mean(on.paired)).toBeCloseTo(width, 4);
  expect(span(on.paired)).toBeGreaterThan(0.1);
  expect(span(on.paired)).toBeLessThan(span(on.medium));
  expect(span(on.far)).toBeLessThan(1e-5);
  expect(mean(on.far)).toBeCloseTo(width * height, 5);
  expect(mean(on.farArch)).toBeCloseTo(width * (height - (1 - Math.PI / 4) * width / 2), 5);
  expect(deviation(on.dusk, on.night.map((v, i) => (v + on.medium[i]!) / 2))).toBeLessThan(1e-5);
  expect(span(on.floors)).toBeCloseTo(width, 5);
  expect(span(on.bays)).toBeCloseTo(height, 5);
  expect(Math.max(...on.farTint, ...on.pairedTint)).toBe(0);
  expect(Math.min(...on.nearTint)).toBe(1);
  expect(deviation(on.zoom, on.nextZoom)).toBeLessThan(0.002);
  expect(deviation(on.arch, on.nextArch)).toBeLessThan(0.002);
});
