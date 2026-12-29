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
 * (`ModelTileUploader`), so a large tile does not pay for its copy in one
 * frame. The mesh is handed to its building tile (`BuildingTile.models`),
 * and drawn, once every block is written.
 */

import { deepestLayeredBuildingZoom } from "../../buildings/building-tile-zooms.ts";
import type { ModelPartLimits } from "../../configuration/building-tiles-settings.ts";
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
    return { id: m.id, firstIndex: m.firstIndex, indexCount: m.indexCount, boundsMinimum: m.boundsMinimum, boundsMaximum: m.boundsMaximum, ...(shadow && { shadow }) };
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

interface Upload {
  readonly decoded: DecodedModelTile;
  /** `undefined` for a tile every model of which draws by its parts: nothing of its painted pieces is written. */
  readonly vertexBuffer: GPUBuffer | undefined;
  readonly indexBuffer: GPUBuffer | undefined;
  readonly shadow: ModelTileShadow | undefined;
  readonly instances: ModelTileInstanceMesh | undefined;
  readonly partLoad: ModelTilePartLoad | undefined;
  /** Bytes of the vertex block written, then of the index block. */
  vertexWritten: number;
  indexWritten: number;
  readonly resolve: (mesh: ModelTileMesh) => void;
  readonly reject: (error: Error) => void;
}

/**
 * Writes decoded model tiles to the GPU a share at a time: up to
 * `bytesPerFrame` a frame (`pump`, once a frame before the models draw), so
 * a large tile spreads over a few frames instead of stalling one. While a
 * tile is being written, the frames keep coming (`requestFrame`).
 */
export class ModelTileUploader {
  /** A frame writes this much at most: some 2 ms of copying on a laptop. */
  static readonly defaultBytesPerFrame = 12 * 1024 * 1024;
  private readonly queue: Upload[] = [];

  constructor(
    private readonly device: GPUDevice,
    private readonly requestFrame: () => void,
    private readonly bytesPerFrame = ModelTileUploader.defaultBytesPerFrame,
  ) {}

  /** Whether a tile is still being written. */
  get isUploading(): boolean {
    return this.queue.length > 0;
  }

  /**
   * The tile's GPU objects, made now and written by the coming frames:
   * resolves once every block is written. The parts of its houses are taken
   * within `limits`, and left for the painted pieces past one of them
   * (`ModelPartLimits`) and in a tile of a layered zoom.
   */
  upload(decoded: DecodedModelTile, limits?: ModelPartTileLimits): Promise<ModelTileMesh> {
    const { meta } = decoded;
    const { device } = this;
    const name = `model tile ${meta.zoom}/${meta.x}/${meta.y}`;
    const shadow = this.uploadShadow(decoded, name);
    const { instances, partLoad } = this.uploadParts(decoded, name, limits);
    // The ranges of the painted pieces stay for the culling in a tile every
    // model of which has parts, and none of the pieces goes to the GPU.
    const usesCompact = instances === undefined || instances.ordinary.length > 0;
    const vertexBuffer = usesCompact ? device.createBuffer({ label: `${name} vertices`, size: Math.max(16, align4(decoded.vertices.byteLength)), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }) : undefined;
    const indexBuffer = usesCompact ? device.createBuffer({ label: `${name} indices`, size: Math.max(16, decoded.indices.byteLength), usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST }) : undefined;
    return new Promise((resolve, reject) => {
      this.queue.push({ decoded, vertexBuffer, indexBuffer, shadow, instances, partLoad, vertexWritten: 0, indexWritten: 0, resolve, reject });
      this.requestFrame();
    });
  }

  /** Writes up to the frame's share, oldest tile first, and hands over every tile done. */
  pump(): void {
    let budget = this.bytesPerFrame;
    const gpuQueue = this.device.queue;
    while (this.queue.length > 0 && budget > 0) {
      const upload = this.queue[0]!;
      const { decoded } = upload;
      // Both blocks are whole words, and so is every chunk.
      const chunkLimit = Math.max(4, Math.floor(budget / 4) * 4);
      const vertexRemaining = upload.vertexBuffer === undefined ? 0 : decoded.vertices.byteLength - upload.vertexWritten;
      if (upload.vertexBuffer !== undefined && vertexRemaining > 0) {
        const chunk = Math.min(vertexRemaining, chunkLimit);
        gpuQueue.writeBuffer(upload.vertexBuffer, upload.vertexWritten, decoded.vertices.buffer, decoded.vertices.byteOffset + upload.vertexWritten, chunk);
        upload.vertexWritten += chunk;
        budget -= chunk;
        continue;
      }
      const indexRemaining = upload.indexBuffer === undefined ? 0 : decoded.indices.byteLength - upload.indexWritten;
      if (upload.indexBuffer !== undefined && indexRemaining > 0) {
        const chunk = Math.min(indexRemaining, chunkLimit);
        gpuQueue.writeBuffer(upload.indexBuffer, upload.indexWritten, decoded.indices.buffer, decoded.indices.byteOffset + upload.indexWritten, chunk);
        upload.indexWritten += chunk;
        budget -= chunk;
        continue;
      }
      this.queue.shift();
      upload.resolve(new ModelTileMesh(decoded.meta, upload.vertexBuffer, upload.indexBuffer, upload.shadow, upload.instances, upload.partLoad));
    }
    if (this.queue.length > 0) this.requestFrame();
  }

