// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { expect, test } from "vitest";
import type { Tile } from "../tile.ts";
import { DeduplicatedTilesFIFO } from "./deduplicated-fifo.ts";

const tile = (x: number): Tile => ({ x, y: 0, z: 10 });

function drain(queue: DeduplicatedTilesFIFO): number[] {
  const drained: number[] = [];
  for (let next = queue.dequeue(); next; next = queue.dequeue()) drained.push(next.x);
  return drained;
}

test("a full queue keeps the first tiles, the most needed, and takes no more", () => {
  const queue = new DeduplicatedTilesFIFO(3);
  for (const x of [0, 1, 2]) expect(queue.enqueue(tile(x))).toBe(true);
  expect(queue.enqueue(tile(3))).toBe(false);
  expect(queue.dequeue()).toEqual(tile(0));
  // A refused tile is taken once there is room, and one that waits keeps its place.
  expect(queue.enqueue(tile(3))).toBe(true);
  expect(queue.enqueue(tile(1))).toBe(false);
  expect(drain(queue)).toEqual([1, 2, 3]);
  expect(queue.count).toBe(0);
});
