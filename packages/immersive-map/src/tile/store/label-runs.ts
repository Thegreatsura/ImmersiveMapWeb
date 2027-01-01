// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The runs of label vertices a tile draws, cut to the labels a frame's
 * working set takes of it (the Swift `TileBufferView.labelHead`). Swift
 * searches the vertices of the tile's buffer. Here the buffer is the GPU's
 * alone, so where each label's vertices start is read out of the arena once,
 * as the tile is uploaded.
 */

import { labelVertexLayout } from "./prepared-labels.ts";
import type { GpuLabelVertexSpan, GpuTileLabels, TileLabelSpans } from "./tile-gpu.ts";

/** A run of label vertices that can be cut after any of its labels. */
export interface GpuLabelRun extends GpuLabelVertexSpan {
  /** The labels that have vertices in the run, ascending: a run holds its labels in the tile's order. */
  readonly labels: Int32Array;
  /** Where the vertices of each of `labels` start in the run. */
  readonly firstVertices: Uint32Array;
}

/** The runs of a frame's head of a tile's labels, each in the order of its style. */
export interface LabelHeadRuns {
  readonly glyphRuns: readonly GpuLabelVertexSpan[];
  readonly poiIconRuns: readonly GpuLabelVertexSpan[];
  readonly routeShieldRuns: readonly GpuLabelVertexSpan[];
}

/** The label slots of a tile with the starts of their labels, read out of its arena. */
export function readLabelRuns(arena: ArrayBuffer, spans: TileLabelSpans): GpuTileLabels {
  const read = (span: GpuLabelVertexSpan): GpuLabelRun => readLabelRun(arena, span);
  return { ...spans, glyphRuns: spans.glyphRuns.map(read), poiIconRuns: spans.poiIconRuns.map(read), routeShieldRuns: spans.routeShieldRuns.map(read) };
}

function readLabelRun(arena: ArrayBuffer, span: GpuLabelVertexSpan): GpuLabelRun {
  const view = new DataView(arena, span.vertexOffset, span.vertexCount * labelVertexLayout.stride);
  const labels: number[] = [];
  const firstVertices: number[] = [];
  for (let vertex = 0; vertex < span.vertexCount; vertex++) {
    const label = view.getInt32(vertex * labelVertexLayout.stride + labelVertexLayout.labelIndex, true);
    if (labels.length > 0 && labels[labels.length - 1] === label) continue;
    labels.push(label);
    firstVertices.push(vertex);
  }
  return { ...span, labels: Int32Array.from(labels), firstVertices: Uint32Array.from(firstVertices) };
}

/** A tile's runs cut after its first `labelCount` labels. */
export function labelHeadRuns(labels: GpuTileLabels, labelCount: number): LabelHeadRuns {
  const cut = (run: GpuLabelRun): GpuLabelVertexSpan => ({ vertexOffset: run.vertexOffset, vertexCount: headVertexCount(run, labelCount) });
  return { glyphRuns: labels.glyphRuns.map(cut), poiIconRuns: labels.poiIconRuns.map(cut), routeShieldRuns: labels.routeShieldRuns.map(cut) };
}

/** How many of a run's vertices are of labels before `labelCount`. */
function headVertexCount(run: GpuLabelRun, labelCount: number): number {
  let low = 0;
  let high = run.labels.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (run.labels[middle]! < labelCount) low = middle + 1;
    else high = middle;
  }
  return low < run.labels.length ? run.firstVertices[low]! : run.vertexCount;
}
