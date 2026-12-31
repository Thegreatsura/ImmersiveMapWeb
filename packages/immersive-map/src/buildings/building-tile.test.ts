// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The building tile from its bytes to what a frame draws and reads of it:
// the worker's parse, the disk's copy, the models' buildings left out, and
// the models the tile carries.

import { beforeAll, describe, expect, test } from "vitest";
import type { HeldVersionedTileOutcome } from "../tile/loading/versioned/versioned-tile-source.ts";
import { ArchiveFailure } from "../tile/loading/archive-client.ts";
import type { PreparedTileEntry } from "../tile/loading/prepared-tile-cache.ts";
import type { Tile } from "../tile/tile.ts";
import type { HeldVersionedTile } from "../tile/loading/versioned/versioned-tile-source.ts";
import { buildingMvt, makeBuildingTile, makeTestParser, prepareBuildings, type TestBuilding, testDecodedModels, testModelBytes, testModelsReader, testModelTileMeta } from "../testing/building-tiles.ts";
import { makeFakeDevice } from "../testing/fake-gpu.ts";
import type { TileParser } from "../wasm/worker_wasm/worker_wasm.js";
import { BuildingTileLoader, buildingTileNamespace, type KeptBuildingTileMeta } from "./building-tile-loader.ts";

let parser: TileParser;
beforeAll(async () => {
  parser = await makeTestParser();
});

const tower: TestBuilding = { id: 41, at: [600, 600], side: 400, height: 90, model: "tower" };
const house: TestBuilding = { id: 42, at: [2600, 2600], side: 300, height: 12 };
const tiles: Tile[] = [
  { z: 13, x: 5353, y: 3502 },
  { z: 14, x: 10707, y: 7005 },
  { z: 15, x: 21415, y: 14010 },
];

describe("BuildingTile", () => {
  test.each(tiles)("of zoom $z leaves out the building its model stands in for, and nothing else", (tile) => {
    const made = makeBuildingTile(makeFakeDevice().device, tile, { buildings: prepareBuildings(parser, tile, [tower, house]), models: undefined })!;
    const whole = made.geometry.indexCount;
    expect(made.namedModels).toEqual(["tower"]);
    expect(made.isFlat).toBe(false);
    expect(made.contents!.withoutModels(["another", "Tower"]), "an id is taken letter for letter").toBeUndefined();
    const layout = made.contents!.withoutModels(["tower"])!;
    expect(layout.indexCount).toBeGreaterThan(0);
    expect(layout.indexCount).toBeLessThan(whole);
    made.destroy();
    const alone = makeBuildingTile(makeFakeDevice().device, tile, { buildings: prepareBuildings(parser, tile, [tower]), models: undefined })!;
    expect(layout.indexCount + alone.geometry.indexCount, "the house is whole").toBe(whole);
    expect(alone.contents!.withoutModels(["tower"])!.indexCount).toBe(0);
    alone.destroy();
  });

  test("whose spans do not fit its arena is none", () => {
    const tile = tiles[2]!;
    const prepared = prepareBuildings(parser, tile, [house]);
    expect(makeBuildingTile(makeFakeDevice().device, tile, { buildings: { ...prepared, arena: prepared.arena.slice(0, 64) }, models: undefined })).toBeUndefined();
  });

  test("carries the models of its place, and goes with them", () => {
    const tile = tiles[2]!;
    const { device } = makeFakeDevice();
    const alone = makeBuildingTile(device, tile, { buildings: prepareBuildings(parser, tile, [house]), models: undefined })!;
    const made = makeBuildingTile(device, tile, { buildings: prepareBuildings(parser, tile, [house]), models: testDecodedModels(tile, 1000), sourceETag: '"t1"' })!;
    const models = made.models!;
    expect(models.indexCount).toBe(6);
    expect(made.hasBuildings).toBe(true);
    expect(made.sourceETag).toBe('"t1"');
    expect(made.costInBytes, "the budget counts the models too").toBe(alone.costInBytes + 1000 + 24);
    made.destroy();
    expect(models.isDestroyed).toBe(true);
    alone.destroy();
  });

  test("with models and no building is a tile with nothing of the buildings' to draw", () => {
    const tile = tiles[2]!;
    const { device } = makeFakeDevice();
    const made = makeBuildingTile(device, tile, { buildings: undefined, models: testDecodedModels(tile) })!;
    expect(made.models).toBeDefined();
    expect(made.hasBuildings).toBe(false);
    expect(made.geometry.indexCount).toBe(0);
    expect(made.contents, "no building names a model").toBeUndefined();
    expect(made.namedModels).toEqual([]);
    made.destroy();
    expect(makeBuildingTile(device, tile, { buildings: undefined, models: undefined }), "neither is no tile").toBeUndefined();
  });
});

