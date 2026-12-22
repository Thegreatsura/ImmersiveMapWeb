// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { expect, test } from "vitest";
import { mat4Identity } from "../../math/matrix.ts";
import { makeFakeDevice } from "../../testing/fake-gpu.ts";
import { sampleGrid } from "./model-tile-culling.ts";
import type { ModelTileMesh } from "./model-tile-mesh.ts";
import { ModelTileTriangleCuller, type TriangleCullJob } from "./model-tile-triangle-culler.ts";

function fixture(waitForReuse?: boolean) {
  const { device, writes } = makeFakeDevice();
  const camera = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM });
  const mesh = { models: [{}], isDestroyed: false } as unknown as ModelTileMesh;
  const culler = new ModelTileTriangleCuller(device, camera, waitForReuse);
  const job: TriangleCullJob = { mesh, projectionView: mat4Identity(), model: mat4Identity(), depthBias: 0, runs: [0, 3], triangleCount: 3, record: 1 };
  let dispatches = 0;
  const encoder = {
    beginComputePass: () => ({ setBindGroup() {}, setPipeline() {}, dispatchWorkgroups() { dispatches++; }, end() {} }),
  } as unknown as GPUCommandEncoder;
  function draw(changes?: Partial<TriangleCullJob>, width = 128) {
    culler.encode(encoder, [{ ...job, ...changes }], width, 96, sampleGrid(1), () => ({}));
    return { indirect: culler.drawArguments(mesh) !== undefined, dispatches };
  }
  return { draw, writes, culler };
}

test("a moving view can draw direct ranges, then pack once and reuse the result with the current record", () => {
  const { draw, writes, culler } = fixture(true);
  expect(draw()).toEqual({ indirect: false, dispatches: 0 });
  expect(writes).toHaveLength(0);
  expect(draw()).toEqual({ indirect: true, dispatches: 3 });
  expect(draw({ record: 27 })).toEqual({ indirect: true, dispatches: 3 });
  expect([...new Uint32Array(writes.at(-1)!.data)]).toEqual([27]);

  const moved = mat4Identity();
  moved[12] = 0.5;
  expect(draw({ projectionView: moved })).toEqual({ indirect: false, dispatches: 3 });
  expect(draw({ projectionView: moved })).toEqual({ indirect: true, dispatches: 6 });
  expect(draw({ projectionView: moved, runs: [5, 3] })).toEqual({ indirect: false, dispatches: 6 });
  expect(draw({ projectionView: moved, runs: [5, 3] }, 256)).toEqual({ indirect: false, dispatches: 6 });
  culler.destroy();
});

test("the default path still culls changed views immediately", () => {
  const { draw, culler } = fixture();
  expect(draw()).toEqual({ indirect: true, dispatches: 3 });
  expect(draw()).toEqual({ indirect: true, dispatches: 3 });
  expect(draw({ depthBias: 0.1 })).toEqual({ indirect: true, dispatches: 6 });
  culler.destroy();
});
