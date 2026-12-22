// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { beforeAll, expect, test } from "vitest";
import { Frustum } from "../camera/frustum.ts";
import { mat4Identity } from "../math/matrix.ts";
import { makeTestParser, prepareBuildings, type TestBuilding } from "../testing/building-tiles.ts";
import type { TileParser } from "../wasm/worker_wasm/worker_wasm.js";
import { drawBuildingBlocks, packBuildings } from "./building-draw-blocks.ts";
import { EXTRUDED_VERTEX_STRIDE, readExtrudedGeometry, type PreparedBuildingTile } from "./building-tile-format.ts";

let parser: TileParser;
beforeAll(async () => { parser = await makeTestParser(); });

const tile = { z: 14, x: 10707, y: 7005 };
const neighbourhood: TestBuilding[] = Array.from({ length: 320 }, (_, i) => {
  const n = (i * 79) % 320;
  return { id: i + 1, at: [40 + (n % 20) * 201, 40 + Math.floor(n / 20) * 250], side: 80, height: 20 };
});

function views({ meta, arena }: PreparedBuildingTile) {
  const g = readExtrudedGeometry(meta, arena.byteLength)!;
  const Index = g.indexFormat === "uint16" ? Uint16Array : Uint32Array;
  const indices = new Index(arena, g.firstIndex * Index.BYTES_PER_ELEMENT, g.indexCount);
  const vertices = new Int16Array(arena, g.vertexOffset, g.vertexByteCount / 2);
  return { indices, vertices };
}

test("packing keeps every triangle in its quarter, bounded by the block it is drawn in", () => {
  const input = prepareBuildings(parser, tile, neighbourhood);
  const { indices, vertices } = views(input);
  const original = indices.slice();
  const { blocks } = packBuildings(input);
  expect(blocks!.length).toBeGreaterThan(4);
  const triangles = (from: number, to: number, data: typeof indices) => {
    const out: string[] = [];
    for (let i = from; i < to; i += 3) out.push(data.subarray(i, i + 3).join(","));
    return out.sort();
  };
  const starts = input.meta.quarterIndexStarts.length ? input.meta.quarterIndexStarts : [0, indices.length];
  for (let i = 1; i < starts.length; i++) {
    const from = starts[i - 1]!, to = starts[i]!;
    expect(triangles(from, to, indices)).toEqual(triangles(from, to, original));
  }
  let start = 0;
  for (const { end, min, max } of blocks!) {
    expect(end).toBeGreaterThan(start);
    for (let i = start; i < end; i++) {
      const v = indices[i]! * (EXTRUDED_VERTEX_STRIDE / 2);
      for (let d = 0; d < 3; d++) {
        const p = vertices[v + d]!;
        if (!(min[d]! <= p && p <= max[d]!)) throw new Error("block missed a vertex");
      }
    }
    start = end;
  }
  expect(start).toBe(indices.length);
});

test("replacements keep stable offsets, and only the corresponding building contributes to their bounds", () => {
  const tower: TestBuilding = { id: 500, at: [610, 610], side: 180, height: 100, model: "tower" };
  const input = prepareBuildings(parser, tile, [...neighbourhood, tower]);
  const { indices } = views(input);
  const original = indices.slice();
  const packed = packBuildings(input);
  expect(packed.blocks).toBeUndefined();
  expect(indices).toEqual(original);
  const box = packed.bounds!.replacements!.get("tower")!;
  expect(box.min[0]).toBeCloseTo(609.75);
  expect(box.max[0]).toBeCloseTo(790.25);
  expect(box.min[2]).toBeLessThanOrEqual(0);
  expect(box.max[2]).toBeGreaterThan(0);
  expect(box.max[0]).toBeLessThan(packed.bounds!.max[0]);
});

test("bad ordinals leave the original draw intact", () => {
  const input = prepareBuildings(parser, tile, neighbourhood);
  const { indices, vertices } = views(input);
  vertices[5] = -1;
  const original = indices.slice();
  expect(packBuildings(input).blocks).toBeUndefined();
  expect(indices).toEqual(original);
});

test("blocks respect the selected quarter run, merge neighbours and leave gaps outside the view", () => {
  const clip = new Frustum(mat4Identity());
  const blocks = [0, 0, 8, -1, 0].map((x, i) => ({ end: (i + 1) * 12, min: [x * 4, 0, 0], max: [x * 4 + 1, 1, 1] }));
  const runs: number[][] = [];
  drawBuildingBlocks(blocks, clip, 3, 51, 0, 0, 4096, 1, (from, count) => runs.push([from, count]));
  expect(runs).toEqual([[3, 21], [36, 15]]);
});
