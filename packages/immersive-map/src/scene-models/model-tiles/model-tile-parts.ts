// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The parts a tile's generated houses repeat, as the frame counts and draws
 * them: a port of the Swift `ModelTilePartLoad` and of the runs'
 * grouping of `ModelTileInstanceMesh`. A tile holds each shape once and a
 * placement for every place it stands at, and a run of placements names the
 * model it belongs to by that model's range of the tile's indices, the
 * owner. The owner's painted pieces stay in the tile: they are what a house
 * draws by when its parts are not taken, and their ranges are what the
 * frame's culling, a change of zoom and the app's hidden models choose by.
 *
 * The core's worker decodes and checks the parts (`model_tile::instances`),
 * so what is read here is cut by the counts its metadata gives
 * (`readModelTileParts`). Parts that do not fit their block are left out,
 * and the tile draws painted.
 */

import type { ModelPartLimits } from "../../configuration/building-tiles-settings.ts";
import type { ModelTileRun } from "./model-tile-cells.ts";
import type { DecodedModelTile, ModelTileInstanceRun, ModelTileMeta } from "./model-tile-format.ts";

/** The 24-byte vertex of a shape (the core's `instances::VERTEX_STRIDE`). */
export const MODEL_PART_VERTEX_STRIDE = 24;
/** The 64 bytes of a placement (the core's `instances::INSTANCE_STRIDE`). */
export const MODEL_PART_PLACEMENT_STRIDE = 64;
/** The bytes before the placements in their storage, the box of the tile's models (the core's `instances::STORAGE_HEADER`). */
export const MODEL_PART_STORAGE_HEADER = 32;

/** A run of a tile's placements: one shape at the places it stands at on one model. */
export interface ModelPartRun {
  /** The owner's range of the tile's indices, of its shadow indices for a run of the shadow pass. */
  readonly ownerFirst: number;
  readonly ownerEnd: number;
  /** The shape's range of the parts' indices. */
  readonly firstIndex: number;
  readonly indexCount: number;
  /** The run's range of the placements. */
  readonly firstInstance: number;
  readonly instanceEnd: number;
}

/** The parts of a tile, cut out of their block. */
export interface ModelTileParts {
  readonly vertices: Uint8Array<ArrayBuffer>;
  readonly indices: Uint8Array<ArrayBuffer>;
  /** The box of the tile's models, then the placements. */
  readonly storage: Uint8Array<ArrayBuffer>;
  readonly placementCount: number;
  /** The runs of the world pass, in the placements' order. */
  readonly runs: readonly ModelPartRun[];
  /** The runs of the shadow pass. */
  readonly shadowRuns: readonly ModelPartRun[];
}

/** One draw of a shape: every placement of consecutive runs of it. */
export interface ModelPartBatch {
  readonly firstIndex: number;
  readonly indexCount: number;
  readonly firstInstance: number;
  readonly instanceCount: number;
}

function isCount(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0;
}

/** The runs as the frame reads them, `undefined` when one names what is past its block. */
function readRuns(runs: readonly ModelTileInstanceRun[], ownerIndexCount: number, indexCount: number, placementCount: number): ModelPartRun[] | undefined {
  if (!Array.isArray(runs)) return undefined;
  const read: ModelPartRun[] = [];
  for (const run of runs) {
    if (!Array.isArray(run) || run.length !== 6 || !run.every(isCount)) return undefined;
    const [ownerFirst, ownerEnd, firstIndex, indexEnd, firstInstance, instanceEnd] = run as readonly number[] as ModelTileInstanceRun;
    const isOwner = ownerFirst < ownerEnd && ownerEnd <= ownerIndexCount;
    const isShape = firstIndex < indexEnd && indexEnd <= indexCount && firstIndex % 3 === 0 && indexEnd % 3 === 0;
    const isPlaced = firstInstance < instanceEnd && instanceEnd <= placementCount;
    if (!isOwner || !isShape || !isPlaced) return undefined;
    read.push({ ownerFirst, ownerEnd, firstIndex, indexCount: indexEnd - firstIndex, firstInstance, instanceEnd });
  }
  return read;
}

