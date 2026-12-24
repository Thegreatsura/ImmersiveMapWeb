// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * A model tile on the GPU, a port of the Swift `ModelTileMesh`: one vertex
 * buffer, one index buffer and, for a tile of version 6 of the format, one
 * texture array for every model of the tile. The vertices are in the tile's
 * space, so the frame binds each once and sets the tile's matrix. A tile of
 * version 7 (`isCompact`) has its colours in its vertices and no texture, and
 * its 16-bit indices count from their model's first vertex: drawn a model a
 * call, or in one from the culled buffer, whose indices are the tile's.
 *
 * The blocks arrive from the model tile worker decoded and checked, and are
 * written to the GPU a few megabytes a frame (`ModelTileUploader`): a tile
 * of the Kremlin is some 44 MB, which a single frame would pay for in one
 * long copy. Swift loads a tile from its file by the device's IO queue. The
 * tile is handed to the store, and drawn, once every block is written.
 *
 * The texture is the archive's ASTC blocks where the device samples ASTC
 * (`texture-compression-astc`), and RGBA8 decoded in the worker elsewhere. Swift draws
 * no models on a GPU without ASTC.
 */

import type { VersionedTileContents } from "../../tile/loading/versioned/versioned-tile-store.ts";
import type { Tile } from "../../tile/tile.ts";
import type { ModelTileCullModel } from "./model-tile-culling.ts";
import { type DecodedModelTile, isCompactModelTile, type ModelTileMeta, type ModelTileTexture, type ModelTileTextureMode } from "./model-tile-worker-protocol.ts";

/** A model of a tile, under the id the map's buildings name it by. A tile may hold several of one id. */
export interface ModelTileModel extends ModelTileCullModel {
  readonly id: string;
}

export class ModelTileMesh implements VersionedTileContents {
  readonly tile: Tile;
  /** Whether the tile is of version 7 of the format: which vertices, indices and pipelines it draws with. */
  readonly isCompact: boolean;
  /** The width of an index of `indexBuffer`. The culled buffer's are 32 bits wide in every tile. */
  readonly indexFormat: GPUIndexFormat;
  /** Every index of the tile. */
  readonly indexCount: number;
  /** The ids of the tile's models: the buildings that name one are left out while the tile draws. */
  readonly modelIDs: readonly string[];
  /** The bounds of the whole tile, in tile space. */
  readonly boundsMinimum: readonly [number, number, number];
  readonly boundsMaximum: readonly [number, number, number];
  /**
   * The tile's models, each a range of whole triangles of the index buffer
   * with its box (`visibleModelRuns`), or none when the table does not cut
   * the index buffer into whole triangles: the tile then draws whole.
   */
  readonly models: readonly ModelTileModel[];
  /** The vertices' stored positions into tile space: the first matrix a vertex of the tile takes, column-major. */
  readonly positionMatrix: Float64Array;
  /** What the tile holds on the GPU, the cost the store budgets by. */
  readonly costInBytes: number;
  private destroyed = false;

  constructor(
    meta: ModelTileMeta,
    readonly vertexBuffer: GPUBuffer,
    readonly indexBuffer: GPUBuffer,
    /** What the world pass draws: the index buffer's triangles the frame keeps (`ModelTileTriangleCuller`). */
    readonly culledIndexBuffer: GPUBuffer,
    /** `undefined` for a tile of version 7, with its group. */
    readonly texture: GPUTexture | undefined,
    /** The texture array and the sampler (`ModelPipelines.modelTileTextureLayout`). */
    readonly textureGroup: GPUBindGroup | undefined,
    textureByteCount: number,
    /** The ETag the tile came with, what it is asked for again by. */
    readonly sourceETag: string | undefined = undefined,
  ) {
    this.tile = { x: meta.x, y: meta.y, z: meta.zoom };
    this.isCompact = isCompactModelTile(meta);
    this.indexFormat = this.isCompact ? "uint16" : "uint32";
    this.indexCount = meta.indexCount;
    this.boundsMinimum = meta.boundsMinimum;
    this.boundsMaximum = meta.boundsMaximum;
    this.positionMatrix = Float64Array.from(meta.positionMatrix);
    this.models = cullModels(meta);
    this.costInBytes = vertexBuffer.size + indexBuffer.size + culledIndexBuffer.size + textureByteCount;
    this.modelIDs = meta.models.map((model) => model.id);
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.vertexBuffer.destroy();
    this.indexBuffer.destroy();
    this.culledIndexBuffer.destroy();
    this.texture?.destroy();
  }
}

