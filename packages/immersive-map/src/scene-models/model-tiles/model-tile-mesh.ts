// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The models of a building tile on the GPU, a port of the Swift
 * `ModelTileMesh`: one vertex buffer and one index buffer for every model of
 * the tile, so a tile is one draw call. The vertices are in the tile's
 * space and carry their colours and the height of their model, the indices
 * are 32 bits wide and count from the tile's first vertex, and the models
 * lie in them in the order of the cells of a grid over the tile (`cells`),
 * by which a tile at the view's edge draws only what the camera may see
 * (model-tile-cells.ts). What a draw would say of its model goes into the
 * vertex: do not bring a draw a model back.
 *
 * A model that stands in for no building casts by the separate shadow mesh
 * the tile carries for it (`ModelTileShadow`), a few triangles, positions
 * alone.
 *
 * A tile may bring the parts its generated houses repeat
 * (`ModelTileInstanceMesh`, a port of the Swift struct of the name): each
 * shape once, a placement for every place it stands at, and the runs that
 * say which model a placement belongs to. Such a model keeps its range of
 * the tile's indices, by which it is culled, hidden and counted, and its
 * parts draw in place of its painted pieces, a draw for every run of
 * placements of one shape. The parts are optional: a tile whose parts are
 * over a limit of a tile (`ModelPartLimits`), or of a layered zoom, draws its
 * painted pieces, and never fails for them. A tile every model of which has
 * parts puts no painted piece on the GPU.
 *
 * The blocks arrive from a tile worker decoded and checked
 * (`DecodedModelTile`), and are written to the GPU a few megabytes a frame
 * (`modelTileUpload`, `GpuUploadQueue`), so a large tile does not pay for its
 * copy in one frame. The mesh is handed to its building tile
 * (`BuildingTile.models`), and drawn, once every block is written.
 */

import { deepestLayeredBuildingZoom } from "../../buildings/building-tile-zooms.ts";
import type { ModelPartLimits } from "../../configuration/building-tiles-settings.ts";
import type { GpuUploadJob, GpuWrite } from "../../render/core/gpu-upload-queue.ts";
import type { Tile } from "../../tile/tile.ts";
import type { ModelTileRun } from "./model-tile-cells.ts";
import type { DecodedModelTile, ModelTileCell, ModelTileMeta } from "./model-tile-format.ts";
import { type ModelPartBatch, type ModelPartRun, ModelTilePartLoad, type ModelTileParts, ownerComplement, partBatches, readModelTileParts } from "./model-tile-parts.ts";
import type { ModelTileCaster } from "./model-tile-shadow-runs.ts";

/** The limits of a tile's parts, checked when the tile loads. */
export type ModelPartTileLimits = Pick<ModelPartLimits, "tileTriangles" | "tilePlacements" | "tileShapes" | "tileBytes">;

/** A model of a tile, under the id the map's buildings name it by: its range of the tile's indices. A tile may hold several of one id. */
export interface ModelTileModel extends ModelTileCaster {
  readonly id: string;
  readonly firstIndex: number;
  readonly indexCount: number;
  /** The cell of the tile its origin is in, by which it draws with the buildings round it (building-tile-cells.ts). */
  readonly buildingCell: number;
}

/** The meshes the models of a tile cast their own shadows by: positions alone, eight bytes a vertex, and 32-bit indices counted from the first. */
export interface ModelTileShadow {
  readonly vertexBuffer: GPUBuffer;
  readonly indexBuffer: GPUBuffer;
  readonly indexCount: number;
}

/** Whether a range is whole triangles inside a buffer of `total` indices. */
function isWholeRange(firstIndex: number, indexCount: number, total: number): boolean {
  return firstIndex >= 0 && indexCount >= 0 && firstIndex % 3 === 0 && indexCount % 3 === 0 && firstIndex + indexCount <= total;
}

/** Match a separate shadow to its piece, even when several pieces share an id. */
function shadowRange(model: ModelTileMeta["models"][number], total: number): ModelTileCaster["shadow"] {
  const firstIndex = model.firstShadowIndex ?? 0;
  const indexCount = model.shadowIndexCount ?? 0;
  return indexCount > 0 && isWholeRange(firstIndex, indexCount, total) ? { firstIndex, indexCount } : undefined;
}

