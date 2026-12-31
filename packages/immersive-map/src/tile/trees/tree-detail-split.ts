// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * Which of a tile's trees a frame draws as their models and which as
 * sprites, a port of the Swift `TreeDetailSplit` on the core's
 * `map_frame::tree_detail`: a tree is its model while it stands high enough
 * on the screen, which is its height over its distance from the eye.
 *
 * A tile whose trees all fall on one side draws from its own instances. Any
 * other gets a copy of the trees it draws, the near ones first and the far
 * ones after, made again only when the eye has moved a step or the trees it
 * draws have changed: the test runs on the CPU, a tree at a time, and no
 * vertex of a far tree's model is processed.
 */

import { treeHeights, treeSide, TreeSplit, treeSteppedEye } from "../../wasm/frame_wasm/frame_wasm.js";
import { TREE_INSTANCE_STRIDE } from "../pipelines/standing-pipelines.ts";
import type { GpuTile } from "../store/tile-gpu.ts";
import type { TreeInstances } from "../store/tree-instances.ts";

/** A tile's trees as a frame draws them: the buffer its instances are read from, and the half-open runs drawn as models and as sprites. */
export interface TreeRuns {
  readonly buffer: GPUBuffer;
  readonly byteOffset: number;
  readonly count: number;
  readonly models: readonly [number, number][];
  readonly sprites: readonly [number, number][];
}

/** What the split reads of a map tile: the arena the trees draw from and their bytes. */
export type TreeTile = Pick<GpuTile, "buffer" | "treeBytes">;

interface Entry {
  /** The tile the heights and the split were read from. */
  source: TreeTile;
  heights: Float32Array;
  key: string;
  buffer: GPUBuffer | undefined;
  runs: TreeRuns | undefined;
}

export class TreeDetailSplit {
  private entries = new Map<string, Entry>();
  /** The entries of the frame being prepared: the tiles it leaves out let go of their copies. */
  private kept = new Map<string, Entry>();

  constructor(private readonly device: GPUDevice) {}

  beginFrame(): void {
    this.kept = new Map();
  }

  /**
   * The runs of `ranges` of `tile`'s trees by their detail. `key` names the
   * tile's place in the frame, `eye` is in the tile's own units, and `ratio`
   * is how many times its distance a tree's height must be (`treeDetailRatio`).
   */
  runs(key: string, tile: TreeTile, trees: TreeInstances, ranges: readonly [number, number][], eye: readonly [number, number, number], ratio: number): TreeRuns {
    const { buffer, treeBytes: bytes } = tile;
    const whole = (models: boolean): TreeRuns => ({ buffer, byteOffset: trees.byteOffset, count: trees.count, models: models ? [...ranges] : [], sprites: models ? [] : [...ranges] });
    if (!(ratio > 0) || !Number.isFinite(ratio)) return whole(true);
    let entry = this.kept.get(key) ?? this.entries.get(key);
    if (entry === undefined || entry.source !== tile) {
      entry?.buffer?.destroy();
      entry = { source: tile, heights: treeHeights(bytes), key: "", buffer: undefined, runs: undefined };
    }
    this.entries.delete(key);
    this.kept.set(key, entry);
    const [ex, ey, ez] = treeSteppedEye(eye[0], eye[1], eye[2]) as unknown as [number, number, number];
    const side = treeSide(entry.heights[0]!, entry.heights[1]!, ex, ey, ez, ratio);
    if (side === 0) return whole(true);
    if (side === 1) return whole(false);
    const splitKey = `${ranges.join(";")}|${ex},${ey},${ez}|${ratio}`;
    if (entry.key === splitKey && entry.runs !== undefined) return entry.runs;
    const split = TreeSplit.of(bytes, Uint32Array.from(ranges.flat()), ex, ey, ez, ratio);
    const instances = split.instances();
    const near = split.near;
    split.free();
    const total = instances.byteLength / TREE_INSTANCE_STRIDE;
    if (entry.buffer === undefined || entry.buffer.size < instances.byteLength) {
      entry.buffer?.destroy();
      entry.buffer = this.device.createBuffer({ label: "trees by detail", size: Math.max(16, 2 ** Math.ceil(Math.log2(instances.byteLength))), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    }
    this.device.queue.writeBuffer(entry.buffer, 0, instances);
    entry.key = splitKey;
    entry.runs = { buffer: entry.buffer, byteOffset: 0, count: total, models: near > 0 ? [[0, near]] : [], sprites: near < total ? [[near, total]] : [] };
    return entry.runs;
  }

  endFrame(): void {
    for (const entry of this.entries.values()) entry.buffer?.destroy();
    this.entries = this.kept;
  }

  destroy(): void {
    this.beginFrame();
    this.endFrame();
  }
}
