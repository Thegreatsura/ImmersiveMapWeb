// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The parts of a tile's generated houses as the frame counts and chooses
// them: what a tile's parts cost, which of them a frame's runs draw, and
// which tiles a frame's limits leave to the buildings' boxes.

import { describe, expect, test } from "vitest";
import type { DecodedModelTile, ModelTileCell, ModelTileInstanceRun, ModelTileMeta } from "./model-tile-format.ts";
import { deferredParts, type ModelPartCandidate, ModelTilePartLoad, ownerComplement, partBatches, readModelTileParts } from "./model-tile-parts.ts";

const bounds = { boundsMinimum: [0, 0, 0] as const, boundsMaximum: [4096, 4096, 100] as const };
const place = { latitude: 0, longitude: 0, altitudeMeters: 0, buildingCell: 0 };

/** Two houses with parts around a landmark without any, each in a cell of its own. The second house casts by a part. */
const models: ModelTileMeta["models"] = [
  { id: "house/a", firstIndex: 0, indexCount: 6, ...bounds, ...place },
  { id: "landmark", firstIndex: 6, indexCount: 9, ...bounds, ...place },
  { id: "house/b", firstIndex: 15, indexCount: 12, firstShadowIndex: 0, shadowIndexCount: 6, ...bounds, ...place },
];
const cells: ModelTileCell[] = [
  { firstIndex: 0, indexCount: 6, ...bounds },
  { firstIndex: 6, indexCount: 9, ...bounds },
  { firstIndex: 15, indexCount: 12, ...bounds },
  { firstIndex: 27, indexCount: 0, ...bounds },
];

/** A shape of four triangles on both houses, one of two on the second, and a caster of two triangles twice under the second. */
const runs: ModelTileInstanceRun[] = [
  [0, 6, 0, 12, 0, 3],
  [15, 27, 0, 12, 3, 5],
  [15, 27, 12, 18, 5, 6],
];
const shadowRuns: ModelTileInstanceRun[] = [[0, 6, 18, 24, 6, 8]];

function decoded(instances: Partial<NonNullable<ModelTileMeta["instances"]>> = {}, placements = 8): DecodedModelTile {
  const described = { vertexBytes: 24 * 10, indexBytes: 4 * 24, runs, shadowRuns, ...instances };
  const meta: ModelTileMeta = { zoom: 15, x: 1, y: 2, vertexCount: 9, indexCount: 27, shadowVertexCount: 4, shadowIndexCount: 6, ...bounds, positionMatrix: [], cellsPerSide: 2, cells, models, instances: described };
  return { meta, vertices: new Uint8Array(0), indices: new Uint8Array(0), instances: new Uint8Array(24 * 10 + 4 * 24 + 32 + 64 * placements) };
}

const parts = () => readModelTileParts(decoded())!;

describe("readModelTileParts", () => {
  test("cuts the block into the shapes and the placements", () => {
    const read = parts();
    expect([read.vertices.byteLength, read.indices.byteLength, read.storage.byteLength, read.placementCount]).toEqual([240, 96, 32 + 64 * 8, 8]);
    expect(read.runs[1]).toEqual({ ownerFirst: 15, ownerEnd: 27, firstIndex: 0, indexCount: 12, firstInstance: 3, instanceEnd: 5 });
    expect(read.shadowRuns).toEqual([{ ownerFirst: 0, ownerEnd: 6, firstIndex: 18, indexCount: 6, firstInstance: 6, instanceEnd: 8 }]);
  });

  test("a tile without parts has none", () => {
    const { meta, vertices, indices } = decoded();
    expect(readModelTileParts({ meta, vertices, indices })).toBeUndefined();
    const { instances: _, ...plain } = meta;
    expect(readModelTileParts({ ...decoded(), meta: plain })).toBeUndefined();
  });

  test("a block that is not what its metadata says is left out", () => {
    expect(readModelTileParts(decoded({ vertexBytes: 25 * 10 })), "no whole vertices").toBeUndefined();
    expect(readModelTileParts(decoded({ indexBytes: 4 * 25 })), "no whole triangles").toBeUndefined();
    expect(readModelTileParts(decoded({}, 5)), "a run past the placements").toBeUndefined();
    expect(readModelTileParts(decoded({ runs: [[0, 6, 0, 30, 0, 3]] })), "a shape past the indices").toBeUndefined();
    expect(readModelTileParts(decoded({ runs: [[21, 30, 0, 12, 0, 3]] })), "an owner past the tile's indices").toBeUndefined();
    expect(readModelTileParts(decoded({ shadowRuns: [[0, 9, 18, 24, 6, 8]] })), "an owner past the shadow indices").toBeUndefined();
    expect(readModelTileParts(decoded({ runs: [], shadowRuns: [] })), "no run").toBeUndefined();
  });
});

