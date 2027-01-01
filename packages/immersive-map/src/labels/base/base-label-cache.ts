// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The `labels` folder: the runtime label state after the schema-specific
 * decisions were made in the worker (language, fallback, identity, layout):
 * the base and road label caches, the collision inputs, the fades, the draw
 * batches and the surface label selection. It never knows the raw tile
 * schema.
 *
 * The base labels of the frame's tiles as one packed working set (the Swift
 * `BaseLabelCache`): the tiles in winner order (`BaseLabelSourceEntry`), the
 * labels the camera's zoom needs of each tile (`LabelZoomHead`) one run in
 * tile order, the runs end to end. A label's index in the set is its tile's
 * start plus its index in the tile, the number the tile's vertices carry
 * plus the start the draw adds.
 *
 * The same feature reaches the set from several tiles (an exact tile and the
 * coarser one standing in beside it), each copy under the feature's key. The
 * set keeps one, the copy of the tile earliest in winner order, per world
 * wrap, and marks the others as its copies (`labelCopyOf`), which take no
 * part in the frame.
 *
 * Everything here is rebuilt when the tile set changes and read otherwise.
 * The rank order is the tiles' own orders merged, never a sort of the whole
 * set. Repacking hands back the change (`LabelWorkingSetChange`): which runs
 * survived and where they went, so the frame's per-label state is carried by
 * copying runs.
 */

import type { VisibleTile } from "../../tile/placement/place-tile.ts";
import type { Tile } from "../../tile/tile.ts";
import { type LabelHeadRuns, labelHeadRuns } from "../../tile/store/label-runs.ts";
import type { GpuTile } from "../../tile/store/tile-gpu.ts";
import { type BaseLabelRanks, makeBaseLabelRanks, mergeRankRuns } from "../collisions/base-label-rank.ts";
import { LabelWorkingSetChange, type LabelBlockMove, type LabelRun } from "../common/label-working-set-change.ts";
import type { BaseLabelSourceEntry } from "./base-label-source-entry.ts";
import { ownerKeyString, sameOwner } from "./base-label-source-entry.ts";
import type { BaseLabelPresentation } from "./base-label-visibility-resolver.ts";
import type { LabelUVBounds } from "./label-tile-reach.ts";
import type { TileTextLabels } from "./tile-text-labels.ts";

/** What the label caches read of a resident tile. */
export interface LabelSourceTile {
  readonly tile: Tile;
  readonly gpu: GpuTile;
  readonly textLabels: TileTextLabels;
  /** The box of the tile's labels' points, past its edges where a named road runs past them (`LabelTileReach`). */
  readonly labelBounds: LabelUVBounds;
  /**
   * False while the glyphs of the tile's names are still being drawn
   * (`SystemGlyphAtlas.place`): its label vertices are not at their
   * pictures yet, so no frame reads its labels until then. A tile
   * without the field has its text ready.
   */
  isTextReady?: boolean;
}

/**
 * The record the label shaders read per label, written every frame: the
 * anchor on screen in device pixels (origin bottom left), whether it is
 * drawable, the shrink for its distance, the fade, the collision box in
 * points. Eight floats, 32 bytes (`LabelFrameRecord` in label-text.wgsl).
 */
export const LabelFrameRecordLayout = {
  floats: 8,
  bytes: 32,
  screenX: 0,
  screenY: 1,
  visible: 2,
  perspectiveScale: 3,
  fadeAlpha: 4,
  sizeX: 5,
  sizeY: 6,
} as const;

/** One tile's base labels to draw: its arena's runs, cut to the labels the set takes, and where its labels start in the set. */
export interface BaseLabelDrawBatch {
  readonly gpu: GpuTile;
  readonly runs: LabelHeadRuns;
  readonly globalLabelStart: number;
  readonly labelCount: number;
}

/** One tile's run of the set. */
export interface BaseLabelTileRecord {
  readonly ownerKey: VisibleTile;
  readonly resident: LabelSourceTile;
  readonly start: number;
  readonly count: number;
}

