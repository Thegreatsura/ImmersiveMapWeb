// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { labelAtlasAssets, loadLabelAtlasTexture } from "../labels/drawers/label-gpu.ts";
import { SYSTEM_GLYPH_DISTANCE_RANGE, SYSTEM_GLYPH_EM_TEXELS, type SystemGlyphPicture } from "../labels/glyphs/system-glyph.ts";
import type { DrawSystemGlyphs } from "../labels/glyphs/system-glyph-atlas.ts";
import { GlyphAtlasBook } from "../wasm/frame_wasm/frame_wasm.js";
import { layOutTileGridText, type TileGridAtlas, type TileGridTextLayout } from "./tile-grid-atlas.ts";

/** What the GPU draws the texts from: the table of the glyphs and the texture their pictures are in. */
export interface TileGridFontPicture {
  readonly atlas: TileGridAtlas;
  readonly texture: GPUTexture;
}

/** The font the tile grid writes its texts with: the system's (`SystemTileGridFont`), or the baked one (`BakedTileGridFont`). */
export interface TileGridFont {
  /** Moves when a text that was `pending` may be laid out now. */
  readonly revision: number;
  /** Moves when the layouts given before are no longer good: their glyphs left the table. */
  readonly generation: number;
  /** A text's layout, `undefined` for one that draws nothing, `pending` while its glyphs are on their way, which asking for it starts. */
  layOut(text: string): TileGridTextLayout | "pending" | undefined;
  /** What the texts laid out are drawn from, the same object until it changes. `undefined` while it is on its way, which asking for it starts. */
  picture(): TileGridFontPicture | undefined;
  destroy(): void;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

// MARK: The system's font

/** The side of the system font's texture, in texels: the baked atlas's own. */
const SYSTEM_FONT_SIDE = 2048;
/** How often a batch of pictures is asked for: the workers that were drawing it may have been replaced. */
const MAXIMUM_DRAW_ATTEMPTS = 3;

/** Latin and Cyrillic with their digits and punctuation, whose every character is drawn by itself (the core's `system_glyphs::is_plain`). */
const plainText = /^[\u0020-\u00ac\u00ae-\u02ff\u0400-\u0482\u048a-\u052f]*$/;

/**
 * The pieces of a text the canvas draws whole: the characters of a plain
 * text, which the tiles' numbers share, and any other text as one piece, so
 * that the browser orders it, joins its letters and sets its marks.
 */
export function tileGridTextPieces(text: string): readonly string[] {
  return plainText.test(text) ? [...text] : [text];
}

/**
 * The system's font, in every script the system has a font for. The pictures
 * are drawn by a tile worker's canvas as the texts first ask for them, into
 * a texture of the grid's own: it is there on a map whose labels are off,
 * and the grid's texts take no room from the map's names. The one channel of
 * a picture is written to all four, which the grid's shader reads as it
 * reads the baked atlas.
 *
 * A full texture is emptied, and the texts of the next frame are drawn into
 * it anew. Texts that do not fit an empty one are left out.
 */
export class SystemTileGridFont implements TileGridFont {
  revision = 0;
  generation = 0;

  private book: GlyphAtlasBook | undefined;
  private texture: GPUTexture | undefined;
  private current: TileGridFontPicture | undefined;
  /** The table being filled, which every batch of pictures makes a new `TileGridAtlas` of. */
  private indices = new Map<string, number>();
  private boxes: number[] = [];
  private advances: number[] = [];
  private drawn: number[] = [];
  private readonly wanted = new Set<string>();
  private drawing: ReadonlySet<string> | undefined;
  private destroyed = false;

  constructor(
    private readonly device: GPUDevice,
    /** Draws the pictures (`WorkerTilePipeline.drawGlyphs`), of the workers the map has now. */
    private readonly draw: DrawSystemGlyphs,
    /** Pictures have landed: a frame is wanted. */
    private readonly onChange: () => void,
    private readonly side = SYSTEM_FONT_SIDE,
  ) {}

  layOut(text: string): TileGridTextLayout | "pending" | undefined {
    const pieces = tileGridTextPieces(text);
    const missing = pieces.filter((piece) => !this.indices.has(piece));
    if (missing.length === 0) return this.current === undefined ? undefined : layOutTileGridText(this.current.atlas, pieces);
    for (const piece of missing) if (this.drawing?.has(piece) !== true) this.wanted.add(piece);
    if (this.drawing === undefined && this.wanted.size > 0) {
      this.drawing = new Set();
      // Behind the frame, so that all its texts go in one batch.
      queueMicrotask(() => void this.drawWanted());
    }
    return "pending";
  }

  picture(): TileGridFontPicture | undefined {
    return this.current;
  }

  destroy(): void {
    this.destroyed = true;
    this.texture?.destroy();
    this.book?.free();
    this.book = undefined;
  }

  private async drawWanted(): Promise<void> {
    while (this.wanted.size > 0 && !this.destroyed) {
      const pieces = [...this.wanted];
      this.wanted.clear();
      this.drawing = new Set(pieces);
      const pictures = await this.drawPictures(pieces);
      if (this.destroyed) return;
      if (pictures === undefined) continue;
      this.take(pieces, pictures);
      this.revision++;
      this.onChange();
    }
    this.drawing = undefined;
  }