/**
 * The models of a tile as the frame culls them: in the index buffer's
 * order, or none when a model's range is not whole triangles inside the
 * buffer (the format does not promise it, and a range cut mid-triangle
 * would draw other triangles than the tile's).
 */
export function cullModels(meta: Pick<ModelTileMeta, "indexCount" | "models">): ModelTileModel[] {
  const models = meta.models.map((m) => ({ id: m.id, firstIndex: m.firstIndex, indexCount: m.indexCount, firstVertex: m.firstVertex ?? 0, boundsMinimum: m.boundsMinimum, boundsMaximum: m.boundsMaximum }));
  const isWhole = models.every((m) => m.firstIndex % 3 === 0 && m.indexCount % 3 === 0 && m.firstIndex + m.indexCount <= meta.indexCount);
  return isWhole ? models.sort((a, b) => a.firstIndex - b.firstIndex) : [];
}

/** The GPU texture format of a decoded tile's texture: the ASTC block format, or RGBA8. `undefined` for a block edge WebGPU has no format for. */
export function modelTileTextureFormat(mode: ModelTileTextureMode, blockEdge: number): GPUTextureFormat | undefined {
  if (mode === "rgba8") return "rgba8unorm";
  switch (blockEdge) {
    case 4:
      return "astc-4x4-unorm";
    case 5:
      return "astc-5x5-unorm";
    case 6:
      return "astc-6x6-unorm";
    case 8:
      return "astc-8x8-unorm";
    case 10:
      return "astc-10x10-unorm";
    case 12:
      return "astc-12x12-unorm";
    default:
      return undefined;
  }
}

/**
 * The extent `writeTexture` takes for one level: the level's size, and for
 * a block-compressed texture its size in whole blocks (WebGPU's physical
 * size), so a level smaller than a block is written as one block.
 */
export function modelTileLevelExtent(texture: ModelTileTexture, level: number): [number, number] {
  const info = texture.levels[level]!;
  if (texture.format === "rgba8") return [info.width, info.height];
  const edge = texture.blockEdge;
  return [Math.ceil(info.width / edge) * edge, Math.ceil(info.height / edge) * edge];
}

/** The bytes the texture's every layer of every level takes, 0 for a tile without one. */
export function modelTileTextureByteCount(meta: ModelTileMeta): number {
  const { texture } = meta;
  return texture === undefined ? 0 : texture.levels.reduce((sum, level) => sum + level.layerByteCount * texture.layerCount, 0);
}

