// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { expect, test } from "vitest";
import { mat4Identity } from "../../math/matrix.ts";
import { TreeVisibility } from "./tree-visibility.ts";

function trees(xs: number[]): Uint8Array {
  const data = new Float32Array(xs.length * 4);
  const packed = new Uint32Array(data.buffer);
  xs.forEach((x, i) => {
    data.set([x, 0, 1], i * 4);
    packed[i * 4 + 3] = i === 2 ? 0xffc12345 : i;
  });
  return new Uint8Array(data.buffer);
}

test("trees outside the view remain if a low light can cast them into the picture", () => {
  const frame = new TreeVisibility();
  const bytes = trees([0, 4, 9]);
  frame.begin(mat4Identity(), [0, 0, 1]);
  frame.append(bytes, [[0, 3]], 0, 1, 0, 0, 4096);
  expect(frame.count).toBe(1);
  frame.begin(mat4Identity(), [1, 0, 0]);
  frame.append(bytes, [[0, 3]], 0, 1, 0, 0, 4096);
  expect(frame.count).toBe(2);
  expect(frame.instances).toEqual(new Uint32Array(bytes.buffer, 0, 8));
});

test("the species partition preserves packed bits and gaps in the selected quarters", () => {
  const frame = new TreeVisibility();
  const bytes = trees([0, 0, 0, 0, 0]);
  const result = (share: number) => {
    frame.begin(mat4Identity(), [0, 0, 1]);
    frame.append(bytes, [[0, 3], [4, 5]], share, 1, 0, 0, 4096);
    return [...frame.instances].filter((_, i) => i % 4 === 3);
  };
  expect(result(0)).toEqual([0, 1, 0xffc12345, 4]);
  const a = result(1);
  const b = result(2);
  expect(a).toContain(0);
  expect(b).toContain(1);
  expect([...a, ...b].sort()).toEqual(result(0).sort());
});

test("growth keeps the instances of earlier tiles and beginning a frame resets the count", () => {
  const frame = new TreeVisibility();
  frame.begin(mat4Identity(), [0, 0, 1]);
  const bytes = trees(Array(800).fill(0));
  frame.append(bytes, [[0, 2]], 0, 1, 0, 0, 1);
  frame.append(bytes, [[2, 800]], 0, 1, 0, 0, 1);
  expect(frame.instances).toEqual(new Uint32Array(bytes.buffer));
  frame.begin(mat4Identity(), [0, 0, 1]);
  expect(frame.instances.length).toBe(0);
});