/**
 * The parts of a tile's generated houses on the GPU: the shapes' vertices
 * and indices, and the placements the vertex stage reads. Which placements a
 * frame draws follows the runs of the tile's indices the frame draws: a run
 * of placements draws when its owner's first index is among them.
 */
export class ModelTileInstanceMesh {
  /** The placements the storage holds: what a draw's first instance counts a draw's record in (model-tile.wgsl `instancedModelTileVertex`). */
  readonly placementCount: number;
  /** The tile's indices no part owns, the models that draw by their own pieces. */
  readonly ordinary: readonly ModelTileRun[];
  /** The tile's shadow indices no part of the shadow pass owns. */
  readonly ordinaryShadows: readonly ModelTileRun[];
  readonly costInBytes: number;
  private readonly runs: readonly ModelPartRun[];
  private readonly shadowRuns: readonly ModelPartRun[];
  private readonly whole: readonly ModelPartBatch[];
  private readonly wholeShadows: readonly ModelPartBatch[];
  /** The last partial choice of the world pass: a pan keeps the cells in view for many frames. */
  private selection: { readonly visible: readonly ModelTileRun[]; readonly batches: readonly ModelPartBatch[] } | undefined;

  constructor(
    parts: Pick<ModelTileParts, "runs" | "shadowRuns" | "placementCount">,
    indexCount: number,
    shadowIndexCount: number,
    /** The shapes' vertices, 24 bytes each. */
    readonly vertexBuffer: GPUBuffer,
    /** The shapes' 32-bit indices, counted from the first vertex. */
    readonly indexBuffer: GPUBuffer,
    /** The box of the tile's models and the placements (model-tile.wgsl `ModelParts`). */
    readonly placements: GPUBuffer,
  ) {
    this.placementCount = parts.placementCount;
    this.runs = parts.runs;
    this.shadowRuns = parts.shadowRuns;
    this.whole = partBatches(parts.runs, undefined);
    this.wholeShadows = partBatches(parts.shadowRuns, undefined);
    this.ordinary = ownerComplement(parts.runs, indexCount);
    this.ordinaryShadows = ownerComplement(parts.shadowRuns, shadowIndexCount);
    this.costInBytes = vertexBuffer.size + indexBuffer.size + placements.size;
  }

  /** Whether a part casts in the shadow pass. */
  get casts(): boolean {
    return this.shadowRuns.length > 0;
  }

  /**
   * The draws of the parts whose owners begin in `visible`, runs of the
   * tile's indices (of its shadow indices for the shadow pass), every draw
   * for `undefined`.
   */
  batches(visible: readonly ModelTileRun[] | undefined, shadow = false): readonly ModelPartBatch[] {
    if (visible === undefined) return shadow ? this.wholeShadows : this.whole;
    if (shadow) return partBatches(this.shadowRuns, visible);
    const last = this.selection;
    if (last !== undefined && last.visible.length === visible.length && last.visible.every((run, i) => run[0] === visible[i]![0] && run[1] === visible[i]![1])) return last.batches;
    const batches = partBatches(this.runs, visible);
    this.selection = { visible: visible.map(([start, end]): ModelTileRun => [start, end]), batches };
    return batches;
  }

  destroy(): void {
    this.vertexBuffer.destroy();
    this.indexBuffer.destroy();
    this.placements.destroy();
  }
}

export class ModelTileMesh {
  readonly tile: Tile;
  /** Every index of the tile. */
  readonly indexCount: number;
  /** The ids of the tile's models: the buildings that name one are left out while the tile draws. */
  readonly modelIDs: readonly string[];
  /** The bounds of the whole tile, in tile space. */
  readonly boundsMinimum: readonly [number, number, number];
  readonly boundsMaximum: readonly [number, number, number];
  /**
   * The tile's models, each a range of whole triangles of the index buffer
   * (`tileModels`): what the app hides a model by. None when the table does
   * not cut the index buffer into whole triangles: the tile then draws whole.
   */
  readonly models: readonly ModelTileModel[];
  /**
   * The cells of the grid over the tile, along the Z-order curve
   * (`tileCells`). None when they do not cut the index buffer into whole
   * triangles: the tile then draws whole.
   */
  readonly cells: readonly ModelTileCell[];
  /** The vertices' stored positions into tile space: the first matrix a vertex of the tile takes, column-major. */
  readonly positionMatrix: Float64Array;
  /** What the mesh holds on the GPU, a part of its building tile's cost. */
  readonly costInBytes: number;
  /** Whether every model of the tile is a house with parts: deferred, such a tile draws nothing of its own. */
  readonly hasOnlyPartOwners: boolean;
  private destroyed = false;

