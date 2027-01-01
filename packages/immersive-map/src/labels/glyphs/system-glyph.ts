// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The glyphs of the system's fonts, as the worker that sets a tile's names
 * and the main thread that keeps their pictures both know them (the web's
 * side of the Swift `CoreTextGlyphSource`).
 *
 * A browser draws text with the system's fonts but names no glyph of a
 * font, so a glyph here is a piece of text a canvas draws whole: a
 * character with its marks, or a whole word of a script whose letters join
 * (the core's `system-glyphs`). Its key in a label vertex is a face
 * over a number, 21 bits (`text_layout::GlyphKey`): the faces 0 and 1 name a
 * single character in bold and in thin, the faces 2 and 3 a piece of the
 * tile's own list (`glyphTexts` in its metadata).
 */

/** A piece of text and the weight it is drawn in. */
export interface SystemGlyph {
  readonly text: string;
  readonly bold: boolean;
}

/** A glyph's picture: a distance field of one channel, a byte a texel, the top row first. Nothing to draw is zero by zero. */
export interface SystemGlyphPicture {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array<ArrayBuffer>;
  /** How far the glyph moves the pen, and its picture's left and bottom edges from the pen's place on the baseline, y up, in texels. */
  readonly advance: number;
  readonly left: number;
  readonly bottom: number;
}

/** Atlas texels per em: the size the canvas sets its font at (crates/worker-wasm `EM_TEXELS`). */
export const SYSTEM_GLYPH_EM_TEXELS = 48;
/** The width of the distance field's range in texels (crates/worker-wasm `DISTANCE_RANGE`). */
export const SYSTEM_GLYPH_DISTANCE_RANGE = 16;

const GLYPH_BITS = 21;
const GLYPH_MASK = (1 << GLYPH_BITS) - 1;

/** The glyph a vertex's key names, `undefined` for a key that names none. */
export function systemGlyphOfKey(key: number, tileTexts: readonly string[]): SystemGlyph | undefined {
  const face = key >>> GLYPH_BITS;
  const number = key & GLYPH_MASK;
  if (face < 2) {
    if (number > 0x10ffff || (number >= 0xd800 && number <= 0xdfff)) return undefined;
    return { text: String.fromCodePoint(number), bold: face === 0 };
  }
  if (face < 4) {
    const text = tileTexts[number];
    return text === undefined ? undefined : { text, bold: face === 2 };
  }
  return undefined;
}

/** A glyph's name in the atlas's books: its weight, then its text. */
export const systemGlyphName = (glyph: SystemGlyph): string => (glyph.bold ? "b" : "t") + glyph.text;
