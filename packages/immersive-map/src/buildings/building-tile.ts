// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The buildings of a tile on the GPU (the Swift class of the name): the ones
 * a map tile carries (`MapTile.buildings`), or a tile of the closer ones. One
 * buffer holds the vertices, the indices and the styles, as the core wrote
 * them. The models' ranges stay on the CPU in the frame's Wasm
 * (`BuildingTileContents`), where the hidden buildings are worked out.
 *
 * The models of the place come in the same tile and are its `models`, one
 * mesh beside the buildings', so the two are kept, placed and let go of as
 * one. A tile with models and no building is a tile like any other, with
 * nothing of the buildings' to draw (`hasBuildings`).
 */

import { BuildingTileContents } from "../wasm/frame_wasm/frame_wasm.js";
import type { GpuUploadJob, GpuWrite } from "../render/core/gpu-upload-queue.ts";
import { type ModelPartTileLimits, type ModelTileMesh, modelTileUpload } from "../scene-models/model-tiles/model-tile-mesh.ts";
import type { VersionedTileContents } from "../tile/loading/versioned/versioned-tile-store.ts";
import type { Tile } from "../tile/tile.ts";
import type { BuildingAnchorTile } from "./building-relief-lifts.ts";
import { type ExtrudedGeometry, type PreparedBuildings, type PreparedBuildingTile, readExtrudedGeometry } from "./building-tile-format.ts";

let nextId = 1;

/** The geometry of a tile with no building: the views are of nothing, and nothing draws by them. */
const noGeometry: ExtrudedGeometry = { vertexOffset: 0, vertexByteCount: 0, firstIndex: 0, indexCount: 0, indexFormat: "uint16", stylesOffset: 0, stylesByteCount: 0, cellIndexStarts: [] };

export class BuildingTile implements VersionedTileContents, BuildingAnchorTile {
  /** Another one for each tile that landed: what tells it from a later tile of the same ground. */
  readonly id = nextId++;
  readonly buildingAnchors: Float32Array;
  readonly isFlat: boolean;
  /** The ids of the models the tile has a building for: what can hide something of it. */
  readonly namedModels: readonly string[];
  /** What the tile holds on the GPU, its models with it: the cost the store budgets by. */
  readonly costInBytes: number;
  private destroyed = false;

  private constructor(
    readonly tile: Tile,
    readonly buffer: GPUBuffer,
    readonly geometry: ExtrudedGeometry,
    /** `undefined` for a tile with no building. */
    readonly contents: BuildingTileContents | undefined,
    buildings: PreparedBuildings | undefined,
    /** The models the tile carries, `undefined` for a tile with none. */
    readonly models: ModelTileMesh | undefined,
    /** The ETag the tile came with, `undefined` when its source gave none: what a refresh asks the source by. */
    readonly sourceETag: string | undefined,
  ) {
    this.buildingAnchors = Float32Array.from(buildings?.meta.buildingAnchors.flat() ?? []);
    this.isFlat = buildings?.meta.isFlat ?? false;
    this.namedModels = Object.keys(buildings?.meta.modelRanges ?? {});
    this.costInBytes = buffer.size + (models?.costInBytes ?? 0);
  }

  /**
   * The tile's GPU objects, made now and written by the coming frames, its
   * buildings and its models together. `undefined` when what the worker
   * handed over cannot be read, or is nothing at all. The parts of its houses
   * are taken within `limits` (`modelTileUpload`).
   */
  static upload(device: GPUDevice, tile: Tile, { buildings, models: decoded, sourceETag }: PreparedBuildingTile, limits?: ModelPartTileLimits): GpuUploadJob<BuildingTile> | undefined {
    if (buildings === undefined && decoded === undefined) return undefined;
    let geometry = noGeometry;
    let contents: BuildingTileContents | undefined;
    if (buildings !== undefined) {
      const { arena, meta } = buildings;
      const read = readExtrudedGeometry(meta, arena.byteLength);
      if (read === undefined) return undefined;
      geometry = read;
      contents = BuildingTileContents.read(JSON.stringify(meta.modelRanges), Uint32Array.from(meta.cellIndexStarts), geometry.indexCount);
      if (contents === undefined) return undefined;
    }
    const buffer = device.createBuffer({
      label: `buildings ${tile.z}/${tile.x}/${tile.y}`,
      size: Math.max(4, Math.ceil((buildings?.arena.byteLength ?? 0) / 4) * 4),
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const models = decoded === undefined ? undefined : modelTileUpload(device, decoded, limits);
    const own: GpuWrite[] = buildings === undefined ? [] : [{ buffer, bytes: new Uint8Array(buildings.arena) }];
    return {
      writes: [...own, ...(models?.writes ?? [])],
      finish: () => new BuildingTile(tile, buffer, geometry, contents, buildings, models?.finish(), sourceETag),
      discard: () => {
        buffer.destroy();
        contents?.free();
        models?.discard();
      },
    };
  }

  /** Whether the tile has a building to draw. One with models alone has none, and no draw of the buildings is made for it. */
  get hasBuildings(): boolean {
    return this.geometry.indexCount > 0;
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.buffer.destroy();
    this.contents?.free();
    this.models?.destroy();
  }
}
