// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The library of surfaces the models share: the package's file as the core
// writes it, and what is not such a file.

import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import { readModelSurfaces } from "./model-tile-surfaces.ts";

/** The texels of a layer's pyramid, 256 down to 1 a side. */
const pyramidBytes = (4 ** 9 - 1) / 3 * 4;

async function deflated(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
const file = (header: readonly number[], body: Uint8Array): Uint8Array<ArrayBuffer> => Uint8Array.from([...header, ...body]);
const magic = [0x49, 0x4d, 0x53, 0x46];

describe("readModelSurfaces", () => {
  test("reads the package's library: whole pyramids of opaque layers", async () => {
    const bundled = new Uint8Array(await readFile(new URL("../../../assets/surfaces-v1.bin", import.meta.url)));
    const surfaces = (await readModelSurfaces(bundled))!;
    expect(surfaces.layerCount).toBeGreaterThan(0);
    expect(surfaces.pixels.byteLength).toBe(surfaces.layerCount * pyramidBytes);
  });

  test("reads the layers one pyramid after another", async () => {
    const pixels = new Uint8Array(2 * pyramidBytes).fill(7, pyramidBytes);
    const surfaces = (await readModelSurfaces(file([...magic, 1, 2], await deflated(pixels))))!;
    expect(surfaces.layerCount).toBe(2);
    expect([surfaces.pixels[0], surfaces.pixels[pyramidBytes], surfaces.pixels.byteLength]).toEqual([0, 7, 2 * pyramidBytes]);
  });

  test("a file that is not a library this engine reads is none", async () => {
    const body = await deflated(new Uint8Array(pyramidBytes));
    expect(await readModelSurfaces(file([0x49, 0x4d, 0x53, 0x49, 1, 1], body)), "another file").toBeUndefined();
    expect(await readModelSurfaces(file([...magic, 2, 1], body)), "another version").toBeUndefined();
    expect(await readModelSurfaces(file([...magic, 1, 0], body)), "no layer").toBeUndefined();
    expect(await readModelSurfaces(file([...magic, 1, 2], body)), "fewer texels than its layers").toBeUndefined();
    expect(await readModelSurfaces(file([...magic, 1, 1], Uint8Array.of(0xff, 0xff, 0xff))), "no DEFLATE").toBeUndefined();
    expect(await readModelSurfaces(Uint8Array.from(magic))).toBeUndefined();
  });
});
