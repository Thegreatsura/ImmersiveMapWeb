// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import type { ShadowCasterBounds, ShadowCasterBox } from "../shadows/shadow-caster-region.ts";
import type { Frustum } from "../camera/frustum.ts";
import { EXTRUDED_VERTEX_STRIDE, readExtrudedGeometry, type PreparedBuildingTile } from "./building-tile-format.ts";

/** One consecutive run of indices. The positions, like the vertices, are in quarter tile units. */
export interface BuildingBlock {
  readonly end: number;
  readonly min: readonly number[];
  readonly max: readonly number[];
}

const blockIndices = 512 * 3;
const side = 128;

function spread(x: number): number {
  let bits = (x | (x << 4)) & 0x0f0f;
  bits = (bits | (bits << 2)) & 0x3333;
  return (bits | (bits << 1)) & 0x5555;
}

function cell(x: number): number {
  return Math.min(side - 1, Math.max(0, Math.floor((x * side) / (4096 * 4))));
}

/**
 * Neighbours leave the view together. Put them in Morton order within
 * each quarter. Volumes with a common roof or wall must retain their
 * order at equal depth. The last key in every cell under the volume is
 * a lower bound on its own key; the sort keeps ties in their input order.
 */
function order(bounds: Int16Array, at: number, last: Uint16Array): number {
  const x0 = cell(bounds[at]! - 2);
  const y0 = cell(bounds[at + 1]! - 2);
  const x1 = cell(bounds[at + 3]! + 2);
  const y1 = cell(bounds[at + 4]! + 2);
  let key = spread((x0 + x1) >> 1) | (spread((y0 + y1) >> 1) << 1);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) key = Math.max(key, last[y * side + x]!);
  }
  for (let y = y0; y <= y1; y++) last.fill(key, y * side + x0, y * side + x1 + 1);
  return key;
}

const stride = EXTRUDED_VERTEX_STRIDE / 2;

/** All possible rise steps, in tile units, with a packed step to spare. */
function casterBounds(vertices: Int16Array, indices: Uint16Array | Uint32Array, ranges: PreparedBuildingTile["meta"]["modelRanges"]): ShadowCasterBounds {
  function measure(parts?: readonly (readonly [number, number])[]): ShadowCasterBox | undefined {
    let x0 = Infinity, y0 = Infinity, z0 = 0;
    let x1 = -Infinity, y1 = -Infinity, z1 = 0;
    const take = (v: number) => {
      x0 = Math.min(x0, vertices[v]!);
      y0 = Math.min(y0, vertices[v + 1]!);
      z0 = Math.min(z0, vertices[v + 2]!);
      x1 = Math.max(x1, vertices[v]!);
      y1 = Math.max(y1, vertices[v + 1]!);
      z1 = Math.max(z1, vertices[v + 2]!);
    };
    if (parts === undefined) {
      for (let v = 0; v < vertices.length; v += stride) take(v);
    } else {
      if (!Array.isArray(parts)) return undefined;
      for (const pair of parts) {
        if (!Array.isArray(pair)) return undefined;
        const [start, end] = pair;
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > indices.length || start >= end) return undefined;
        for (let i = start; i < end; i++) take(indices[i]! * stride);
      }
    }
    if (!(x0 <= x1 && y0 <= y1)) return undefined;
    return { min: [(x0 - 1) / 4, (y0 - 1) / 4, (z0 - 1) / 4], max: [(x1 + 1) / 4, (y1 + 1) / 4, (z1 + 1) / 4] };
  }
  const whole = measure()!;
  const replacements = new Map<string, ShadowCasterBox>();
  for (const [id, parts] of Object.entries(ranges)) {
    const box = measure(parts);
    if (box === undefined) return whole;
    replacements.set(id, box);
  }
  return replacements.size === 0 ? whole : { ...whole, replacements };
}

/**
 * Called on the worker after the disk has its own copy. The vertices,
 * anchors and quarter offsets stay put. A model can hide particular
 * buildings by their index ranges: those tiles keep all offsets too.
 * Only commit the new order after validating the entire table.
 */