interface Upload {
  readonly decoded: DecodedModelTile;
  readonly vertexBuffer: GPUBuffer;
  readonly indexBuffer: GPUBuffer;
  readonly culledIndexBuffer: GPUBuffer;
  readonly texture: GPUTexture | undefined;
  readonly group: GPUBindGroup | undefined;
  /** Bytes of the vertex block written, then of the index block. */
  vertexWritten: number;
  indexWritten: number;
  textureWritten: boolean;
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
    private readonly textureLayout: GPUBindGroupLayout,
    private readonly sampler: GPUSampler,
    private readonly requestFrame: () => void,
    private readonly bytesPerFrame = ModelTileUploader.defaultBytesPerFrame,
  ) {}

  /** Whether a tile is still being written. */
  get isUploading(): boolean {
    return this.queue.length > 0;
  }

  /** The tile's GPU objects, made now and written by the coming frames: resolves once every block is written. */
  upload(decoded: DecodedModelTile): Promise<ModelTileMesh> {
    const { meta } = decoded;
    const format = meta.texture && modelTileTextureFormat(meta.texture.format, meta.texture.blockEdge);
    if (meta.texture !== undefined && format === undefined) return Promise.reject(new Error(`no texture format for ASTC ${meta.texture.blockEdge}x${meta.texture.blockEdge}`));
    const { device } = this;
    const name = `model tile ${meta.zoom}/${meta.x}/${meta.y}`;
    // The vertices and the indices are read by the triangle culling too (`ModelTileTriangleCuller`).
    const vertexBuffer = device.createBuffer({ label: `${name} vertices`, size: Math.max(16, align4(decoded.vertices.byteLength)), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const indexBuffer = device.createBuffer({ label: `${name} indices`, size: Math.max(16, decoded.indices.byteLength), usage: GPUBufferUsage.INDEX | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const culledIndexBuffer = device.createBuffer({ label: `${name} culled indices`, size: Math.max(16, meta.indexCount * 4), usage: GPUBufferUsage.INDEX | GPUBufferUsage.STORAGE });
    const texture = meta.texture && format && device.createTexture({
      label: `${name} textures`,
      format,
      size: [meta.texture.width, meta.texture.height, meta.texture.layerCount],
      mipLevelCount: meta.texture.mipLevelCount,
      dimension: "2d",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const group = texture && device.createBindGroup({
      label: `${name} textures`,
      layout: this.textureLayout,
      entries: [
        { binding: 0, resource: texture.createView({ dimension: "2d-array" }) },
        { binding: 1, resource: this.sampler },
      ],
    });
    return new Promise((resolve, reject) => {
      this.queue.push({ decoded, vertexBuffer, indexBuffer, culledIndexBuffer, texture, group, vertexWritten: 0, indexWritten: 0, textureWritten: false, resolve, reject });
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
      if (!upload.textureWritten) {
        // The texture is small next to the geometry: written whole, first.
        if (upload.texture !== undefined && decoded.meta.texture !== undefined && decoded.texture !== undefined) {
          this.writeTexture(upload.texture, decoded.meta.texture, decoded.texture);
          budget -= decoded.texture.byteLength;
        }
        upload.textureWritten = true;
        continue;
      }
      // Both blocks are whole words, and so is every chunk.
      const chunkLimit = Math.max(4, Math.floor(budget / 4) * 4);
      const vertexRemaining = decoded.vertices.byteLength - upload.vertexWritten;
      if (vertexRemaining > 0) {
        const chunk = Math.min(vertexRemaining, chunkLimit);
        gpuQueue.writeBuffer(upload.vertexBuffer, upload.vertexWritten, decoded.vertices.buffer, decoded.vertices.byteOffset + upload.vertexWritten, chunk);
        upload.vertexWritten += chunk;
        budget -= chunk;
        continue;
      }
      const indexRemaining = decoded.indices.byteLength - upload.indexWritten;
      if (indexRemaining > 0) {
        const chunk = Math.min(indexRemaining, chunkLimit);
        gpuQueue.writeBuffer(upload.indexBuffer, upload.indexWritten, decoded.indices.buffer, decoded.indices.byteOffset + upload.indexWritten, chunk);
        upload.indexWritten += chunk;
        budget -= chunk;
        continue;
      }
      this.queue.shift();
      upload.resolve(new ModelTileMesh(decoded.meta, upload.vertexBuffer, upload.indexBuffer, upload.culledIndexBuffer, upload.texture, upload.group, modelTileTextureByteCount(decoded.meta), decoded.sourceETag));
    }
    if (this.queue.length > 0) this.requestFrame();
  }

  /** Drops every tile not yet written, its GPU objects destroyed. */
  destroy(): void {
    for (const upload of this.queue.splice(0)) {
      upload.vertexBuffer.destroy();
      upload.indexBuffer.destroy();
      upload.culledIndexBuffer.destroy();
      upload.texture?.destroy();
      upload.reject(new Error("the model tile uploader was destroyed"));
    }
  }

  private writeTexture(texture: GPUTexture, layout: ModelTileTexture, bytes: Uint8Array<ArrayBuffer>): void {
    for (let level = 0; level < layout.mipLevelCount; level++) {
      const info = layout.levels[level]!;
      const [width, height] = modelTileLevelExtent(layout, level);
      for (let layer = 0; layer < layout.layerCount; layer++) {
        this.device.queue.writeTexture(
          { texture, mipLevel: level, origin: [0, 0, layer] },
          bytes.buffer,
          { offset: bytes.byteOffset + info.byteOffset + layer * info.layerByteCount, bytesPerRow: info.bytesPerRow, rowsPerImage: info.rowsPerImage },
          [width, height, 1],
        );
      }
    }
  }
}

function align4(value: number): number {
  return Math.ceil(value / 4) * 4;
}