export class BaseLabelCache {
  private records: BaseLabelTileRecord[] = [];

  /** The number of labels in the set, the length of every per-label column. */
  labelCount = 0;
  /** Each label's tile as z, x, y. */
  tiles = new Int32Array(0);
  /** Each label's tile record (its place in `records`, the frame's tile slot). */
  tileSlots = new Int32Array(0);
  uv = new Float32Array(0);
  /** The height of the roof each label stands on, in metres, 0 for one on the ground. */
  roofMetres = new Float32Array(0);
  /** Each label's collision box half size in layout points, two per label. */
  halfSizes = new Float32Array(0);
  ranks: BaseLabelRanks = makeBaseLabelRanks(0);
  /** The set's labels in rank order, the order the collision solve places them in. Ties keep the earlier tile first. */
  rankOrder = new Int32Array(0);
  /** Each label's key, the identity a feature keeps across tiles. */
  keys = new BigUint64Array(0);
  presentation: BaseLabelPresentation = emptyPresentation(0);
  /** For each label the index of the copy of its feature the set keeps, -1 for a label the set keeps itself. */
  labelCopyOf = new Int32Array(0);
  /** The labels that are copies, in index order. */
  copyIndices: number[] = [];
  /** The per-frame records the shaders read (`LabelFrameRecordLayout`), the GPU staging. */
  frameRecords = new Float32Array(0);
  drawBatches: BaseLabelDrawBatch[] = [];

  /** The tile records in the set's order: a label's `tileSlots` entry indexes them. */
  get tileRecords(): readonly BaseLabelTileRecord[] {
    return this.records;
  }

  /** Each tile's labels as a run of the set, start and end pairs, in the set's order. */
  get tileRuns(): number[] {
    const runs: number[] = [];
    for (const record of this.records) runs.push(record.start, record.start + record.count);
    return runs;
  }

  /** The labels of a tile of the set, `undefined` for a tile not in it. */
  run(ownerKey: VisibleTile): LabelRun | undefined {
    const record = this.records.find((r) => sameOwner(r.ownerKey, ownerKey));
    return record === undefined ? undefined : [record.start, record.start + record.count];
  }

  /** The labels of an entry's tile, `undefined` when the set holds no such tile or another resident of it. */
  runOf(entry: BaseLabelSourceEntry<LabelSourceTile>): LabelRun | undefined {
    const record = this.records.find((r) => r.resident === entry.resident && sameOwner(r.ownerKey, entry.ownerKey));
    return record === undefined ? undefined : [record.start, record.start + record.count];
  }

  reset(): void {
    this.records = [];
    this.resize(0);
    this.drawBatches = [];
    this.copyIndices = [];
  }