/**
 * The parts a decoded tile brings, `undefined` for a tile without any and
 * for one whose block is not what its metadata says: the tile then draws its
 * painted pieces.
 */
export function readModelTileParts({ meta, instances: block }: DecodedModelTile, shadowIndexCount = meta.shadowIndexCount ?? 0): ModelTileParts | undefined {
  const described = meta.instances;
  if (described === undefined || block === undefined) return undefined;
  const { vertexBytes, indexBytes } = described;
  if (!isCount(vertexBytes) || !isCount(indexBytes) || vertexBytes === 0 || indexBytes === 0) return undefined;
  if (vertexBytes % MODEL_PART_VERTEX_STRIDE !== 0 || indexBytes % 12 !== 0) return undefined;
  const placementBytes = block.byteLength - vertexBytes - indexBytes - MODEL_PART_STORAGE_HEADER;
  if (placementBytes <= 0 || placementBytes % MODEL_PART_PLACEMENT_STRIDE !== 0) return undefined;
  const placementCount = placementBytes / MODEL_PART_PLACEMENT_STRIDE;
  const runs = readRuns(described.runs, meta.indexCount, indexBytes / 4, placementCount);
  const shadowRuns = readRuns(described.shadowRuns, shadowIndexCount, indexBytes / 4, placementCount);
  if (runs === undefined || shadowRuns === undefined || runs.length + shadowRuns.length === 0) return undefined;
  return {
    vertices: block.subarray(0, vertexBytes),
    indices: block.subarray(vertexBytes, vertexBytes + indexBytes),
    storage: block.subarray(vertexBytes + indexBytes),
    placementCount,
    runs,
    shadowRuns,
  };
}

/**
 * What the parts of a tile cost: every placement of every shape counted,
 * the depth-only work of the shadow pass twice. The owners are resolved
 * once, when the tile loads, so a busy frame can keep the ordinary landmarks
 * of a mixed tile.
 */
export class ModelTilePartLoad {
  private constructor(
    /** The ids of the models that have parts. */
    readonly owners: ReadonlySet<string>,
    readonly triangles: number,
    readonly placements: number,
    readonly shapes: number,
    readonly bytes: number,
    private readonly colorCalls: number,
    private readonly shadowCalls: number,
    private readonly colorRuns: number,
    private readonly runsByID: ReadonlyMap<string, number>,
  ) {}

  static of(parts: ModelTileParts, meta: Pick<ModelTileMeta, "models" | "cells">): ModelTilePartLoad {
    const models = meta.models.filter((model) => model.indexCount > 0);
    const tileCells = Array.isArray(meta.cells) ? meta.cells : [];
    // The owners lie in the cells' order. The culling takes or leaves a
    // whole cell, a tile giving way to finer ones included.
    const cells = new Map<number, number>();
    let cell = 0;
    for (const model of models) {
      while (cell < tileCells.length && tileCells[cell]!.firstIndex + tileCells[cell]!.indexCount <= model.firstIndex) cell++;
      cells.set(model.firstIndex, cell);
    }
    const starts = new Map<number, number>();
    const shapes = new Set<number>();
    let triangles = 0;
    let placements = 0;
    let colorCalls = 0;
    let shape = -1;
    let lastCell = -1;
    let lastInstance = -1;
    let groups = 0;
    for (const run of parts.runs) {
      const count = run.instanceEnd - run.firstInstance;
      placements += count;
      triangles += count * (run.indexCount / 3);
      shapes.add(run.firstIndex);
      starts.set(run.ownerFirst, (starts.get(run.ownerFirst) ?? 0) + 1);
      const current = cells.get(run.ownerFirst) ?? run.ownerFirst;
      // The runs of the two passes share one table of placements, so a run
      // that does not follow the last one has a run of the shadow pass
      // before it, and never joins the last one's draw.
      if (run.firstIndex !== shape || run.firstInstance !== lastInstance) {
        shape = run.firstIndex;
        groups = 0;
      }
      lastInstance = run.instanceEnd;
      // The runs of a shape in N cells one after another take half of N
      // draws at the most, rounded up: two kept groups need one left out
      // between them to be two draws.
      if (groups === 0 || lastCell !== current) {
        if (groups % 2 === 0) colorCalls++;
        groups++;
        lastCell = current;
      }
    }
    let shadowCalls = 0;
    for (const run of parts.shadowRuns) {
      const count = (run.instanceEnd - run.firstInstance) * 2;
      placements += count;
      triangles += count * (run.indexCount / 3);
      shapes.add(run.firstIndex);
      // A window of the light may cut any of the casters out.
      shadowCalls += 2;
    }
    const runsByID = new Map<string, number>();
    for (const model of models) {
      const count = starts.get(model.firstIndex);
      if (count !== undefined) runsByID.set(model.id, count);
    }
    const bytes = parts.vertices.byteLength + parts.indices.byteLength + parts.placementCount * MODEL_PART_PLACEMENT_STRIDE;
    return new ModelTilePartLoad(new Set(runsByID.keys()), triangles, placements, shapes.size, bytes, colorCalls, shadowCalls, parts.runs.length, runsByID);
  }