/** A versioned source that answers `answers` in turn. */
function makeOrigin(...answers: (HeldVersionedTileOutcome<KeptBuildingTileMeta> | Error)[]) {
  const origin = {
    kept: [] as PreparedTileEntry<KeptBuildingTileMeta>[],
    discarded: 0,
    asked: [] as (HeldVersionedTile | undefined)[],
    tile: async (_tile: Tile, held: HeldVersionedTile | undefined) => {
      origin.asked.push(held);
      const answer = answers.shift()!;
      if (answer instanceof Error) throw answer;
      return answer;
    },
    keep: async (_tile: Tile, entry: PreparedTileEntry<KeptBuildingTileMeta>) => void origin.kept.push(entry),
    discard: async () => void origin.discarded++,
  };
  return origin;
}

describe("BuildingTileLoader", () => {
  const tile = tiles[1]!;
  const fresh = (buildings: TestBuilding[], models?: Uint8Array): HeldVersionedTileOutcome<KeptBuildingTileMeta> => ({ kind: "fresh", bytes: buildingMvt(buildings, models), sourceETag: '"t1"' });
  const loader = (origin: ReturnType<typeof makeOrigin>) => new BuildingTileLoader(origin, parser, testModelsReader, parser.buildingFormatVersion);

  test("keeps a tile prepared, and reads it back as it was", async () => {
    const origin = makeOrigin(fresh([tower, house]));
    const loaded = await loader(origin).load(tile);
    expect(loaded.kind).toBe("tile");
    expect(origin.kept[0]!.sourceETag).toBe('"t1"');
    const later = makeOrigin({ kind: "kept", entry: origin.kept[0]! });
    expect(await loader(later).load(tile)).toEqual(loaded);
    expect([later.kept.length, later.discarded]).toEqual([0, 0]);
  });

  test("asks the source again for a copy it cannot read", async () => {
    const whole = makeOrigin(fresh([house]));
    await loader(whole).load(tile);
    const entry = whole.kept[0]!;
    for (const bad of [{ ...entry, arena: entry.arena.slice(0, 100) }, { ...entry, meta: { ...entry.meta, meta: { ...entry.meta.meta!, formatVersion: -1 } } }]) {
      const origin = makeOrigin({ kind: "kept", entry: bad }, fresh([house]));
      expect((await loader(origin).load(tile)).kind).toBe("tile");
      expect([origin.discarded, origin.kept.length]).toEqual([1, 1]);
    }
  });

  test("tells an empty tile, one that cannot be read and one that did not come apart", async () => {
    expect(await loader(makeOrigin({ kind: "missing" })).load(tile)).toEqual({ kind: "missing" });
    expect(await loader(makeOrigin(fresh([]))).load(tile)).toEqual({ kind: "missing" });
    expect(await loader(makeOrigin({ kind: "fresh", bytes: new Uint8Array([0x1a, 0xff, 1]), sourceETag: undefined })).load(tile)).toMatchObject({ kind: "failed", failure: "unreadable" });
    const busy = new ArchiveFailure({ kind: "http", statusCode: 429, body: "", retryAfter: 30 });
    expect(await loader(makeOrigin(busy)).load(tile)).toEqual({ kind: "failed", failure: "unavailable", reason: "HTTP 429", retryAfter: 30 });
  });

  test("reads the models a tile carries in the tile's own load, and keeps them as they came", async () => {
    const origin = makeOrigin(fresh([tower, house], testModelBytes(tile)));
    const loaded = await loader(origin).load(tile);
    expect(loaded).toMatchObject({ kind: "tile", isConfirmed: true, tile: { sourceETag: '"t1"', models: { meta: testModelTileMeta(tile) } } });
    const alone = makeOrigin(fresh([tower, house]));
    await loader(alone).load(tile);
    const [entry] = origin.kept;
    const buildingsByteCount = alone.kept[0]!.arena.byteLength;
    expect(entry!.meta.arenaByteCount).toBe(buildingsByteCount);
    expect([...new Uint8Array(entry!.arena, buildingsByteCount)], "after the buildings").toEqual([...testModelBytes(tile)]);
    expect(await loader(makeOrigin({ kind: "kept", entry: entry! })).load(tile)).toEqual(loaded);
  });

  test("a tile with models and no building is a tile, on its way and on disk", async () => {
    const origin = makeOrigin(fresh([], testModelBytes(tile)));
    const loaded = await loader(origin).load(tile);
    expect(loaded).toMatchObject({ kind: "tile", tile: { buildings: undefined, models: { meta: testModelTileMeta(tile) } } });
    expect(origin.kept[0]!.meta).toEqual({ meta: null, arenaByteCount: 0 });
    expect(await loader(makeOrigin({ kind: "kept", entry: origin.kept[0]! })).load(tile)).toEqual(loaded);
  });

  test("a tile whose models are of another tile cannot be read, and a copy of one is asked for again", async () => {
    const other = testModelBytes(tiles[0]!);
    const origin = makeOrigin(fresh([house], other));
    expect(await loader(origin).load(tile)).toMatchObject({ kind: "failed", failure: "unreadable", reason: "the models are of another tile" });
    expect(origin.kept, "nothing of it is kept").toEqual([]);
    const whole = makeOrigin(fresh([], testModelBytes(tile)));
    await loader(whole).load(tile);
    const bad = { ...whole.kept[0]!, arena: other.buffer };
    const again = makeOrigin({ kind: "kept", entry: bad }, fresh([house]));
    expect((await loader(again).load(tile)).kind).toBe("tile");
    expect([again.discarded, again.kept.length]).toEqual([1, 1]);
  });

  test("asks the source by the tile held, and says when it has not changed", async () => {
    const origin = makeOrigin({ kind: "unchanged" }, { kind: "kept", entry: { arena: testModelBytes(tile).buffer, meta: { meta: null, arenaByteCount: 0 }, sourceETag: '"t1"' }, isConfirmed: false });
    const held = { sourceETag: '"t1"' };
    expect(await loader(origin).load(tile, held)).toEqual({ kind: "unchanged" });
    expect(await loader(origin).load(tile), "a copy the source could not be asked about").toMatchObject({ kind: "tile", isConfirmed: false });
    expect(origin.asked).toEqual([held, undefined]);
  });

  test("a tile the app gave carries the app's tag, and may carry models", () => {
    const given = loader(makeOrigin()).loadLocal(tile, buildingMvt([house], testModelBytes(tile)), "local:7");
    expect(given).toMatchObject({ kind: "tile", isConfirmed: true, tile: { sourceETag: "local:7", models: { meta: testModelTileMeta(tile) } } });
    expect(loader(makeOrigin()).loadLocal(tile, buildingMvt([]), "local:8")).toEqual({ kind: "missing" });
    expect(loader(makeOrigin()).loadLocal(tile, buildingMvt([house], testModelBytes(tiles[0]!)), "local:9")).toMatchObject({ kind: "failed", failure: "unreadable" });
  });

  test("another format or another style is another place on disk", () => {
    const places = [buildingTileNamespace("a", 1, 1), buildingTileNamespace("a", 2, 1), buildingTileNamespace("a", 1, 2), buildingTileNamespace("b", 1, 1)];
    expect(new Set(places).size).toBe(4);
  });
});
