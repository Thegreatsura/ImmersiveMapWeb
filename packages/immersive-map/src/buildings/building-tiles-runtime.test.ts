// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { describe, expect, test, vi } from "vitest";
import { buildingTileWorkerSource, BuildingTilesRuntime, type BuildingTileWorkers } from "./building-tiles-runtime.ts";
import { LocalTiles } from "../tile/loading/local-tiles.ts";
import { testModelTileMeta } from "../testing/building-tiles.ts";
import type { BuildingTileAnswer } from "./building-tile-loader.ts";
import { daySettings } from "../testing/day-settings.ts";
import { makeFakeDevice } from "../testing/fake-gpu.ts";

const page = "https://example.com/app/";
const template = "https://tiles.example.com/buildings/{z}/{x}/{y}.mvt";
const settings = daySettings.buildingTiles({ tileURLTemplate: template });

describe("buildingTileWorkerSource", () => {
  test("names the source and the headers, never a header's value", () => {
    const identity = (token: string, field = "Authorization") => buildingTileWorkerSource(daySettings.buildingTiles({ tileURLTemplate: template }, { [field]: token }), page)!.identity;
    expect(identity("one")).toBe(identity("two"));
    expect(identity("one")).not.toBe(identity("one", "X-Key"));
    const keyed = buildingTileWorkerSource(daySettings.buildingTiles({ archiveURL: "data/b.pmtiles?key=secret" }), page)!;
    expect(keyed.source).toEqual({ archiveURL: "https://example.com/app/data/b.pmtiles?key=secret" });
    expect(keyed.identity).not.toContain("secret");
  });

  test("without a source, or with the disk off, says so", () => {
    expect(buildingTileWorkerSource(daySettings.buildingTiles(null), page)).toBeUndefined();
    expect(buildingTileWorkerSource(settings.tileSettings({ preparedTileCacheEnabled: false }), page)!.diskCacheSizeInBytes).toBe(0);
    expect(buildingTileWorkerSource(settings, page)!.diskCacheSizeInBytes).toBe(daySettings.data.buildingTiles.diskCacheSizeInBytes);
  });
});