  /**
   * The cost of the owners' painted pieces alone, of a tile whose parts are
   * over a limit of a tile or could not be put on the GPU.
   */
  painted(meta: Pick<ModelTileMeta, "models">): ModelTilePartLoad {
    let indices = 0;
    for (const model of meta.models) {
      if (this.owners.has(model.id)) indices += model.indexCount + 2 * (model.shadowIndexCount ?? 0);
    }
    return new ModelTilePartLoad(this.owners, Math.floor(indices / 3), 0, 0, 0, 0, 0, 0, new Map());
  }

  /**
   * The draw calls the parts take with the models of `hidden` left out.
   * Leaving one owner's run out may cut a draw in two, and no more than a
   * draw a run that is left is ever needed.
   */
  drawCalls(hidden: ReadonlySet<string>): number {
    if (hidden.size === 0 || this.colorRuns === 0) return this.colorCalls + this.shadowCalls;
    let removed = 0;
    for (const [id, runs] of this.runsByID) {
      if (hidden.has(id)) removed += runs;
    }
    return Math.min(this.colorCalls + removed, this.colorRuns - removed) + this.shadowCalls;
  }

  /** Whether the tile's parts are within the limits of a tile (`ModelPartLimits`). A tile over one of them draws its painted pieces. */
  canUpload(limits: Pick<ModelPartLimits, "tileTriangles" | "tilePlacements" | "tileShapes" | "tileBytes">): boolean {
    return this.triangles <= limits.tileTriangles && this.placements <= limits.tilePlacements && this.shapes <= limits.tileShapes && this.bytes <= limits.tileBytes;
  }
}

/**
 * What of a tile's `indexCount` indices no run of `runs` owns, in the index
 * buffer's order: the models that draw by their own pieces in a tile with
 * parts.
 */
export function ownerComplement(runs: readonly ModelPartRun[], indexCount: number): ModelTileRun[] {
  const owners = new Map<number, number>();
  for (const run of runs) owners.set(run.ownerFirst, run.ownerEnd);
  const kept: ModelTileRun[] = [];
  let first = 0;
  for (const [ownerFirst, ownerEnd] of [...owners].sort((a, b) => a[0] - b[0])) {
    if (first < ownerFirst) kept.push([first, ownerFirst]);
    first = Math.max(first, ownerEnd);
  }
  if (first < indexCount) kept.push([first, indexCount]);
  return kept;
}

/** Whether `index` lies in one of `runs`, which are in the index buffer's order with no run over another. */
function holds(runs: readonly ModelTileRun[], index: number): boolean {
  let low = 0;
  let high = runs.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (runs[middle]![1] <= index) low = middle + 1;
    else high = middle;
  }
  return low < runs.length && runs[low]![0] <= index;
}