  /** Drops every tile not yet written, its GPU objects destroyed. */
  destroy(): void {
    for (const upload of this.queue.splice(0)) {
      upload.vertexBuffer?.destroy();
      upload.indexBuffer?.destroy();
      upload.shadow?.vertexBuffer.destroy();
      upload.shadow?.indexBuffer.destroy();
      upload.instances?.destroy();
      upload.reject(new Error("the model tile uploader was destroyed"));
    }
  }

  /**
   * The parts of the tile's houses on the GPU, and what they cost a frame.
   * The parts are optional: a tile over a limit of a tile, of a layered
   * zoom, or whose placements are more than the device binds draws its
   * painted pieces, and is counted by those. Without `limits` no part is
   * taken.
   */
  private uploadParts(decoded: DecodedModelTile, name: string, limits: ModelPartTileLimits | undefined): { instances: ModelTileInstanceMesh | undefined; partLoad: ModelTilePartLoad | undefined } {
    const { meta } = decoded;
    const shadowIndexCount = (decoded.shadowIndices?.byteLength ?? 0) / 4;
    const parts = readModelTileParts(decoded, shadowIndexCount);
    if (parts === undefined) return { instances: undefined, partLoad: undefined };
    const partLoad = ModelTilePartLoad.of(parts, meta);
    const { device } = this;
    const fits = limits !== undefined && partLoad.canUpload(limits) && parts.storage.byteLength <= device.limits.maxStorageBufferBindingSize;
    if (!fits || meta.zoom <= deepestLayeredBuildingZoom) return { instances: undefined, partLoad: partLoad.painted(meta) };
    const write = (label: string, bytes: Uint8Array<ArrayBuffer>, usage: GPUBufferUsageFlags): GPUBuffer => {
      const buffer = device.createBuffer({ label: `${name} ${label}`, size: Math.max(16, align4(bytes.byteLength)), usage: usage | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(buffer, 0, bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return buffer;
    };
    const vertexBuffer = write("part vertices", parts.vertices, GPUBufferUsage.VERTEX);
    const indexBuffer = write("part indices", parts.indices, GPUBufferUsage.INDEX);
    // The storage is bound whole: its length is the placements' count the vertex stage divides an instance by.
    const placements = write("part placements", parts.storage, GPUBufferUsage.STORAGE);
    return { instances: new ModelTileInstanceMesh(parts, meta.indexCount, shadowIndexCount, vertexBuffer, indexBuffer, placements), partLoad };
  }

  /** Upload any dedicated shadow meshes, a few triangles per object. */
  private uploadShadow(decoded: DecodedModelTile, name: string): ModelTileShadow | undefined {
    const { shadowVertices, shadowIndices } = decoded;
    if (shadowVertices === undefined || shadowIndices === undefined) return undefined;
    const indexCount = shadowIndices.byteLength / 4;
    if (!decoded.meta.models.some((m) => shadowRange(m, indexCount))) return undefined;
    const { device } = this;
    const vertexBuffer = device.createBuffer({ label: `${name} shadow vertices`, size: Math.max(16, align4(shadowVertices.byteLength)), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    const indexBuffer = device.createBuffer({ label: `${name} shadow indices`, size: Math.max(16, align4(shadowIndices.byteLength)), usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(vertexBuffer, 0, shadowVertices.buffer, shadowVertices.byteOffset, shadowVertices.byteLength);
    device.queue.writeBuffer(indexBuffer, 0, shadowIndices.buffer, shadowIndices.byteOffset, shadowIndices.byteLength);
    return { vertexBuffer, indexBuffer, indexCount };
  }
}

function align4(value: number): number {
  return Math.ceil(value / 4) * 4;
}
