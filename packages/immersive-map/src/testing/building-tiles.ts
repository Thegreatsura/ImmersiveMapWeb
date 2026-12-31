// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// For the tests: building tiles of their own, written as MVT and parsed by
// the workers' Wasm, which a test runs in its own thread, and the models
// such a tile carries, which no test decodes: they stand for themselves.

import { readFile } from "node:fs/promises";
import { BuildingTile } from "../buildings/building-tile.ts";
import type { PreparedBuildings, PreparedBuildingTile } from "../buildings/building-tile-format.ts";
import { tileParserConfig } from "../tile/loading/tile-parser-config.ts";
import type { BuildingTileModelsReader } from "../buildings/building-tile-loader.ts";
import type { DecodedModelTile, ModelTileMeta } from "../scene-models/model-tiles/model-tile-format.ts";
import type { Tile } from "../tile/tile.ts";
import { buildingTileModels, initSync, TileParser } from "../wasm/worker_wasm/worker_wasm.js";
import { daySettings } from "./day-settings.ts";

/** A square building of a tile, its corner and side in the tile's 4096 units, y down. */
export interface TestBuilding {
  readonly id: number;
  readonly at: readonly [number, number];
  readonly side: number;
  readonly height: number;
  readonly model?: string;
}

function varint(value: number): number[] {
  const bytes: number[] = [];
  for (let rest = value; ; rest = Math.floor(rest / 128)) {
    if (rest < 128) return [...bytes, rest];
    bytes.push((rest % 128) | 128);
  }
}
const zigzag = (value: number): number => (value < 0 ? -value * 2 - 1 : value * 2);
const field = (number: number, bytes: readonly number[]): number[] => [...varint(number * 8 + 2), ...varint(bytes.length), ...bytes];
const text = (value: string): number[] => [...new TextEncoder().encode(value)];
const integer = (number: number, value: number): number[] => [...varint(number * 8), ...varint(value)];

/**
 * A tile of one layer, `buildings`, of these buildings, and with `models`
 * the model tile it carries, in the field the core keeps for it
 * (`model_tile::building_tile::MODELS_FIELD`). No building is a tile of
 * models alone.
 */
export function buildingMvt(buildings: readonly TestBuilding[], models?: Uint8Array): Uint8Array<ArrayBuffer> {
  const keys = ["kind", "height", "model"];
  const values: number[][] = [];
  const value = (bytes: number[]): number => values.push(bytes) - 1;
  const features = buildings.map(({ id, at: [x, y], side, height, model }) => {
    const tags = [0, value(field(1, text("building"))), 1, value(integer(4, height))];
    if (model !== undefined) tags.push(2, value(field(1, text(model))));
    // Clockwise with y down: an exterior ring.
    const geometry = [9, zigzag(x), zigzag(y), 26, zigzag(side), 0, 0, zigzag(side), zigzag(-side), 0, 15];
    return [...integer(1, id), ...field(2, tags.flatMap(varint)), ...integer(3, 3), ...field(4, geometry.flatMap(varint))];
  });
  const layer = [...integer(15, 2), ...field(1, text("buildings")), ...features.flatMap((f) => field(2, f)), ...keys.flatMap((k) => field(3, text(k))), ...values.flatMap((v) => field(4, v)), ...integer(5, 4096)];
  return Uint8Array.from([...field(3, layer), ...(models === undefined ? [] : field(16, [...models]))]);
}

/** The metadata of a tile's models: one model, `way/1`, of two triangles. */
export function testModelTileMeta(tile: Tile): ModelTileMeta {
  const bounds = { boundsMinimum: [0, 0, 0], boundsMaximum: [4096, 4096, 100] } as const;
  return {
    zoom: tile.z,
    x: tile.x,
    y: tile.y,
    vertexCount: 4,
    indexCount: 6,
    ...bounds,
    positionMatrix: [4096, 0, 0, 0, 0, 4096, 0, 0, 0, 0, 100, 0, 0, 0, 0, 1],
    cellsPerSide: 2,
    cells: [],
    models: [{ id: "way/1", firstIndex: 0, indexCount: 6, ...bounds, latitude: 0, longitude: 0, altitudeMeters: 0, buildingCell: 0 }],
  };
}

/**
 * Stands in for the Wasm's decoder of the models a building tile carries:
 * the tests' model bytes are the address of their tile, three bytes, and
 * decode into blocks that hold those bytes. The field is found by the Wasm.
 */
export const testModelsReader: BuildingTileModelsReader = {
  modelsOf: (tile) => buildingTileModels(tile) as Uint8Array<ArrayBuffer> | undefined,
  decode: (models, tile): DecodedModelTile => {
    if (models.length !== 3 || models[0] !== tile.z || models[1] !== tile.x % 256 || models[2] !== tile.y % 256) throw new Error("the models are of another tile");
    return { meta: testModelTileMeta(tile), vertices: Uint8Array.from(models), indices: new Uint8Array(24), shadowVertices: undefined, shadowIndices: undefined };
  },
};

/** The bytes `testModelsReader` reads as the models of `tile`. */
export const testModelBytes = (tile: Tile): Uint8Array<ArrayBuffer> => Uint8Array.of(tile.z, tile.x % 256, tile.y % 256);

/** The models of `tile` as a worker hands them over, their vertices of `bytes`. */
export function testDecodedModels(tile: Tile, bytes = 16): DecodedModelTile {
  return { meta: testModelTileMeta(tile), vertices: new Uint8Array(bytes), indices: new Uint8Array(24), shadowVertices: undefined, shadowIndices: undefined };
}

/** What stands in `tile` on a device, written at once. */
export function makeBuildingTile(device: GPUDevice, tile: Tile, prepared: Omit<PreparedBuildingTile, "sourceETag"> & Partial<PreparedBuildingTile>): BuildingTile | undefined {
  const job = BuildingTile.upload(device, tile, { sourceETag: undefined, ...prepared });
  if (job === undefined) return undefined;
  for (const { buffer, bytes } of job.writes) device.queue.writeBuffer(buffer, 0, bytes);
  return job.finish();
}

/** The workers' parser on the day's style. `npm run build:wasm` writes the module. */
export async function makeTestParser(): Promise<TileParser> {
  initSync({ module: await readFile(new URL("../wasm/worker_wasm/worker_wasm_bg.wasm", import.meta.url)) });
  return new TileParser(JSON.stringify(tileParserConfig(daySettings, [])));
}

export function prepareBuildings(parser: TileParser, tile: Tile, buildings: readonly TestBuilding[]): PreparedBuildings {
  const parsed = parser.parseBuildings(buildingMvt(buildings), tile.z, tile.x, tile.y)!;
  const prepared = { arena: parsed.takeArena().slice().buffer as ArrayBuffer, meta: JSON.parse(parsed.meta) };
  parsed.free();
  return prepared;
}
