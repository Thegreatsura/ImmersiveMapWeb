// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { expect, test } from "vitest";
import { TreeBuildingClearance } from "./tree-building-clearance.ts";

type Roofs = Parameters<TreeBuildingClearance<object>["trees"]>[2];

/** Roofs over the trees numbered `under`. */
function makeScene() {
  const clearance = new TreeBuildingClearance<object>();
  const roofs = (sources: number[], under: number[]): Roofs => ({
    sources: () => Uint32Array.from(sources),
    treesOffBuildings: (_z: number, _x: number, _y: number, bytes: Uint8Array | number[]) => {
      const instances = Uint8Array.from(bytes);
      if (under.length === 0) return undefined;
      const left = Array.from({ length: instances.byteLength / 16 }, (_, i) => i).filter((i) => !under.includes(i));
      return { instances: Uint8Array.from(left.flatMap((i) => [...instances.slice(i * 16, i * 16 + 16)])), quarterStarts: new Uint32Array(0), free: () => undefined } as unknown as ReturnType<Roofs["treesOffBuildings"]>;
    },
  });
  const treeBytes = Uint8Array.from({ length: 48 }, (_, i) => Math.floor(i / 16));
  const tile = { tile: { z: 15, x: 1, y: 1 }, trees: { byteOffset: 256, count: 3, quarterStarts: [] }, treeBytes };
  const frame = (over: Roofs, owner: object | undefined) => {
    clearance.beginFrame();
    const trees = owner === undefined ? undefined : clearance.trees(owner, tile, over);
    clearance.endFrame();
    return trees;
  };
  return { roofs, own: treeBytes, frame };
}

test("a tile's trees draw as they are with no building on one, else from a copy without the covered", () => {
  const { roofs, own, frame } = makeScene();
  const owner = {};
  expect(frame(roofs([], []), owner)).toMatchObject({ bytes: own, trees: { byteOffset: 256, count: 3 } });
  expect(frame(roofs([7, 15], []), owner)!.bytes).toBe(own);
  const cleared = frame(roofs([8, 15], [1]), owner)!;
  expect(cleared.trees).toEqual({ byteOffset: 0, count: 2, quarterStarts: [] });
  expect([cleared.bytes[0], cleared.bytes[16]]).toEqual([0, 2]);
  expect(frame(roofs([8, 15], [1]), owner)!.bytes, "kept while the same buildings stand").toBe(cleared.bytes);
});

test("other buildings make another copy, no tree left draws none, and a tile left behind lets go", () => {
  const { roofs, frame } = makeScene();
  const owner = {};
  const first = frame(roofs([8, 15], [1]), owner)!;
  const second = frame(roofs([9, 15], [2]), owner)!;
  expect(second.bytes).not.toBe(first.bytes);
  expect(second.bytes[16]).toBe(1);
  expect(frame(roofs([10, 15], [0, 1, 2]), owner)).toBeUndefined();
  const kept = frame(roofs([8, 15], [1]), owner)!;
  frame(roofs([], []), undefined);
  expect(frame(roofs([8, 15], [1]), owner)!.bytes).not.toBe(kept.bytes);
});
