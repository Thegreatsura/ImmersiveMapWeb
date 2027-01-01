// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SystemGlyph, SystemGlyphPicture } from "../labels/glyphs/system-glyph.ts";
import { TILE_GRID_ATLAS_GLYPH_FLOATS } from "./tile-grid-atlas.ts";
import { SystemTileGridFont, tileGridTextPieces } from "./tile-grid-font.ts";

beforeEach(() => vi.stubGlobal("GPUTextureUsage", { TEXTURE_BINDING: 4, COPY_DST: 2 }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A picture 24 by 48 texels, half an em by one, that moves the pen by half an em. A space draws nothing. */
const pictureOf = ({ text }: SystemGlyph): SystemGlyphPicture =>
  text === " "
    ? { width: 0, height: 0, pixels: new Uint8Array(0), advance: 12, left: 0, bottom: 0 }
    : { width: 24, height: 48, pixels: new Uint8Array(24 * 48).fill(200), advance: 24, left: 0, bottom: -12 };

function makeFont(side = 2048, draw = async (glyphs: SystemGlyph[]) => glyphs.map(pictureOf)) {
  const writes: { origin: readonly number[]; data: Uint8Array }[] = [];
  const texture = { destroy: vi.fn() };
  const device = {
    createTexture: () => texture,
    queue: { writeTexture: (to: { origin: readonly number[] }, data: Uint8Array) => writes.push({ origin: to.origin, data }) },
  } as unknown as GPUDevice;
  const asked: string[][] = [];
  const onChange = vi.fn();
  const font = new SystemTileGridFont(device, (glyphs) => (asked.push(glyphs.map((glyph) => glyph.text)), draw(glyphs)), onChange, side);
  return { font, asked, writes, onChange, texture };
}

/** Lets the batch asked for land. */
const landed = (font: SystemTileGridFont, revision: number) => vi.waitFor(() => expect(font.revision).toBe(revision));

describe("the pieces of a text", () => {
  test("a plain text is its characters, and any other is drawn whole", () => {
    expect(tileGridTextPieces("15/3")).toEqual(["1", "5", "/", "3"]);
    expect(tileGridTextPieces("Дом é")).toEqual(["Д", "о", "м", " ", "é"]);
    for (const text of ["حي 5", "区 5", "हिन्दी", "e\u0301"]) expect(tileGridTextPieces(text)).toEqual([text]);
  });
});

describe("SystemTileGridFont", () => {
  test("the texts of a frame are drawn in one batch, each piece once, and laid out when it lands", async () => {
    const { font, asked, writes, onChange } = makeFont();
    expect([font.layOut("1/2"), font.layOut("2 1"), font.picture()]).toEqual(["pending", "pending", undefined]);
    await landed(font, 1);
    expect(asked).toEqual([["1", "/", "2", " "]]);
    expect(onChange).toHaveBeenCalledTimes(1);
    const layout = font.layOut("1 2");
    if (layout === undefined || layout === "pending") throw new Error("no layout");
    // Half an em, a quarter of one for the space, and half an em.
    expect([layout.widthEm, layout.heightEm]).toEqual([1.25, 1]);
    // The one channel goes to all four, which the shader reads as the baked atlas.
    expect(writes).toHaveLength(3);
    expect([writes[0]!.data.length, ...new Set(writes[0]!.data)]).toEqual([24 * 48 * 4, 200]);
    const { atlas } = font.picture()!;
    const [x, y] = writes[0]!.origin as [number, number];
    const one = atlas.indices.get("1")! * TILE_GRID_ATLAS_GLYPH_FLOATS;
    expect([...atlas.table.subarray(one, one + TILE_GRID_ATLAS_GLYPH_FLOATS)]).toEqual([0, -0.25, 0.5, 0.75, x / 2048, (y + 48) / 2048, (x + 24) / 2048, y / 2048]);
    expect(asked, "nothing is asked for twice").toHaveLength(1);
  });

  test("a full texture is emptied and filled anew, and what does not fit an empty one is left out", async () => {
    const { font } = makeFont(128);
    font.layOut("ab");
    await landed(font, 1);
    const many = "cdefghijklmnopqrstuvwxyz";
    font.layOut(many);
    await landed(font, 2);
    expect(font.generation).toBe(1);
    expect(font.layOut("ab"), "its glyphs are gone").toBe("pending");
    expect(font.layOut(many)).toBe("pending");
    await landed(font, 3);
    expect(font.generation, "a batch too large for an empty texture empties it no more").toBe(1);
    const layout = font.layOut(many);
    if (layout === undefined || layout === "pending") throw new Error("no layout");
    expect(layout.records.length / 4).toBeGreaterThan(0);
    expect(layout.records.length / 4).toBeLessThan(many.length);
  });

  test("a batch the workers dropped is asked for again, and one that keeps failing is said once", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let failures = 1;
    const { font, asked } = makeFont(2048, async (glyphs) => {
      if (failures-- > 0) throw new Error("the tile workers stopped");
      return glyphs.map(pictureOf);
    });
    font.layOut("1");
    await landed(font, 1);
    expect([asked.length, error.mock.calls.length]).toEqual([2, 0]);
    failures = 10;
    font.layOut("2");
    await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
    expect([font.revision, asked.length]).toEqual([1, 5]);
  });

  test("pictures that land after the map is gone are let go", async () => {
    const { font, writes, onChange } = makeFont();
    font.layOut("1");
    font.destroy();
    await new Promise((resolve) => setTimeout(resolve));
    expect([writes.length, onChange.mock.calls.length]).toEqual([0, 0]);
  });
});
