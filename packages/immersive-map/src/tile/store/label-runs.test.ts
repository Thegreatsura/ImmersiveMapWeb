// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { describe, expect, test } from "vitest";
import { labelHeadRuns, readLabelRuns } from "./label-runs.ts";
import { labelVertexLayout } from "./prepared-labels.ts";

describe("the label runs cut to a head", () => {
  /** A run at byte 256 whose labels 0 to 3 have 6, 3, 0 and 6 vertices. */
  const vertexLabels = [6, 3, 0, 6].flatMap((count, label) => new Array<number>(count).fill(label));
  const arena = new ArrayBuffer(256 + vertexLabels.length * labelVertexLayout.stride);
  const view = new DataView(arena);
  vertexLabels.forEach((label, vertex) => view.setInt32(256 + vertex * labelVertexLayout.stride + labelVertexLayout.labelIndex, label, true));
  const empty = { vertexOffset: 0, vertexCount: 0 };
  const run = { vertexOffset: 256, vertexCount: vertexLabels.length };
  const labels = readLabelRuns(arena, { glyphRuns: [run], poiIconRuns: [empty], routeShieldRuns: [], roadGlyphs: empty, surfaceGlyphs: empty });

  test("no vertex of a label left out is drawn", () => {
    const counts = [0, 1, 2, 3, 4].map((labelCount) => labelHeadRuns(labels, labelCount).glyphRuns[0]!.vertexCount);
    expect(counts).toEqual([0, 6, 9, 9, 15]);
  });

  test("a cut run starts where the run does, and an empty one stays empty", () => {
    const head = labelHeadRuns(labels, 2);
    expect(head.glyphRuns).toEqual([{ vertexOffset: 256, vertexCount: 9 }]);
    expect(head.poiIconRuns).toEqual([empty]);
  });
});