  constructor(
    meta: ModelTileMeta,
    /** `undefined` for a tile every model of which draws by its parts. */
    readonly vertexBuffer: GPUBuffer | undefined,
    /** 32-bit indices, `undefined` with no vertices. */
    readonly indexBuffer: GPUBuffer | undefined,
    /** Only for tiles that supply separate shadow geometry. */
    readonly shadow: ModelTileShadow | undefined = undefined,
    /** The parts of the tile's generated houses, `undefined` for a tile that draws painted. */
    readonly instances: ModelTileInstanceMesh | undefined = undefined,
    /**
     * What the houses with parts cost a frame, by their parts or, for a tile
     * that draws them painted, by their painted pieces. `undefined` for a
     * tile that brought no parts.
     */
    readonly partLoad: ModelTilePartLoad | undefined = undefined,
  ) {
    this.tile = { x: meta.x, y: meta.y, z: meta.zoom };
    this.indexCount = meta.indexCount;
    this.boundsMinimum = meta.boundsMinimum;
    this.boundsMaximum = meta.boundsMaximum;
    this.positionMatrix = Float64Array.from(meta.positionMatrix);
    this.models = tileModels(meta, shadow?.indexCount);
    this.cells = tileCells(meta);
    this.costInBytes = (vertexBuffer?.size ?? 0) + (indexBuffer?.size ?? 0) + (shadow?.vertexBuffer.size ?? 0) + (shadow?.indexBuffer.size ?? 0) + (instances?.costInBytes ?? 0);
    this.modelIDs = meta.models.map((model) => model.id);
    this.hasOnlyPartOwners = partLoad !== undefined && this.modelIDs.every((id) => partLoad.owners.has(id));
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.vertexBuffer?.destroy();
    this.indexBuffer?.destroy();
    this.shadow?.vertexBuffer.destroy();
    this.shadow?.indexBuffer.destroy();
    this.instances?.destroy();
  }
}

/**
 * The models of a tile as the frame leaves them out by: in the index
 * buffer's order, or none when a model's range is not whole triangles inside
 * the buffer (a range cut mid-triangle would draw other triangles than the
 * tile's).
 */
export function tileModels(meta: Pick<ModelTileMeta, "indexCount" | "models">, shadowIndexCount = 0): ModelTileModel[] {
  const models = meta.models.map((m) => {
    const shadow = shadowRange(m, shadowIndexCount);
    return { id: m.id, firstIndex: m.firstIndex, indexCount: m.indexCount, buildingCell: m.buildingCell, boundsMinimum: m.boundsMinimum, boundsMaximum: m.boundsMaximum, ...(shadow && { shadow }) };
  });
  const isWhole = models.every((m) => isWholeRange(m.firstIndex, m.indexCount, meta.indexCount));
  return isWhole ? models.sort((a, b) => a.firstIndex - b.firstIndex) : [];
}

/**
 * The cells of a tile as the frame draws by them: the metadata's, or none
 * when they are not a grid of `cellsPerSide` a side whose runs follow one
 * another in whole triangles from the first index to the last.
 */
export function tileCells(meta: Pick<ModelTileMeta, "indexCount" | "cellsPerSide" | "cells">): readonly ModelTileCell[] {
  const { cells, cellsPerSide, indexCount } = meta;
  if (!Array.isArray(cells) || !Number.isInteger(cellsPerSide) || cellsPerSide < 2 || cells.length !== cellsPerSide * cellsPerSide) return [];
  let next = 0;
  for (const cell of cells) {
    if (cell.firstIndex !== next || !isWholeRange(cell.firstIndex, cell.indexCount, indexCount)) return [];
    next += cell.indexCount;
  }
  return next === indexCount ? cells : [];
}

/**
 * The tile's GPU objects, made now and written by the coming frames
 * (`GpuUploadQueue`). The parts of its houses are taken within `limits`, and
 * left for the painted pieces past one of them (`ModelPartLimits`) and in a
 * tile of a layered zoom.
 */