describe("BuildingTilesRuntime", () => {
  const make = () => {
    const workers = { setBuildingSource: vi.fn(), loadBuilding: vi.fn((): Promise<BuildingTileAnswer> => Promise.resolve({ kind: "missing" })) } satisfies BuildingTileWorkers;
    const requestFrame = vi.fn();
    return { workers, requestFrame, runtime: new BuildingTilesRuntime(makeFakeDevice().device, requestFrame, page) };
  };

  test("has a store for a source, and none without one", () => {
    const { runtime, workers, requestFrame } = make();
    runtime.connect(workers, settings);
    const { store } = runtime;
    expect(store).toBeDefined();
    runtime.applySettings(settings.buildingTilesSettings({ memoryBudgetInBytes: 1000 }));
    expect(runtime.store, "a budget trims the store").toBe(store);
    runtime.applySettings(settings.buildingTiles(null));
    expect(runtime.store).toBeUndefined();
    expect(workers.setBuildingSource).toHaveBeenLastCalledWith(undefined);
    expect(requestFrame).toHaveBeenCalledTimes(1);
  });

  test("other workers are told the source, and a tile is asked of them", async () => {
    const { runtime, workers, requestFrame } = make();
    runtime.connect(workers, settings);
    const other = { setBuildingSource: vi.fn(), loadBuilding: vi.fn(() => Promise.resolve({ kind: "missing" as const })) };
    runtime.connect(other, settings);
    const tile = { z: 14, x: 10707, y: 7005 };
    runtime.store!.contents([tile]);
    await vi.waitFor(() => expect(requestFrame).toHaveBeenCalled());
    expect(other.setBuildingSource).toHaveBeenCalledTimes(1);
    expect(other.loadBuilding).toHaveBeenCalledWith(tile, undefined, undefined);
    expect(workers.loadBuilding).not.toHaveBeenCalled();
    expect(runtime.store!.isKnownEmpty(tile)).toBe(true);
  });

  test("a tile the app gave goes to the workers with its bytes, and is the source's again once it is not given", async () => {
    const { workers, requestFrame } = make();
    const local = new LocalTiles();
    const runtime = new BuildingTilesRuntime(makeFakeDevice().device, requestFrame, page, local);
    const tile = { z: 14, x: 10707, y: 7005 };
    const bytes = Uint8Array.of(1);
    local.set([{ ...tile, bytes }]);
    runtime.connect(workers, settings);
    runtime.store!.contents([tile]);
    await vi.waitFor(() => expect(runtime.store!.isKnownEmpty(tile)).toBe(true));
    expect(workers.loadBuilding).toHaveBeenLastCalledWith(tile, undefined, expect.objectContaining({ bytes }));
    const changed = runtime.localTilesDidChange(local.set([]));
    runtime.store!.contents([tile]);
    await vi.waitFor(() => expect(workers.loadBuilding).toHaveBeenCalledTimes(2));
    expect(workers.loadBuilding).toHaveBeenLastCalledWith(tile, undefined, undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
    runtime.store!.contents([tile]);
    expect(await changed).toBe("current");
  });

  /** A tile of models alone, as a worker hands it over. */
  const models = (tile: { z: number; x: number; y: number }, sourceETag: string): BuildingTileAnswer => ({
    kind: "tile",
    isConfirmed: true,
    tile: { buildings: undefined, sourceETag, models: { meta: testModelTileMeta(tile), vertices: new Uint8Array(96), indices: new Uint8Array(24) } },
  });

  test("a tile lands with the models it carries, once they are written to the GPU", async () => {
    const { runtime, workers } = make();
    const tile = { z: 14, x: 10707, y: 7005 };
    workers.loadBuilding.mockImplementation(() => Promise.resolve(models(tile, '"t1"')));
    runtime.connect(workers, settings);
    runtime.store!.contents([tile]);
    await vi.waitFor(() => expect(runtime.uploads.isUploading).toBe(true));
    expect(runtime.store!.contents([tile]).ready, "not before its models are whole").toEqual([]);
    runtime.uploads.pump();
    await vi.waitFor(() => expect(runtime.store!.contents([tile]).ready).toHaveLength(1));
    const [landed] = runtime.store!.contents([tile]).ready;
    expect(landed!.hasBuildings, "a tile with models alone is a tile").toBe(false);
    expect(landed!.models!.indexCount).toBe(6);
    expect(runtime.store!.isKnownEmpty(tile)).toBe(false);
  });

  /** The same tile with a part of two triangles placed three times on its model. */
  const houses = (tile: { z: number; x: number; y: number }): BuildingTileAnswer => {
    const instances = { vertexBytes: 24 * 4, indexBytes: 4 * 6, runs: [[0, 6, 0, 6, 0, 3]], shadowRuns: [] } as const;
    const meta = { ...testModelTileMeta(tile), instances };
    return { kind: "tile", isConfirmed: true, tile: { buildings: undefined, sourceETag: '"t1"', models: { meta, vertices: new Uint8Array(96), indices: new Uint8Array(24), instances: new Uint8Array(24 * 4 + 4 * 6 + 32 + 64 * 3) } } };
  };
  /** The tile's models once they are in, other than `held`: the ones a store took over stand until its own arrive. */
  const landedModels = async (runtime: BuildingTilesRuntime, tile: { z: number; x: number; y: number }, held?: object) => {
    runtime.store!.contents([tile]);
    await vi.waitFor(() => {
      runtime.uploads.pump();
      const { ready } = runtime.store!.contents([tile]);
      expect(ready).toHaveLength(1);
      expect(ready[0]!.models).not.toBe(held);
    });
    return runtime.store!.contents([tile]).ready[0]!.models!;
  };

  test("the parts of a tile's houses go to the GPU within the limits of a tile, and other limits load the tiles again", async () => {
    const { runtime, workers } = make();
    const tile = { z: 14, x: 10707, y: 7005 };
    workers.loadBuilding.mockImplementation(() => Promise.resolve(houses(tile)));
    runtime.connect(workers, settings);
    const whole = await landedModels(runtime, tile);
    expect(whole.instances?.placementCount).toBe(3);
    expect(whole.vertexBuffer, "a tile of houses with parts alone keeps no painted pieces").toBeUndefined();
    expect([whole.partLoad?.triangles, whole.partLoad?.placements, whole.partLoad?.shapes]).toEqual([6, 3, 1]);
    const { store } = runtime;

    runtime.applySettings(settings.modelPartLimits({ frameTriangles: 5, framePlacements: 1, frameDrawCalls: 0 }));
    expect(runtime.store, "the limits of a frame are the frame's").toBe(store);

    runtime.applySettings(settings.modelPartLimits({ tilePlacements: 2 }));
    expect(runtime.store, "another limit of a tile is another store").not.toBe(store);
    const painted = await landedModels(runtime, tile, whole);
    expect(workers.loadBuilding).toHaveBeenCalledTimes(2);
    expect(painted.instances).toBeUndefined();
    expect(painted.vertexBuffer).toBeDefined();
    expect([painted.partLoad?.triangles, painted.partLoad?.placements], "the painted houses still count in a frame").toEqual([2, 0]);
  });

  test("a tile of a layered zoom keeps its houses painted", async () => {
    const { runtime, workers } = make();
    const tile = { z: 12, x: 2676, y: 1751 };
    workers.loadBuilding.mockImplementation(() => Promise.resolve(houses(tile)));
    runtime.connect(workers, settings);
    const models = await landedModels(runtime, tile);
    expect(models.instances).toBeUndefined();
    expect(models.partLoad?.owners.has("way/1")).toBe(true);
  });

  test("a refresh asks the source past what it answered before, by the ETag of each tile held", async () => {
    const { runtime, workers } = make();
    const tile = { z: 14, x: 10707, y: 7005 };
    workers.loadBuilding.mockImplementation(() => Promise.resolve(models(tile, '"t1"')));
    runtime.connect(workers, settings);
    runtime.store!.contents([tile]);
    await vi.waitFor(() => expect(runtime.uploads.isUploading).toBe(true));
    runtime.uploads.pump();
    await vi.waitFor(() => expect(runtime.store!.contents([tile]).ready).toHaveLength(1));
    const [held] = runtime.store!.contents([tile]).ready;

    workers.loadBuilding.mockImplementation(() => Promise.resolve({ kind: "unchanged" }));
    const refreshed = runtime.refresh();
    expect(workers.setBuildingSource).toHaveBeenLastCalledWith(expect.anything(), true);
    runtime.store!.contents([tile]);
    await vi.waitFor(() => expect(workers.loadBuilding).toHaveBeenLastCalledWith(tile, { sourceETag: '"t1"' }, undefined));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runtime.store!.contents([tile]).ready, "the tile held stays").toEqual([held]);
    expect(await refreshed).toBe("current");
  });

  test("other headers alone ask the same source again, and keep the store", () => {
    const { runtime, workers } = make();
    runtime.connect(workers, settings);
    const { store } = runtime;
    runtime.applySettings(settings.buildingTilesSettings({ requestHeaders: { Authorization: "two" } }));
    expect(runtime.store).toBe(store);
    expect(workers.setBuildingSource).toHaveBeenLastCalledWith(expect.objectContaining({ requestHeaders: { Authorization: "two" } }), true);
  });

  test("a map tile is put together again for other limits of a tile and for a tile the app gave", async () => {
    const { workers, requestFrame } = make();
    const local = new LocalTiles();
    const runtime = new BuildingTilesRuntime(makeFakeDevice().device, requestFrame, page, local);
    runtime.connect(workers, settings);
    const tile = { z: 15, x: 21415, y: 14010 };
    const { signal } = new AbortController();
    const tags = [runtime.contentsTag(tile)];
    expect((await runtime.upload(tile, undefined, undefined, signal)).tag).toBe(tags[0]);
    expect(runtime.applySettings(settings.modelPartLimits({ frameTriangles: 5 })), "a frame's limits are the frame's").toBe(false);
    expect(runtime.contentsTag(tile)).toBe(tags[0]);
    expect(runtime.applySettings(settings.modelPartLimits({ tilePlacements: 2 }))).toBe(true);
    tags.push(runtime.contentsTag(tile));
    local.set([{ ...tile, bytes: Uint8Array.of(1) }]);
    tags.push(runtime.contentsTag(tile));
    expect(new Set(tags).size).toBe(3);
    expect(runtime.hasLocalContents(tile, tags[1])).toBe(true);
    local.set([]);
    expect(runtime.contentsTag(tile)).toBe(tags[1]);
    expect(runtime.hasLocalContents(tile, tags[2]), "drawn until the tile's own is back").toBe(true);
    expect(runtime.hasLocalContents(tile, tags[1])).toBe(false);
    expect(runtime.contentsTag({ z: 10, x: 1, y: 1 }), "no buildings there").toBe("");
  });

  test("a map without a source of buildings has nothing to refresh", async () => {
    const { runtime, workers } = make();
    runtime.connect(workers, settings.buildingTiles(null));
    expect(await runtime.refresh()).toBe("current");
    expect(workers.setBuildingSource).toHaveBeenCalledTimes(1);
  });
});
