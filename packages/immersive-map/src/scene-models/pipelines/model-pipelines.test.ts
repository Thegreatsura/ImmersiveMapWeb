// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { expect, test, vi } from "vitest";
import { makeFakeDevice } from "../../testing/fake-gpu.ts";
import { StandingPipelines } from "../../tile/pipelines/standing-pipelines.ts";
import type { TilePipelineContext } from "../../tile/pipelines/tile-pipeline.ts";
import { ModelPipelines } from "./model-pipelines.ts";

test.each([true, false])("only compact tile fragments opt into adaptive panes (clip distances %s)", clipDistances => {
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
  expect(adaptive).toEqual(["compact model tile", "compact model tile clipped"]);
});