export function modelTileUpload(device: GPUDevice, decoded: DecodedModelTile, limits?: ModelPartTileLimits): GpuUploadJob<ModelTileMesh> {
  const { meta } = decoded;
  const name = `model tile ${meta.zoom}/${meta.x}/${meta.y}`;
  const writes: GpuWrite[] = [];
  const make = (label: string, bytes: Uint8Array<ArrayBuffer>, usage: GPUBufferUsageFlags): GPUBuffer => {
    const buffer = device.createBuffer({ label: `${name} ${label}`, size: Math.max(16, align4(bytes.byteLength)), usage: usage | GPUBufferUsage.COPY_DST });
    writes.push({ buffer, bytes });
    return buffer;
  };
  const shadow = shadowOf(decoded, make);
  const { instances, partLoad } = partsOf(device, decoded, make, limits);
  // The ranges of the painted pieces stay for the culling in a tile every
  // model of which has parts, and none of the pieces goes to the GPU.
  const usesCompact = instances === undefined || instances.ordinary.length > 0;
  const vertexBuffer = usesCompact ? make("vertices", decoded.vertices, GPUBufferUsage.VERTEX) : undefined;
  const indexBuffer = usesCompact ? make("indices", decoded.indices, GPUBufferUsage.INDEX) : undefined;
  return {
    writes,
    finish: () => new ModelTileMesh(meta, vertexBuffer, indexBuffer, shadow, instances, partLoad),
    discard: () => {
      for (const { buffer } of writes) buffer.destroy();
    },
  };
}

type MakeBuffer = (label: string, bytes: Uint8Array<ArrayBuffer>, usage: GPUBufferUsageFlags) => GPUBuffer;

/**
 * The parts of the tile's houses on the GPU, and what they cost a frame.
 * The parts are optional: a tile over a limit of a tile, of a layered
 * zoom, or whose placements are more than the device binds draws its
 * painted pieces, and is counted by those. Without `limits` no part is
 * taken.
 */
function partsOf(device: GPUDevice, decoded: DecodedModelTile, make: MakeBuffer, limits: ModelPartTileLimits | undefined): { instances: ModelTileInstanceMesh | undefined; partLoad: ModelTilePartLoad | undefined } {
  const { meta } = decoded;
  const shadowIndexCount = (decoded.shadowIndices?.byteLength ?? 0) / 4;
  const parts = readModelTileParts(decoded, shadowIndexCount);
  if (parts === undefined) return { instances: undefined, partLoad: undefined };
  const partLoad = ModelTilePartLoad.of(parts, meta);
  const fits = limits !== undefined && partLoad.canUpload(limits) && parts.storage.byteLength <= device.limits.maxStorageBufferBindingSize;
  if (!fits || meta.zoom <= deepestLayeredBuildingZoom) return { instances: undefined, partLoad: partLoad.painted(meta) };
  const vertexBuffer = make("part vertices", parts.vertices, GPUBufferUsage.VERTEX);
  const indexBuffer = make("part indices", parts.indices, GPUBufferUsage.INDEX);
  // The storage is bound whole: its length is the placements' count the vertex stage divides an instance by.
  const placements = make("part placements", parts.storage, GPUBufferUsage.STORAGE);
  return { instances: new ModelTileInstanceMesh(parts, meta.indexCount, shadowIndexCount, vertexBuffer, indexBuffer, placements), partLoad };
}

/** Any dedicated shadow meshes, a few triangles per object. */
function shadowOf(decoded: DecodedModelTile, make: MakeBuffer): ModelTileShadow | undefined {
  const { shadowVertices, shadowIndices } = decoded;
  if (shadowVertices === undefined || shadowIndices === undefined) return undefined;
  const indexCount = shadowIndices.byteLength / 4;
  if (!decoded.meta.models.some((m) => shadowRange(m, indexCount))) return undefined;
  return { vertexBuffer: make("shadow vertices", shadowVertices, GPUBufferUsage.VERTEX), indexBuffer: make("shadow indices", shadowIndices, GPUBufferUsage.INDEX), indexCount };
}

function align4(value: number): number {
  return Math.ceil(value / 4) * 4;
}
