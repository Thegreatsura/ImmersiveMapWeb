// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/// <reference lib="webworker" />

/**
 * A tile worker's canvas: what measures the pieces of the map's text in
 * the system's fonts for the parser (the Wasm `GlyphHost`), and draws
 * their pictures for the atlas. The browser chooses the face for every
 * character, the system's own and the ones it falls back to, and shapes a
 * word of a script that joins its letters as it draws it.
 *
 * A piece is measured and drawn alone, from its place on the baseline, at
 * the atlas's em. Its picture is the whole pixels its ink covers and a
 * margin of half the distance range around them. The measuring and the
 * drawing read the box from one function, and every worker has the same
 * fonts, so a picture drawn by one worker fits the vertices another laid
 * out.
 */

import { SYSTEM_GLYPH_DISTANCE_RANGE, SYSTEM_GLYPH_EM_TEXELS, type SystemGlyph, type SystemGlyphPicture } from "../labels/glyphs/system-glyph.ts";

/** The texels a picture reaches past the glyph's ink on every side: the outer half of the range. */
const MARGIN = SYSTEM_GLYPH_DISTANCE_RANGE / 2;
/** The widest and the tallest a picture is drawn: a longer word is not shown. */
const MAXIMUM_PICTURE_WIDTH = 1536;
const MAXIMUM_PICTURE_HEIGHT = 256;
/** The width of the page the pictures of one batch are drawn on. */
const PAGE_WIDTH = 2048;

/** The system's face, then what a system without one has. The weights are the Swift engine's: semibold and regular. */
const fontOf = (bold: boolean): string => `${bold ? 600 : 400} ${SYSTEM_GLYPH_EM_TEXELS}px system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif`;

/** A piece's advance and its picture's box from its place on the baseline, y up, in texels. */
interface Box {
  advance: number;
  left: number;
  bottom: number;
  right: number;
  top: number;
}

/** Turns the coverage a canvas drew into a distance field (the Wasm `glyphDistanceField`). */
export type DistanceField = (coverage: Uint8Array, width: number, height: number) => Uint8Array;

export class SystemGlyphCanvas {
  /** What tells this system's fonts from another's: they change with the system and the browser. */
  readonly identity: string;
  private readonly measuring: OffscreenCanvasRenderingContext2D;
  private readonly segmenter: Intl.Segmenter | undefined;
  private page: { canvas: OffscreenCanvas; context: OffscreenCanvasRenderingContext2D } | undefined;

