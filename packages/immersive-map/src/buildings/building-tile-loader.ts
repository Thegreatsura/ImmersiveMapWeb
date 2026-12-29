// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * A building tile's load in a tile worker: from the disk, where it is kept
 * prepared, or from the source, parsed by the worker's Wasm and then kept
 * (the Swift `BuildingTileStore`'s load, whose disk keeps the bytes as they
 * came and parses them each time). The kept tile's place names everything it
 * depends on: the core's format, what the style bakes into it, the source
 * and the tile (`buildingTileNamespace`).
 *
 * A tile carries the models of its place, a model tile of version 7 whole in
 * a field of its message, and in another the parts its generated houses
 * repeat. They are decoded in the same load and handed over
 * with the buildings, so the models have no request, no store and no worker
 * of their own. The disk keeps them as they came, beside the prepared
 * buildings, and they are decoded and checked each time the tile loads. A
 * tile whose models say they are of another tile cannot be read, and neither
 * can one that carries a model tile of an older version.
 *
 * A tile the map holds already is asked for by the ETag it came with
 * (`held`), after a refresh: `unchanged` when that is what the source has.
 */

import type { ImmersiveMapBuildingTileSource } from "../configuration/building-tiles-settings.ts";
import type { DecodedModelTile } from "../scene-models/model-tiles/model-tile-format.ts";
import { type HeldVersionedTile, type HeldVersionedTileOutcome, versionedTileFailure } from "../tile/loading/versioned/versioned-tile-source.ts";
import type { PreparedTileEntry } from "../tile/loading/prepared-tile-cache.ts";
import type { Tile } from "../tile/tile.ts";
import { type BuildingTileMeta, type PreparedBuildings, type PreparedBuildingTile, readExtrudedGeometry } from "./building-tile-format.ts";

/** The database the building tiles are kept in, apart from the map's and its quota. */
export const buildingTileDatabaseName = "immersive-map-building-tiles";

/** Where a worker reads the building tiles, as the map tells it. */
export interface BuildingTileWorkerSource {
  /** The addresses or the archive, an archive's URL absolute. */
  readonly source: ImmersiveMapBuildingTileSource;
  /** What a relative template is resolved against: the page's URL. */
  readonly base: string;
  readonly requestHeaders: Readonly<Record<string, string>>;
  /** Names the source on disk (`versionedTileSourceIdentity`). */
  readonly identity: string;
  /** The byte quota of the tiles kept on disk, 0 for none. */
  readonly diskCacheSizeInBytes: number;
}

/** What a worker answers a load with. `isConfirmed` is false for a copy on disk the source could not be asked about. */
export type BuildingTileAnswer =
  | { readonly kind: "tile"; readonly tile: PreparedBuildingTile; readonly isConfirmed: boolean }
  /** The tile held is still the source's. */
  | { readonly kind: "unchanged" }
  | { readonly kind: "missing" }
  | { readonly kind: "zoomMissing" }
  | { readonly kind: "failed"; readonly failure: "unreadable" | "unavailable"; readonly reason: string; readonly retryAfter: number | undefined };

/**
 * What the disk keeps beside a tile's bytes, which are its arena, its roofs
 * and its models as they came, one after another. A tile with no building
 * has no arena, no roofs and no `meta`.
 */
export interface KeptBuildingTileMeta {
  readonly meta: BuildingTileMeta | null;
  readonly arenaByteCount: number;
  readonly roofsByteCount: number;
}

/** The place of a source's tiles on disk: another format of the core's, or a style that bakes other things into a tile, is another place. */
export function buildingTileNamespace(identity: string, formatVersion: number, styleRevision: number): string {
  return `${identity}/format-${formatVersion}/style-${styleRevision}`;
}

/** The worker's Wasm parser, as far as the buildings use it (`TileParser.parseBuildings`). */
export interface BuildingTileParser {
  parseBuildings(mvt: Uint8Array, z: number, x: number, y: number): { takeArena(): Uint8Array; readonly meta: string; takeRoofs(): Uint8Array; free(): void } | undefined;
}

/** The worker's Wasm reader of the models a building tile carries. */
export interface BuildingTileModelsReader {
  /** The models in a building tile's bytes, with the parts of its houses when it has them, `undefined` for a tile with none (`buildingTileModels`). Throws for bytes that are no tile. */
  modelsOf(tile: Uint8Array): Uint8Array<ArrayBuffer> | undefined;
  /** Those bytes decoded and checked to be the models of `tile` (`decodeBuildingTileModels`). Throws for bytes that are not. */
  decode(models: Uint8Array, tile: Tile): DecodedModelTile;
}

/** The versioned source a loader reads (`VersionedTileSource`). */
export interface BuildingTileOrigin {
  tile(tile: Tile, held: HeldVersionedTile | undefined): Promise<HeldVersionedTileOutcome<KeptBuildingTileMeta>>;
  keep(tile: Tile, entry: PreparedTileEntry<KeptBuildingTileMeta>): Promise<void>;
  discard(tile: Tile): Promise<void>;
}

/** A tile parsed, and its models as they came, what the disk keeps of them. */
interface ParsedBuildingTile {
  readonly tile: PreparedBuildingTile;
  readonly modelBytes: Uint8Array<ArrayBuffer> | undefined;
}

export class BuildingTileLoader {
  constructor(
    private readonly origin: BuildingTileOrigin,
    private readonly parser: BuildingTileParser,
    private readonly models: BuildingTileModelsReader,
    private readonly formatVersion: number,
  ) {}

