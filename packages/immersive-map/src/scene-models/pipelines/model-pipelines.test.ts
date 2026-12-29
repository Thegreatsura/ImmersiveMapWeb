// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { expect, test, vi } from "vitest";
import { makeFakeDevice } from "../../testing/fake-gpu.ts";
import { StandingPipelines } from "../../tile/pipelines/standing-pipelines.ts";
import type { TilePipelineContext } from "../../tile/pipelines/tile-pipeline.ts";
import modelTileSource from "../shaders/model-tile.wgsl?raw";
import { MODEL_PART_PLACEMENT_STRIDE, MODEL_PART_STORAGE_HEADER, MODEL_PART_VERTEX_STRIDE } from "../model-tiles/model-tile-parts.ts";
import { MODEL_TILE_VERTEX_STRIDE, ModelPipelines } from "./model-pipelines.ts";

test.each([true, false])("only the model tiles' fragments opt into adaptive panes (clip distances %s)", clipDistances => {
  const { device } = makeFakeDevice();
  const context: TilePipelineContext = { device, colorFormat: "bgra8unorm", depthStencilFormat: "depth24plus-stencil8", sampleCount: 1 };
  const standing = new StandingPipelines(context, device.createBindGroupLayout({ entries: [] }));
  const create = vi.spyOn(device, "createRenderPipeline");
  const models = new ModelPipelines(context, standing, clipDistances);
  void models.pipelines;

  const adaptive: string[] = [];
  for (const [{ label, vertex, fragment }] of create.mock.calls) {
    expect(vertex.constants?.kAdaptiveWindowDetail, label).toBeUndefined();
    if (fragment?.constants?.kAdaptiveWindowDetail !== undefined) {
      expect(fragment.constants.kAdaptiveWindowDetail).toBe(1);
      adaptive.push(label!);
    }
  }
  expect(adaptive).toEqual(["model tile", "model tile clipped", "model tile parts", "model tile parts clipped"]);
});

test("a model tile's vertex says how tall its model is, after the windows", () => {
  const { device } = makeFakeDevice();
  const context: TilePipelineContext = { device, colorFormat: "bgra8unorm", depthStencilFormat: "depth24plus-stencil8", sampleCount: 1 };
  const create = vi.spyOn(device, "createRenderPipeline");
  void new ModelPipelines(context, new StandingPipelines(context, device.createBindGroupLayout({ entries: [] })), true).pipelines;

  const tiles = create.mock.calls.map(([descriptor]) => descriptor).filter(({ label }) => label === "model tile" || label === "model tile clipped");
  expect(tiles).toHaveLength(2);
  for (const { vertex } of tiles) {
    const [layout] = [...vertex.buffers!];
    expect(layout!.arrayStride).toBe(MODEL_TILE_VERTEX_STRIDE);
    expect([...layout!.attributes].at(-1)).toEqual({ shaderLocation: 5, offset: 20, format: "uint16x2" });
  }
});

test("the parts of a tile's houses draw a shape of 24-byte vertices by the placements in group 2", () => {
  const { device } = makeFakeDevice();
  const context: TilePipelineContext = { device, colorFormat: "bgra8unorm", depthStencilFormat: "depth24plus-stencil8", sampleCount: 1 };
  const layouts = vi.spyOn(device, "createBindGroupLayout");
  const create = vi.spyOn(device, "createRenderPipeline");
  void new ModelPipelines(context, new StandingPipelines(context, device.createBindGroupLayout({ entries: [] })), true).pipelines;

  const byLabel = new Map(create.mock.calls.map(([descriptor]) => [descriptor.label, descriptor]));
  for (const label of ["model tile parts", "model tile parts clipped"]) {
    const { vertex, fragment } = byLabel.get(label)!;
    expect(vertex.entryPoint).toBe("instancedModelTileVertex");
    expect(fragment!.entryPoint, "the painted pieces' fragment").toBe("compactModelTileFragment");
    const [layout] = [...vertex.buffers!];
    expect(layout!.arrayStride).toBe(MODEL_PART_VERTEX_STRIDE);
    expect([...layout!.attributes]).toEqual([
      { shaderLocation: 0, offset: 0, format: "float32x3" },
      { shaderLocation: 1, offset: 12, format: "snorm8x4" },
      { shaderLocation: 2, offset: 16, format: "float32x2" },
    ]);
  }
  const caster = byLabel.get("model tile parts caster")!;
  expect(caster.vertex.entryPoint).toBe("instancedModelTileShadowVertex");
  expect(caster.fragment).toBeUndefined();
  expect([...caster.vertex.buffers!][0]!.arrayStride).toBe(MODEL_PART_VERTEX_STRIDE);

  // The shader's bindings, and the layouts that meet them.
  expect(modelTileSource).toContain("@group(2) @binding(2) var<storage, read> modelParts: ModelParts;");
  expect(modelTileSource).toContain("@group(3) @binding(1) var sharedSurfaces: texture_2d_array<f32>;");
  expect(modelTileSource).toContain("@group(3) @binding(2) var sharedSurfaceSampler: sampler;");
  const entries = (label: string) => [...layouts.mock.calls.map(([descriptor]) => descriptor).find((descriptor) => descriptor.label === label)!.entries];
  expect(entries("model tile parts")).toEqual([{ binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage", minBindingSize: MODEL_PART_STORAGE_HEADER + MODEL_PART_PLACEMENT_STRIDE } }]);
  expect(entries("model tile lighting").slice(1)).toEqual([
    { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float", viewDimension: "2d-array" } },
    { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
  ]);
});

test("the lighting group is another once the shared surfaces are in", () => {
  const { device } = makeFakeDevice();
  const context: TilePipelineContext = { device, colorFormat: "bgra8unorm", depthStencilFormat: "depth24plus-stencil8", sampleCount: 1 };
  const models = new ModelPipelines(context, new StandingPipelines(context, device.createBindGroupLayout({ entries: [] })), true);
  const placeholder = models.modelTileLightingGroup;
  expect(models.modelTileLightingGroup).toBe(placeholder);
  models.setSharedSurfaces(device.createTexture({ size: [256, 256, 1], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING }));
  expect(models.modelTileLightingGroup).not.toBe(placeholder);
});