  constructor() {
    const context = new OffscreenCanvas(1, 1).getContext("2d");
    if (context === null) throw new Error("the tile worker has no canvas to measure text with");
    this.measuring = context;
    this.prepare(context);
    this.segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "word" }) : undefined;
    this.identity = hashOf(navigator.userAgent);
  }

  /** Whether a worker of this browser can measure and draw text. */
  static isSupported(): boolean {
    return typeof OffscreenCanvas === "function";
  }

  private prepare(context: OffscreenCanvasRenderingContext2D): void {
    context.textBaseline = "alphabetic";
    context.textAlign = "left";
    context.direction = "ltr";
    context.fillStyle = "#fff";
  }

  private box(text: string, bold: boolean): Box {
    const context = this.measuring;
    context.font = fontOf(bold);
    const metrics = context.measureText(text);
    const inkLeft = -metrics.actualBoundingBoxLeft;
    const inkRight = metrics.actualBoundingBoxRight;
    const inkTop = metrics.actualBoundingBoxAscent;
    const inkBottom = -metrics.actualBoundingBoxDescent;
    const empty = { advance: metrics.width, left: 0, bottom: 0, right: 0, top: 0 };
    if (!(inkRight > inkLeft) || !(inkTop > inkBottom)) return empty;
    const left = Math.floor(inkLeft - MARGIN);
    const bottom = Math.floor(inkBottom - MARGIN);
    const right = Math.ceil(inkRight + MARGIN);
    const top = Math.ceil(inkTop + MARGIN);
    if (right - left > MAXIMUM_PICTURE_WIDTH || top - bottom > MAXIMUM_PICTURE_HEIGHT) return empty;
    return { advance: metrics.width, left, bottom, right, top };
  }

  // MARK: The parser's host (crates/worker-wasm `GlyphHost`)

  /** A piece's advance and its picture's box: advance, left, bottom, right, top. An empty box draws nothing. */
  measure(text: string, bold: boolean): Float32Array {
    const box = this.box(text, bold);
    return Float32Array.of(box.advance, box.left, box.bottom, box.right, box.top);
  }

  /** The starts of the words of a text, as UTF-16 offsets: where a name written without spaces may break. */
  wordStarts(text: string): Uint32Array {
    if (this.segmenter === undefined) return new Uint32Array(0);
    const starts: number[] = [];
    for (const segment of this.segmenter.segment(text)) starts.push(segment.index);
    return Uint32Array.from(starts);
  }

  /** The height of a line in ems. */
  lineHeight(bold: boolean): number {
    const context = this.measuring;
    context.font = fontOf(bold);
    const metrics = context.measureText("Hg");
    const height = (metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent) / SYSTEM_GLYPH_EM_TEXELS;
    return Number.isFinite(height) && height > 0 ? height : 1.2;
  }

  // MARK: The pictures

  /**
   * The pictures of the glyphs, in their order: all drawn on one page and
   * read back once, then each turned into its distance field.
   */
  draw(glyphs: readonly SystemGlyph[], distanceField: DistanceField): SystemGlyphPicture[] {
    const boxes = glyphs.map((glyph) => this.box(glyph.text, glyph.bold));
    // The pictures in rows across the page.
    const cells: { x: number; y: number; width: number; height: number }[] = [];
    let x = 0;
    let y = 0;
    let rowHeight = 0;
    for (const box of boxes) {
      const width = box.right - box.left;
      const height = box.top - box.bottom;
      if (x + width > PAGE_WIDTH && x > 0) {
        x = 0;
        y += rowHeight;
        rowHeight = 0;
      }
      cells.push({ x, y, width, height });
      x += width;
      rowHeight = Math.max(rowHeight, height);
    }
    const pageHeight = y + rowHeight;
    const empty = ({ advance, left, bottom }: Box): SystemGlyphPicture => ({ width: 0, height: 0, pixels: new Uint8Array(0), advance, left, bottom });
    if (pageHeight === 0) return boxes.map(empty);
    const { canvas, context } = this.pageOf(pageHeight);
    context.clearRect(0, 0, canvas.width, canvas.height);
    glyphs.forEach((glyph, index) => {
      const cell = cells[index]!;
      if (cell.width === 0) return;
      const box = boxes[index]!;
      context.save();
      // A neighbour's ink never reaches into the picture.
      context.beginPath();
      context.rect(cell.x, cell.y, cell.width, cell.height);
      context.clip();
      context.font = fontOf(glyph.bold);
      context.fillText(glyph.text, cell.x - box.left, cell.y + box.top);
      context.restore();
    });
    const page = context.getImageData(0, 0, PAGE_WIDTH, pageHeight).data;
    return cells.map((cell, index) => {
      const box = boxes[index]!;
      if (cell.width === 0 || cell.height === 0) return empty(box);
      const coverage = new Uint8Array(cell.width * cell.height);
      for (let row = 0; row < cell.height; row++) {
        let source = ((cell.y + row) * PAGE_WIDTH + cell.x) * 4 + 3;
        const target = row * cell.width;
        for (let column = 0; column < cell.width; column++, source += 4) coverage[target + column] = page[source]!;
      }
      const field = distanceField(coverage, cell.width, cell.height);
      // The field leaves the Wasm memory as a buffer of its own, which the worker transfers.
      return { width: cell.width, height: cell.height, pixels: new Uint8Array(field), advance: box.advance, left: box.left, bottom: box.bottom };
    });
  }

  private pageOf(height: number): { canvas: OffscreenCanvas; context: OffscreenCanvasRenderingContext2D } {
    if (this.page === undefined || this.page.canvas.height < height) {
      const canvas = new OffscreenCanvas(PAGE_WIDTH, Math.max(height, 256));
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (context === null) throw new Error("the tile worker has no canvas to draw text with");
      this.page = { canvas, context };
    }
    this.prepare(this.page.context);
    return this.page;
  }
}

/** A short stable name for a string (FNV-1a, 32 bits). */
function hashOf(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return (hash >>> 0).toString(16);
}