  /** The tile, from the disk or the source, the source alone for a tile `held`. */
  async load(tile: Tile, held?: HeldVersionedTile): Promise<BuildingTileAnswer> {
    let found: HeldVersionedTileOutcome<KeptBuildingTileMeta>;
    try {
      found = await this.origin.tile(tile, held);
      if (found.kind === "kept") {
        const kept = this.unpack(found.entry, tile);
        if (kept !== undefined) return { kind: "tile", tile: kept, isConfirmed: found.isConfirmed !== false };
        // A copy cut short or gone bad: without it the source is asked again.
        await this.origin.discard(tile);
        found = await this.origin.tile(tile, held);
      }
    } catch (error) {
      return { kind: "failed", failure: "unavailable", ...versionedTileFailure(error) };
    }
    if (found.kind === "kept") return { kind: "failed", failure: "unavailable", reason: "the copy on disk cannot be read", retryAfter: undefined };
    if (found.kind !== "fresh") return found;
    let parsed: ParsedBuildingTile | undefined;
    try {
      parsed = this.parse(found.bytes, tile, found.sourceETag);
    } catch (error) {
      return { kind: "failed", failure: "unreadable", reason: error instanceof Error ? error.message : String(error), retryAfter: undefined };
    }
    if (parsed === undefined) return { kind: "missing" };
    // The tile itself goes to the main thread, the disk takes its own copy.
    void this.origin.keep(tile, pack(parsed, found.sourceETag));
    return { kind: "tile", tile: parsed.tile, isConfirmed: true };
  }

  /** A tile the app gave, never kept on disk. `tag` tells it from every other given one (`LocalTile.tag`). */
  loadLocal(tile: Tile, bytes: Uint8Array, tag: string): BuildingTileAnswer {
    try {
      const parsed = this.parse(bytes, tile, tag);
      return parsed === undefined ? { kind: "missing" } : { kind: "tile", tile: parsed.tile, isConfirmed: true };
    } catch (error) {
      return { kind: "failed", failure: "unreadable", reason: error instanceof Error ? error.message : String(error), retryAfter: undefined };
    }
  }

  /** The tile's buildings and the models it carries, `undefined` for a tile with neither. Throws for bytes that are no tile, or whose models are not its own. */
  private parse(bytes: Uint8Array, tile: Tile, sourceETag: string | undefined): ParsedBuildingTile | undefined {
    const buildings = this.parseBuildings(bytes, tile);
    const modelBytes = this.models.modelsOf(bytes);
    const models = modelBytes === undefined ? undefined : this.models.decode(modelBytes, tile);
    if (buildings === undefined && models === undefined) return undefined;
    return { tile: { buildings, models, sourceETag }, modelBytes };
  }

  private parseBuildings(bytes: Uint8Array, { z, x, y }: Tile): PreparedBuildings | undefined {
    const parsed = this.parser.parseBuildings(bytes, z, x, y);
    if (parsed === undefined) return undefined;
    try {
      const arena = parsed.takeArena().slice().buffer;
      return { arena, meta: JSON.parse(parsed.meta) as BuildingTileMeta, roofs: parsed.takeRoofs().slice() };
    } finally {
      parsed.free();
    }
  }

  /** The kept tile, its models decoded anew, `undefined` for a copy that is not whole. */
  private unpack({ arena: bytes, meta: kept, sourceETag }: PreparedTileEntry<KeptBuildingTileMeta>, tile: Tile): PreparedBuildingTile | undefined {
    const arenaByteCount = kept?.arenaByteCount;
    const roofsByteCount = kept?.roofsByteCount;
    const isCount = (count: unknown): count is number => Number.isInteger(count) && (count as number) >= 0;
    if (!isCount(arenaByteCount) || !isCount(roofsByteCount) || arenaByteCount + roofsByteCount > bytes.byteLength) return undefined;
    const modelsOffset = arenaByteCount + roofsByteCount;
    let buildings: PreparedBuildings | undefined;
    if (arenaByteCount > 0) {
      const { meta } = kept;
      if (meta === null || readExtrudedGeometry(meta, arenaByteCount) === undefined || meta.formatVersion !== this.formatVersion) return undefined;
      buildings = { arena: bytes.slice(0, arenaByteCount), meta, roofs: new Uint8Array(bytes.slice(arenaByteCount, modelsOffset)) };
    }
    let models: DecodedModelTile | undefined;
    if (bytes.byteLength > modelsOffset) {
      try {
        models = this.models.decode(new Uint8Array(bytes, modelsOffset), tile);
      } catch {
        return undefined;
      }
    }
    if (buildings === undefined && models === undefined) return undefined;
    return { buildings, models, sourceETag: sourceETag || undefined };
  }
}

function pack({ tile: { buildings }, modelBytes }: ParsedBuildingTile, sourceETag: string | undefined): PreparedTileEntry<KeptBuildingTileMeta> {
  const arena = buildings === undefined ? new Uint8Array() : new Uint8Array(buildings.arena);
  const roofs = buildings?.roofs ?? new Uint8Array();
  const bytes = new Uint8Array(arena.byteLength + roofs.byteLength + (modelBytes?.byteLength ?? 0));
  bytes.set(arena);
  bytes.set(roofs, arena.byteLength);
  if (modelBytes !== undefined) bytes.set(modelBytes, arena.byteLength + roofs.byteLength);
  return { arena: bytes.buffer, meta: { meta: buildings?.meta ?? null, arenaByteCount: arena.byteLength, roofsByteCount: roofs.byteLength }, sourceETag };
}