  private async drawPictures(pieces: readonly string[]): Promise<SystemGlyphPicture[] | undefined> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.draw(pieces.map((text) => ({ text, bold: true })));
      } catch (error) {
        if (this.destroyed) return undefined;
        if (attempt < MAXIMUM_DRAW_ATTEMPTS) continue;
        console.error(`ImmersiveMap could not draw the tile grid's text: ${messageOf(error)}`);
        return undefined;
      }
    }
  }

  /** Takes a batch of pictures into the texture and the table. */
  private take(pieces: readonly string[], pictures: readonly SystemGlyphPicture[]): void {
    const startedEmpty = this.indices.size === 0;
    const { side } = this;
    const book = (this.book ??= new GlyphAtlasBook(side));
    const texture = (this.texture ??= this.device.createTexture({
      label: "tile grid glyph atlas",
      size: [side, side],
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    }));
    for (const [index, piece] of pieces.entries()) {
      const { width, height, pixels, advance, left, bottom } = pictures[index]!;
      const corner = width > 0 && height > 0 ? book.place(piece, width, height) : -1;
      if (corner < 0) {
        if (width > 0 && height > 0 && !startedEmpty) {
          this.empty();
          return;
        }
        // Nothing to draw, or no room in an empty texture: the piece only advances.
        this.add(piece, advance, undefined);
        continue;
      }
      // Held, or the next pictures would push it out.
      book.hold(piece);
      const x = corner & 0xffff;
      const y = corner >>> 16;
      const texels = new Uint8Array(width * height * 4);
      for (let i = 0; i < pixels.length; i++) texels.fill(pixels[i]!, i * 4, i * 4 + 4);
      this.device.queue.writeTexture({ texture, origin: [x, y] }, texels, { bytesPerRow: width * 4, rowsPerImage: height }, [width, height]);
      const em = SYSTEM_GLYPH_EM_TEXELS;
      this.add(piece, advance, [left / em, bottom / em, (left + width) / em, (bottom + height) / em, x / side, (y + height) / side, (x + width) / side, y / side]);
    }
    this.current = {
      texture,
      atlas: {
        table: Float32Array.from(this.boxes),
        indices: this.indices,
        advances: Float32Array.from(this.advances),
        drawn: Uint8Array.from(this.drawn),
        distanceRange: SYSTEM_GLYPH_DISTANCE_RANGE,
        emTexels: SYSTEM_GLYPH_EM_TEXELS,
        emSize: 1,
      },
    };
  }

  private add(piece: string, advance: number, box: readonly number[] | undefined): void {
    this.indices.set(piece, this.advances.length);
    this.advances.push(advance / SYSTEM_GLYPH_EM_TEXELS);
    this.drawn.push(box === undefined ? 0 : 1);
    this.boxes.push(...(box ?? [0, 0, 0, 0, 0, 0, 0, 0]));
  }

  /** Lets go of every picture. The texts are asked for again, those in view first. */
  private empty(): void {
    this.book?.free();
    this.book = undefined;
    this.indices = new Map();
    this.boxes = [];
    this.advances = [];
    this.drawn = [];
    this.generation++;
  }
}

// MARK: The baked font

/** The bold label atlas, for a map drawn with the baked glyphs: the labels' own texture, or one loaded for the grid on a map without labels. */
export class BakedTileGridFont implements TileGridFont {
  revision = 0;
  readonly generation = 0;

  private atlas: TileGridAtlas | undefined;
  private current: TileGridFontPicture | undefined;
  private ownTexture: GPUTexture | undefined;
  private loadingAtlas = false;
  private loadingTexture = false;
  private destroyed = false;

  constructor(
    private readonly device: GPUDevice,
    private readonly loadAtlas: () => Promise<TileGridAtlas>,
    /** The bold label atlas as the labels hold it, `undefined` on a map whose labels are off. */
    private readonly labelAtlasTexture: () => GPUTexture | undefined,
    private readonly onChange: () => void,
  ) {}

  layOut(text: string): TileGridTextLayout | "pending" | undefined {
    if (this.atlas !== undefined) return layOutTileGridText(this.atlas, text);
    if (!this.loadingAtlas) {
      this.loadingAtlas = true;
      this.loadAtlas().then((atlas) => {
        this.atlas = atlas;
        this.revision++;
        if (!this.destroyed) this.onChange();
      }, this.report);
    }
    return "pending";
  }

  picture(): TileGridFontPicture | undefined {
    const { atlas } = this;
    if (this.current !== undefined || atlas === undefined) return this.current;
    const shared = this.labelAtlasTexture();
    if (shared !== undefined) return (this.current = { atlas, texture: shared });
    if (!this.loadingTexture) {
      this.loadingTexture = true;
      loadLabelAtlasTexture(this.device, labelAtlasAssets.bold, "tile grid atlas").then((texture) => {
        if (this.destroyed) {
          texture.destroy();
          return;
        }
        this.ownTexture = texture;
        this.current = { atlas, texture };
        this.onChange();
      }, this.report);
    }
    return undefined;
  }

  destroy(): void {
    this.destroyed = true;
    this.ownTexture?.destroy();
  }

  private readonly report = (error: unknown): void => {
    if (!this.destroyed) console.error(`ImmersiveMap could not load the tile grid's font: ${messageOf(error)}`);
  };
}