describe("ModelTilePartLoad", () => {
  const load = () => ModelTilePartLoad.of(parts(), { models, cells });

  test("counts every placement of every shape, the casters twice", () => {
    const cost = load();
    expect([...cost.owners]).toEqual(["house/a", "house/b"]);
    // 3 and 2 placements of four triangles, 1 of two, and 2 casters of two triangles in two windows.
    expect(cost.triangles).toBe(5 * 4 + 1 * 2 + 2 * 2 * 2);
    expect(cost.placements).toBe(6 + 2 * 2);
    expect(cost.shapes).toBe(3);
    expect(cost.bytes).toBe(240 + 96 + 64 * 8);
  });

  test("is within a tile's limits or over one of them", () => {
    const cost = load();
    const limits = { tileTriangles: cost.triangles, tilePlacements: cost.placements, tileShapes: cost.shapes, tileBytes: cost.bytes };
    expect(cost.canUpload(limits)).toBe(true);
    for (const name of ["tileTriangles", "tilePlacements", "tileShapes", "tileBytes"] as const) {
      expect(cost.canUpload({ ...limits, [name]: limits[name] - 1 }), name).toBe(false);
    }
  });

  test("a shape over cells one after another is one draw until a house between them is hidden", () => {
    const cost = load();
    // The first shape on both houses and the second on one, then the caster in two windows.
    expect(cost.drawCalls(new Set())).toBe(2 + 2);
    expect(cost.drawCalls(new Set(["landmark"])), "a model without parts changes nothing").toBe(2 + 2);
    expect(cost.drawCalls(new Set(["house/a"])), "no more than a draw a run left").toBe(2 + 2);
    expect(cost.drawCalls(new Set(["house/a", "house/b"]))).toBe(0 + 2);
  });

  test("a run of the shadow pass between two runs of a shape parts their draws", () => {
    const apart = readModelTileParts(decoded({ runs: [[0, 6, 0, 12, 0, 3], [15, 27, 0, 12, 5, 8]], shadowRuns: [[0, 6, 18, 24, 3, 5]] }))!;
    expect(ModelTilePartLoad.of(apart, { models, cells }).drawCalls(new Set())).toBe(2 + 2);
    expect(partBatches(apart.runs, undefined)).toHaveLength(2);
  });

  test("painted, the owners cost their own triangles and their shadows' twice", () => {
    const painted = load().painted({ models });
    expect([...painted.owners]).toEqual(["house/a", "house/b"]);
    expect(painted.triangles).toBe((6 + 12 + 2 * 6) / 3);
    expect([painted.placements, painted.shapes, painted.bytes, painted.drawCalls(new Set())]).toEqual([0, 0, 0, 0]);
  });
});

