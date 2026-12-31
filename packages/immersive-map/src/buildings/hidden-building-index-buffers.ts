// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The index buffers the buildings draw from while models stand in for some
 * of them, a port of the Swift `HiddenBuildingIndexBuffers`.
 *
 * A building names the model that stands in for it, and a tile knows where
 * the buildings of each model lie in its indices. The tile's own buffer
 * cannot change: the building comes back when its model goes, and the frames
 * in flight still read it. So a tile with hidden buildings gets a working
 * buffer of its own, a copy of its indices without their ranges
 * (`BuildingTileContents.withoutModels`), and draws that, in one call again.
 * The vertices are shared, only indices are copied, and only for the tiles
 * that hold a hidden building.
 *
 * WebGPU reads no buffer back on the CPU, so the copy is a compute pass
 * (`BuildingIndexCopier`, encoded before the frame's passes) reading the
 * tile's buffer as storage and writing the working one, 16-bit indices two
 * to a word. Swift copies on the CPU. A drawn index needs no alignment in
 * WebGPU (the draw takes a first index), so the cells of a working buffer
 * follow one another.
 *
 * A working buffer is built in the frame the drawn models change and kept
 * for as long as its tile lives. A change of the models reaches the tiles
 * that name one of those that came or went and no others: a city street
 * draws thousands of models, and one more of them is one tile's work. With no model drawn the tile draws its own
 * indices, and the working buffer waits: the same models drawn again cost
 * nothing. The buildings of the drawn models and the ones of the models the app
 * has hidden have buffers of their own: the first leave the world pass and
 * cast by their far faces alone, the second cast nothing.
 */

import type { BuildingIndexLayout } from "../wasm/frame_wasm/frame_wasm.js";

/** What a tile's buildings draw from this frame. */
export type HiddenBuildingIndices =
  /** The tile's own indices, whole: it holds no hidden building. */
  | { readonly kind: "whole" }
  /** The working buffer, from its start, and where each cell starts in it, the count last (empty for a tile kept whole). */
  | { readonly kind: "working"; readonly buffer: GPUBuffer; readonly indexCount: number; readonly cellStarts: readonly number[] }
  /** Nothing: every building of the tile is hidden. */
  | { readonly kind: "none" };

/** The copy that fills a working buffer: four words a run, the first index written, the first index read, the count and a zero (building-index-copy.wgsl). */
export interface WorkingLayout {
  readonly runs: Uint32Array;
  readonly indexCount: number;
}

/** A tile whose buildings an entry answers for. */
export interface HiddenBuildingOwner {
  readonly isDestroyed: boolean;
  /** The ids of the models the tile has a building for: what can hide something of it. */
  readonly namedModels: readonly string[];
  /** `undefined` for a tile with no building. */
  readonly contents: { withoutModels(models: string[]): BuildingIndexLayout | undefined } | undefined;
}

interface Entry {
  /** Whether a model the tile names came or went since the entry was made: it is checked again before it answers. */
  isStale: boolean;
  /** The runs the working buffer holds, `undefined` for a tile that draws whole. */
  runs: Uint32Array | undefined;
  indices: HiddenBuildingIndices;
}

const whole: HiddenBuildingIndices = { kind: "whole" };
const none: HiddenBuildingIndices = { kind: "none" };

export class HiddenBuildingIndexBuffers<Owner extends HiddenBuildingOwner> {
  /** The fewest entries worth a sweep for the ones of released tiles. */
  static readonly minimumSweepEntryCount = 64;
  private sweepEntryCount = HiddenBuildingIndexBuffers.minimumSweepEntryCount;
  private models: ReadonlySet<string> = new Set();
  private isHidingNothing = true;
  private readonly entries = new Map<Owner, Entry>();
  /** The tiles with an entry that name a model, by its id. */
  private ownersByModel = new Map<string, Owner[]>();

  /** `makeWorkingBuffer` makes the buffer of a layout, its copy queued. */
  constructor(private readonly makeWorkingBuffer: (owner: Owner, layout: WorkingLayout) => GPUBuffer) {}

  /**
   * Takes the models the frame draws, whose buildings it leaves out. Called
   * once a frame before the tiles ask: the comparison is the only work a
   * frame with the same models does here, and the tiles naming a model that
   * came or went are the only ones asked again. With none drawn the last models
   * are kept, and the working buffers with them, for the models' return.
   */
  update(models: ReadonlySet<string>): void {
    this.isHidingNothing = models.size === 0;
    if (this.isHidingNothing || models === this.models) return;
    const last = this.models;
    this.models = models;
    for (const id of models) if (!last.has(id)) this.markStale(id);
    for (const id of last) if (!models.has(id)) this.markStale(id);
  }

  private markStale(model: string): void {
    for (const owner of this.ownersByModel.get(model) ?? []) {
      const entry = this.entries.get(owner);
      if (entry !== undefined) entry.isStale = true;
    }
  }

  /** What `owner`'s tile draws its buildings from, the ones of the last `update`'s models left out. */
  indices(owner: Owner): HiddenBuildingIndices {
    if (this.isHidingNothing) return whole;
    const entry = this.entries.get(owner);
    if (entry !== undefined && !entry.isStale) return entry.indices;
    const hidden = owner.namedModels.filter((id) => this.models.has(id));
    const layout = hidden.length === 0 ? undefined : owner.contents?.withoutModels(hidden);
    const runs = layout?.runs;
    if (entry !== undefined && sameRuns(entry.runs, runs)) {
      // Another set of models that takes the same buildings out of this
      // tile: its working buffer stands.
      entry.isStale = false;
      layout?.free();
      return entry.indices;
    }
    if (entry?.indices.kind === "working") entry.indices.buffer.destroy();
    let indices = whole;
    if (layout !== undefined) {
      const { indexCount } = layout;
      indices = indexCount === 0 ? none : { kind: "working", buffer: this.makeWorkingBuffer(owner, { runs: runs!, indexCount }), indexCount, cellStarts: [...layout.cellStarts] };
      layout.free();
    }
    if (entry === undefined) this.register(owner);
    this.entries.set(owner, { isStale: false, runs, indices });
    this.sweepIfNeeded();
    return indices;
  }

  /** Destroys every working buffer. */
  destroy(): void {
    for (const entry of this.entries.values()) if (entry.indices.kind === "working") entry.indices.buffer.destroy();
    this.entries.clear();
    this.ownersByModel.clear();
  }

  private register(owner: Owner): void {
    for (const id of owner.namedModels) {
      const owners = this.ownersByModel.get(id);
      if (owners === undefined) this.ownersByModel.set(id, [owner]);
      else owners.push(owner);
    }
  }

  /** Drops the entries of released tiles, and their working buffers with them, once the entries have doubled since the last sweep. */
  private sweepIfNeeded(): void {
    if (this.entries.size <= this.sweepEntryCount) return;
    for (const [owner, entry] of this.entries) {
      if (!owner.isDestroyed) continue;
      if (entry.indices.kind === "working") entry.indices.buffer.destroy();
      this.entries.delete(owner);
    }
    this.ownersByModel = new Map();
    for (const owner of this.entries.keys()) this.register(owner);
    this.sweepEntryCount = Math.max(HiddenBuildingIndexBuffers.minimumSweepEntryCount, this.entries.size * 2);
  }
}

function sameRuns(a: Uint32Array | undefined, b: Uint32Array | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((value, i) => value === b[i]);
}