  /**
   * Lays the tiles of `sourceEntries` out end to end and rewrites every
   * per-label column from their label sets. A tile that stays with the same
   * resident is a run that survived: its old and new place go into the
   * change. A tile whose resident was replaced counts as new, so its labels
   * fade in like a fresh tile's. A tile that stays with more labels than it
   * had brings the rest as arrived, and one with fewer leaves the rest as
   * departed.
   */
  repack(sourceEntries: readonly BaseLabelSourceEntry<LabelSourceTile>[]): LabelWorkingSetChange {
    const previousRecords = this.records;
    const previousIndexByOwner = new Map<string, number>();
    previousRecords.forEach((record, index) => previousIndexByOwner.set(ownerKeyString(record.ownerKey), index));
    const nextRecords: BaseLabelTileRecord[] = [];
    const moves: LabelBlockMove[] = [];
    const arrivedRuns: LabelRun[] = [];
    const departedRuns: LabelRun[] = [];
    const survived = new Uint8Array(previousRecords.length);
    let start = 0;
    for (const entry of sourceEntries) {
      const available = entry.resident.textLabels.count;
      const count = Math.min(Math.max(entry.labelCount ?? available, 0), available);
      const previousIndex = previousIndexByOwner.get(ownerKeyString(entry.ownerKey));
      if (previousIndex !== undefined && previousRecords[previousIndex]!.resident === entry.resident) {
        survived[previousIndex] = 1;
        const previous = previousRecords[previousIndex]!;
        const kept = Math.min(count, previous.count);
        if (kept > 0) moves.push({ oldStart: previous.start, newStart: start, count: kept });
        if (count > kept) arrivedRuns.push([start + kept, start + count]);
        if (previous.count > kept) departedRuns.push([previous.start + kept, previous.start + previous.count]);
      } else if (count > 0) {
        arrivedRuns.push([start, start + count]);
      }
      nextRecords.push({ ownerKey: entry.ownerKey, resident: entry.resident, start, count });
      start += count;
    }
    previousRecords.forEach((record, index) => {
      if (survived[index] === 0 && record.count > 0) departedRuns.push([record.start, record.start + record.count]);
    });
    const previousKeys = this.keys;
    this.records = nextRecords;
    this.resize(start);
    this.rewriteLabelColumns();
    this.mergeRankOrder();
    this.markCopies();
    this.drawBatches = nextRecords.filter((r) => r.count > 0).map((r) => ({ gpu: r.resident.gpu, runs: labelHeadRuns(r.resident.gpu.labels, r.count), globalLabelStart: r.start, labelCount: r.count }));
    return new LabelWorkingSetChange(start, moves, departedRuns, arrivedRuns, previousKeys, this.keys);
  }

  /** Each label's shrink for its distance into the frame records, for the labels of `spans` (start and end pairs). */
  updatePerspectiveScales(scales: Float32Array, spans: ArrayLike<number>): void {
    const L = LabelFrameRecordLayout;
    const records = this.frameRecords;
    const count = this.labelCount;
    for (let s = 0; s + 1 < spans.length; s += 2) {
      const end = Math.min(spans[s + 1]!, count);
      for (let index = spans[s]!; index < end; index++) records[index * L.floats + L.perspectiveScale] = index < scales.length ? scales[index]! : 1;
    }
  }

  /**
   * Each label's fade alpha times `multiplier` into the frame records, for
   * the labels of `spans`. The rest are dark and keep the 0 they left with.
   */
  updateFadeAlphas(alphas: Float32Array, multiplier: number, spans: ArrayLike<number>): void {
    const L = LabelFrameRecordLayout;
    const records = this.frameRecords;
    const count = this.labelCount;
    for (let s = 0; s + 1 < spans.length; s += 2) {
      const end = Math.min(spans[s + 1]!, count);
      for (let index = spans[s]!; index < end; index++) records[index * L.floats + L.fadeAlpha] = index < alphas.length ? alphas[index]! * multiplier : 0;
    }
  }

  private resize(count: number): void {
    this.labelCount = count;
    this.tiles = new Int32Array(count * 3);
    this.tileSlots = new Int32Array(count);
    this.uv = new Float32Array(count * 2);
    this.roofMetres = new Float32Array(count);
    this.halfSizes = new Float32Array(count * 2);
    this.ranks = makeBaseLabelRanks(count);
    this.rankOrder = new Int32Array(count);
    this.keys = new BigUint64Array(count);
    this.presentation = emptyPresentation(count);
    this.labelCopyOf = new Int32Array(count).fill(-1);
    this.frameRecords = new Float32Array(count * LabelFrameRecordLayout.floats);
  }