describe("the runs a frame draws", () => {
  test("the models without parts are what the owners leave", () => {
    expect(ownerComplement(parts().runs, 27)).toEqual([[6, 15]]);
    expect(ownerComplement(parts().shadowRuns, 6)).toEqual([]);
    expect(ownerComplement([], 27)).toEqual([[0, 27]]);
  });

  test("the runs of a shape one after another are one draw", () => {
    expect(partBatches(parts().runs, undefined)).toEqual([
      { firstIndex: 0, indexCount: 12, firstInstance: 0, instanceCount: 5 },
      { firstIndex: 12, indexCount: 6, firstInstance: 5, instanceCount: 1 },
    ]);
  });

  test("a house draws its parts when the frame draws its first index", () => {
    const second = [
      { firstIndex: 0, indexCount: 12, firstInstance: 3, instanceCount: 2 },
      { firstIndex: 12, indexCount: 6, firstInstance: 5, instanceCount: 1 },
    ];
    expect(partBatches(parts().runs, [[6, 27]])).toEqual(second);
    expect(partBatches(parts().runs, [[6, 15], [15, 27]])).toEqual(second);
    expect(partBatches(parts().runs, [[0, 15]])).toEqual([{ firstIndex: 0, indexCount: 12, firstInstance: 0, instanceCount: 3 }]);
    expect(partBatches(parts().runs, [[6, 15]])).toEqual([]);
    expect(partBatches(parts().runs, [])).toEqual([]);
  });
});

describe("deferredParts", () => {
  const cost = ModelTilePartLoad.of(parts(), { models, cells });
  const candidate = (key: string, options: Partial<ModelPartCandidate<string>> = {}): ModelPartCandidate<string> => ({ key, load: cost, isEligible: true, isVisible: true, rangeSquared: 1, square: [15, 0, 0, 0], ...options });
  const limits = (tiles: number) => ({ frameTriangles: cost.triangles * tiles, framePlacements: cost.placements * tiles, frameDrawCalls: cost.drawCalls(new Set()) * tiles });

  test("takes every tile within the frame's limits", () => {
    expect(deferredParts([candidate("a"), candidate("b")], limits(2), new Set())).toEqual(new Set());
  });

  test("past a limit the tiles in view go first, the nearest first", () => {
    const far = candidate("far", { rangeSquared: 9 });
    const near = candidate("near", { rangeSquared: 4 });
    const beside = candidate("beside", { isVisible: false, rangeSquared: 1 });
    expect(deferredParts([far, beside, near], limits(1), new Set())).toEqual(new Set(["far", "beside"]));
    expect(deferredParts([far, beside, near], limits(2), new Set())).toEqual(new Set(["beside"]));
    expect(deferredParts([far, beside, near], limits(0), new Set())).toEqual(new Set(["far", "beside", "near"]));
  });

  test("each limit defers by itself, and a lighter tile behind a heavy one is still taken", () => {
    const whole = limits(1);
    for (const name of ["frameTriangles", "framePlacements", "frameDrawCalls"] as const) {
      expect(deferredParts([candidate("a")], { ...whole, [name]: whole[name] - 1 }, new Set()), name).toEqual(new Set(["a"]));
    }
    const painted = candidate("painted", { load: cost.painted({ models }), rangeSquared: 9 });
    const short = { ...whole, frameTriangles: cost.triangles - 1 };
    expect(deferredParts([candidate("heavy"), painted], short, new Set())).toEqual(new Set(["heavy"]));
  });

  test("two tiles at one distance are told apart by their squares", () => {
    const tiles = [candidate("b", { square: [15, 1, 0, 0] }), candidate("a", { square: [15, 0, 5, 0] })];
    expect(deferredParts(tiles, limits(1), new Set())).toEqual(new Set(["b"]));
  });

  test("a tile that may not draw its parts is deferred, and takes nothing of the limits", () => {
    const coarse = candidate("coarse", { isEligible: false, rangeSquared: 0 });
    expect(deferredParts([coarse, candidate("a")], limits(1), new Set())).toEqual(new Set(["coarse"]));
  });

  test("the hidden models lower the draw calls a tile needs", () => {
    const calls = { ...limits(1), frameDrawCalls: 2 };
    expect(deferredParts([candidate("a")], calls, new Set())).toEqual(new Set(["a"]));
    expect(deferredParts([candidate("a")], calls, new Set(["house/a", "house/b"]))).toEqual(new Set());
  });
});
