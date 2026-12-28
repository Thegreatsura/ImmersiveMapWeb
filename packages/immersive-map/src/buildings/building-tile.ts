// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * A building tile on the GPU (the Swift class of the name). One buffer holds
 * its vertices, its indices and its styles, as the core wrote them. The roofs
 * and the models' ranges stay on the CPU in the frame's Wasm
 * (`BuildingTileContents`), where the labels, the trees and the hidden
 * buildings are worked out.
 *
 * The models of the place come in the same tile and are its `models`, one
 * mesh beside the buildings', so the two are asked for, kept, placed and let
 * go of as one. A tile with models and no building is a tile like any other,
 * with nothing of the buildings' to draw (`hasBuildings`).
 */

import { BuildingTileContents } from "../wasm/frame_wasm/frame_wasm.js";
import type { ModelTileMesh } from "../scene-models/model-tiles/model-tile-mesh.ts";
import type { VersionedTileContents } from "../tile/loading/versioned/versioned-tile-store.ts";
import type { Tile } from "../tile/tile.ts";
import type { BuildingAnchorTile } from "./building-relief-lifts.ts";
import { type ExtrudedGeometry, type PreparedBuildings, readExtrudedGeometry } from "./building-tile-format.ts";

let nextId = 1;

/** The geometry of a tile with no building: the views are of nothing, and nothing draws by them. */
const noGeometry: ExtrudedGeometry = { vertexOffset: 0, vertexByteCount: 0, firstIndex: 0, indexCount: 0, indexFormat: "uint16", stylesOffset: 0, stylesByteCount: 0, quarterIndexStarts: [] };

export class BuildingTile implements VersionedTileContents, BuildingAnchorTile {
  /** Another one for each tile that landed: what tells it from a later tile of the same ground. */
  readonly id = nextId++;
  readonly buildingAnchors: Float32Array;
  readonly isFlat: boolean;
  /** What the tile holds on the GPU, its models with it: the cost the store budgets by. */
  readonly costInBytes: number;
  private destroyed = false;

  private constructor(
    readonly tile: Tile,
    readonly buffer: GPUBuffer,
    readonly geometry: ExtrudedGeometry,
    readonly contents: BuildingTileContents,
    buildings: PreparedBuildings | undefined,
    /** The models the tile carries, `undefined` for a tile with none. */
    readonly models: ModelTileMesh | undefined,
    /** The ETag the tile came with, `undefined` when its source gave none: what a refresh asks the source by. */
    readonly sourceETag: string | undefined,
  ) {
    this.buildingAnchors = Float32Array.from(buildings?.meta.buildingAnchors.flat() ?? []);
    this.isFlat = buildings?.meta.isFlat ?? false;
    this.costInBytes = buffer.size + (models?.costInBytes ?? 0);
  }

  /**
   * The tile on the GPU: its buildings as a worker prepared them,
   * `undefined` for a tile with none, and its models, already there.
   * `undefined` when what the worker handed over cannot be read, or is
   * nothing at all.
   */
  static make(device: GPUDevice, tile: Tile, buildings: PreparedBuildings | undefined, models?: ModelTileMesh, sourceETag?: string): BuildingTile | undefined {
    const label = `buildings ${tile.z}/${tile.x}/${tile.y}`;
    if (buildings === undefined) {
      if (models === undefined) return undefined;
      const nothing = device.createBuffer({ label, size: 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX | GPUBufferUsage.STORAGE });
      return new BuildingTile(tile, nothing, noGeometry, BuildingTileContents.empty(), undefined, models, sourceETag);
    }
    const { arena, meta, roofs } = buildings;
    const geometry = readExtrudedGeometry(meta, arena.byteLength);
    if (geometry === undefined) return undefined;
    const contents = BuildingTileContents.read(roofs, JSON.stringify(meta.modelRanges), Uint32Array.from(meta.quarterIndexStarts), geometry.indexCount);
    if (contents === undefined) return undefined;
    const buffer = device.createBuffer({
      label,
      size: Math.ceil(arena.byteLength / 4) * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX | GPUBufferUsage.STORAGE,
      mappedAtCreation: true,
    });
    new Uint8Array(buffer.getMappedRange(), 0, arena.byteLength).set(new Uint8Array(arena));
    buffer.unmap();
    return new BuildingTile(tile, buffer, geometry, contents, buildings, models, sourceETag);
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
    this.contents.free();
    this.models?.destroy();
  }
}