  private rewriteLabelColumns(): void {
    const L = LabelFrameRecordLayout;
    this.records.forEach((record, slot) => {
      if (record.count === 0) return;
      const labels = record.resident.textLabels;
      const count = Math.min(record.count, labels.count);
      const s = record.start;
      const tile = record.ownerKey.tile;
      this.uv.set(labels.uv.subarray(0, count * 2), s * 2);
      this.roofMetres.set(labels.roofMetres.subarray(0, count), s);
      this.ranks.priority.set(labels.ranks.priority.subarray(0, count), s);
      this.ranks.sortPriority.set(labels.ranks.sortPriority.subarray(0, count), s);
      this.ranks.keyHi.set(labels.ranks.keyHi.subarray(0, count), s);
      this.ranks.keyLo.set(labels.ranks.keyLo.subarray(0, count), s);
      this.keys.set(labels.keys.subarray(0, count), s);
      this.presentation.minCameraZoom.set(labels.minCameraZoom.subarray(0, count), s);
      this.presentation.maxCameraZoom.set(labels.maxCameraZoom.subarray(0, count), s);
      this.presentation.isLocal.set(labels.isLocal.subarray(0, count), s);
      for (let offset = 0; offset < count; offset++) {
        const index = s + offset;
        this.tiles[index * 3] = tile.z;
        this.tiles[index * 3 + 1] = tile.x;
        this.tiles[index * 3 + 2] = tile.y;
        this.tileSlots[index] = slot;
        const sx = labels.sizePoints[offset * 2]!;
        const sy = labels.sizePoints[offset * 2 + 1]!;
        this.halfSizes[index * 2] = sx * 0.5;
        this.halfSizes[index * 2 + 1] = sy * 0.5;
        const r = index * L.floats;
        this.frameRecords[r + L.perspectiveScale] = 1;
        this.frameRecords[r + L.sizeX] = sx;
        this.frameRecords[r + L.sizeY] = sy;
      }
    });
  }

  /** The tiles' rank orders laid end to end in the set's indices, the labels the set does not take left out, then merged into one. */
  private mergeRankOrder(): void {
    for (const record of this.records) {
      if (record.count === 0) continue;
      const tileOrder = record.resident.textLabels.rankOrder;
      let next = record.start;
      for (const label of tileOrder) if (label < record.count) this.rankOrder[next++] = record.start + label;
    }
    mergeRankRuns(this.rankOrder, this.tileRuns, this.ranks);
  }

  /**
   * Keeps the first copy of each feature in the set's order, the tiles being
   * in winner order, per world wrap, and points the later copies at it. A
   * label without a key is nobody's copy.
   *
   * The kept labels are found in a flat table probed by key, each slot the
   * kept label's index plus one: the keys are hashes already, and a map of
   * 64-bit keys costs an object per lookup.
   */
  private markCopies(): void {
    this.copyIndices = [];
    if (this.labelCount === 0) return;
    // At least twice the labels, so a probe always meets an empty slot.
    const mask = 2 ** Math.ceil(Math.log2(this.labelCount * 2)) - 1;
    const slots = new Int32Array(mask + 1);
    const { keyHi, keyLo } = this.ranks;
    for (const record of this.records) {
      for (let index = record.start; index < record.start + record.count; index++) {
        const hi = keyHi[index]!;
        const lo = keyLo[index]!;
        if (hi === 0 && lo === 0) continue;
        const hash = Math.imul(lo ^ Math.imul(hi, 0x85ebca6b), 0x9e3779b1);
        let slot = (hash ^ (hash >>> 16)) & mask;
        for (; slots[slot] !== 0; slot = (slot + 1) & mask) {
          const kept = slots[slot]! - 1;
          if (keyHi[kept] !== hi || keyLo[kept] !== lo || this.records[this.tileSlots[kept]!]!.ownerKey.worldWrap !== record.ownerKey.worldWrap) continue;
          this.labelCopyOf[index] = kept;
          this.presentation.isCopy[index] = 1;
          this.copyIndices.push(index);
          break;
        }
        if (slots[slot] === 0) slots[slot] = index + 1;
      }
    }
  }
}

function emptyPresentation(count: number): BaseLabelPresentation {
  return { minCameraZoom: new Float32Array(count), maxCameraZoom: new Float32Array(count), isLocal: new Uint8Array(count), isCopy: new Uint8Array(count) };
}