export function packBuildings(tile: PreparedBuildingTile): PreparedBuildingTile {
  const { arena, meta } = tile;
  const geometry = readExtrudedGeometry(meta, arena.byteLength);
  if (geometry === undefined) return tile;
  const { vertexOffset, vertexByteCount, indexCount, firstIndex, quarterIndexStarts } = geometry;
  const vertices = new Int16Array(arena, vertexOffset, vertexByteCount / 2);
  const Index = geometry.indexFormat === "uint16" ? Uint16Array : Uint32Array;
  const indices = new Index(arena, firstIndex * Index.BYTES_PER_ELEMENT, indexCount);
  tile = { ...tile, bounds: casterBounds(vertices, indices, meta.modelRanges) };
  if (indexCount <= blockIndices || Object.keys(meta.modelRanges).length > 0) return tile;
  const starts = quarterIndexStarts.length === 0 ? [0, indexCount] : quarterIndexStarts;
  if (starts[0] !== 0 || starts.at(-1) !== indexCount || (starts.length !== 2 && starts.length !== 5)) return tile;
  const count = meta.buildingAnchors.length;
  if (count === 0 || count > 65536) return tile;
  const bounds = new Int16Array(count * 6);
  for (let at = 0; at < bounds.length; at += 6) {
    bounds.fill(32767, at, at + 3);
    bounds.fill(-32768, at + 3, at + 6);
  }
  for (let v = 0; v < vertices.length; v += stride) {
    const at = (vertices[v + 5]! & 0xffff) * 6;
    if (at >= bounds.length) return tile;
    for (let d = 0; d < 3; d++) {
      bounds[at + d] = Math.min(bounds[at + d]!, vertices[v + d]!);
      bounds[at + d + 3] = Math.max(bounds[at + d + 3]!, vertices[v + d]!);
    }
  }
  const sorted = new Index(indexCount);
  const blocks: BuildingBlock[] = [];
  const last = new Uint16Array(side * side);
  const ordinal = (i: number) => vertices[indices[i]! * stride + 5];
  let cursor = 0;
  for (let q = 1; q < starts.length; q++) {
    const end = starts[q]!;
    if (end < cursor || end > indexCount || end % 3 !== 0) return tile;
    last.fill(0);
    const runs: { at: number; key: number; from: number; to: number }[] = [];
    for (let i = cursor; i < end; i += 3) {
      const id = ordinal(i);
      if (id === undefined || id !== ordinal(i + 1) || id !== ordinal(i + 2)) return tile;
      const at = (id & 0xffff) * 6;
      const previous = runs.at(-1);
      if (previous?.at === at) previous.to += 3;
      else runs.push({ at, key: order(bounds, at, last), from: i, to: i + 3 });
    }
    runs.sort((a, b) => a.key - b.key);
    let start = cursor;
    let min = [Infinity, Infinity, Infinity];
    let max = [-Infinity, -Infinity, -Infinity];
    for (const { at, from, to } of runs) {
      sorted.set(indices.subarray(from, to), cursor);
      cursor += to - from;
      for (let d = 0; d < 3; d++) {
        min[d] = Math.min(min[d]!, bounds[at + d]!);
        max[d] = Math.max(max[d]!, bounds[at + d + 3]!);
      }
      if (cursor === end || cursor - start >= blockIndices) {
        blocks.push({ end: cursor, min, max });
        min = [Infinity, Infinity, Infinity];
        max = [-Infinity, -Infinity, -Infinity];
        start = cursor;
      }
    }
  }
  indices.set(sorted);
  return { ...tile, blocks };
}

/** Merge neighbouring visible blocks. Leave one packed step for float rounding. */
export function drawBuildingBlocks(
  blocks: readonly BuildingBlock[], clip: Frustum, start: number, end: number,
  ox: number, oy: number, size: number, height: number, draw: (start: number, count: number) => void,
): void {
  const s = size / (4096 * 4);
  const h = s * height;
  let run = start;
  for (const block of blocks) {
    if (block.end <= start) continue;
    const { min, max } = block;
    const next = Math.min(block.end, end);
    if (!clip.isBoxVisibleXYZ(
      ox + (min[0]! - 1) * s, oy + (min[1]! - 1) * s, (min[2]! - 1) * h,
      ox + (max[0]! + 1) * s, oy + (max[1]! + 1) * s, (max[2]! + 1) * h,
    )) {
      if (run < start) draw(run, start - run);
      run = next;
    }
    if (next === end) break;
    start = next;
  }
  if (run < end) draw(run, end - run);
}