/**
 * The draws of `runs` whose owners begin in `visible`, the runs of the
 * tile's indices the frame draws, every run for `undefined`. The runs of a
 * shape one after another in the placements are one draw.
 */
export function partBatches(runs: readonly ModelPartRun[], visible: readonly ModelTileRun[] | undefined): ModelPartBatch[] {
  const batches: { firstIndex: number; indexCount: number; firstInstance: number; instanceCount: number }[] = [];
  const owners = new Map<number, boolean>();
  for (const run of runs) {
    if (visible !== undefined) {
      let isVisible = owners.get(run.ownerFirst);
      if (isVisible === undefined) {
        isVisible = holds(visible, run.ownerFirst);
        owners.set(run.ownerFirst, isVisible);
      }
      if (!isVisible) continue;
    }
    const last = batches.at(-1);
    if (last !== undefined && last.firstIndex === run.firstIndex && last.indexCount === run.indexCount && last.firstInstance + last.instanceCount === run.firstInstance) {
      last.instanceCount = run.instanceEnd - last.firstInstance;
    } else {
      batches.push({ firstIndex: run.firstIndex, indexCount: run.indexCount, firstInstance: run.firstInstance, instanceCount: run.instanceEnd - run.firstInstance });
    }
  }
  return batches;
}

/** One tile's parts as the frame's budget ranks them. */
export interface ModelPartCandidate<Key> {
  /** What the tile is deferred by: its mesh. */
  readonly key: Key;
  readonly load: ModelTilePartLoad;
  /**
   * Whether the tile may draw its parts at all. False for a tile of a
   * layered zoom and for one finer than the camera's zoom, which stands in
   * while a coarser one is on its way.
   */
  readonly isEligible: boolean;
  /** Whether the tile's box may show. The tiles beside the view are loaded too, and rank behind the ones in it. */
  readonly isVisible: boolean;
  /** The square of the distance from the eye to the middle of the tile's box. */
  readonly rangeSquared: number;
  /** The square the tile is drawn in, what tells two tiles at one distance apart: z, x, y and the copy of the world. */
  readonly square: readonly [z: number, x: number, y: number, worldWrap: number];
}

/**
 * The tiles whose parts a frame does not draw, a port of the Swift
 * `ModelTileRenderSubsystem.deferredParts`: the ones that may not draw them
 * at all, and the ones past the frame's limits of triangles, placements and
 * draw calls, counted over the tiles in view first, the nearest first. A
 * whole tile is taken or left before it hides any building, and what the
 * view's edge and the app's hidden models leave out can only lower the cost
 * taken, so the work is a tile's, with no walk over its houses.
 */
export function deferredParts<Key>(candidates: readonly ModelPartCandidate<Key>[], limits: Pick<ModelPartLimits, "frameTriangles" | "framePlacements" | "frameDrawCalls">, hidden: ReadonlySet<string>): Set<Key> {
  const deferred = new Set<Key>();
  const ranked: ModelPartCandidate<Key>[] = [];
  for (const candidate of candidates) {
    if (candidate.isEligible) ranked.push(candidate);
    else deferred.add(candidate.key);
  }
  ranked.sort((a, b) => {
    if (a.isVisible !== b.isVisible) return a.isVisible ? -1 : 1;
    if (a.rangeSquared !== b.rangeSquared) return a.rangeSquared - b.rangeSquared;
    for (let i = 0; i < 4; i++) {
      if (a.square[i] !== b.square[i]) return a.square[i]! - b.square[i]!;
    }
    return 0;
  });
  let triangles = limits.frameTriangles;
  let placements = limits.framePlacements;
  let calls = limits.frameDrawCalls;
  for (const { key, load } of ranked) {
    const needed = load.drawCalls(hidden);
    if (load.triangles > triangles || load.placements > placements || needed > calls) {
      deferred.add(key);
      continue;
    }
    triangles -= load.triangles;
    placements -= load.placements;
    calls -= needed;
  }
  return deferred;
}
