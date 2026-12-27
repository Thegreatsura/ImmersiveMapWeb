// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * A road tile on the GPU: its pieces, one for a tile sent bare and one for
 * each maker of a tile sent in pieces (the core's `road_tile::pieces`). A
 * piece is a draw: its vertices and its indices, the paint table its
 * fragments read what a deck is painted with from, and its shadow mesh, if
 * it casts. A road tile is light (a few thousand triangles), so it is
 * written whole in the frame it lands.
 */

import type { VersionedTileContents } from "../tile/loading/versioned/versioned-tile-store.ts";
import type { Tile } from "../tile/tile.ts";
import type { DecodedRoadPiece, DecodedRoadTile } from "./road-tile-worker-protocol.ts";

/** The 20-byte vertex of a road tile laid out for the GPU (the core's `road_tile::gpu::VERTEX_STRIDE`). */
export const ROAD_TILE_VERTEX_STRIDE = 20;

/** The steps of a road tile's grid its west and south edges are, and the steps across the tile (`RoadTile::GRID_ORIGIN`, `GRID_TILE`). */
export const roadTileGrid = Object.freeze({ origin: 8192, tile: 49152 });

export interface RoadTileShadow {
  readonly vertexBuffer: GPUBuffer;
  readonly indexBuffer: GPUBuffer;
  readonly indexCount: number;
}

/** A piece of a road tile on the GPU, one draw of the world pass and one of the casters. */
export interface RoadTilePiece {
  readonly vertexBuffer: GPUBuffer;
  readonly indexBuffer: GPUBuffer;
  readonly indexCount: number;
  readonly paintBuffer: GPUBuffer;
  /** The paint table, group 2 of the world pass. */
  readonly paintGroup: GPUBindGroup;
  readonly shadow: RoadTileShadow | undefined;
  /** Metres above the map's plane a stored height of 0 stands at, and of the piece's highest vertex. */
  readonly baseHeight: number;
  readonly topHeight: number;
}

/** What a road tile holds on the GPU and what the frame reads of it. */
export interface RoadTileMeshParts {
  readonly tile: Tile;
  readonly pieces: readonly RoadTilePiece[];
  /** The square's cells of the deepest zoom the pieces cover (`coveredRoadSquares`). */
  readonly cells: number;
  readonly sourceETag: string | undefined;
  /** The ids of the tile's objects that stand in for buildings: a building that names one is not drawn while the tile is. */
  readonly standInIDs: readonly string[];
}

export class RoadTileMesh implements VersionedTileContents {
  readonly tile: Tile;
  readonly pieces: readonly RoadTilePiece[];
  readonly cells: number;
  /** Whether a piece casts a shadow. */
  readonly casts: boolean;
  readonly sourceETag: string | undefined;
  readonly standInIDs: readonly string[];
  readonly costInBytes: number;
  private readonly buffers: readonly GPUBuffer[];
  private destroyed = false;

  constructor(parts: RoadTileMeshParts) {
    this.tile = parts.tile;
    this.pieces = parts.pieces;
    this.cells = parts.cells;
    this.casts = parts.pieces.some((piece) => piece.shadow !== undefined);
    this.sourceETag = parts.sourceETag;
    this.standInIDs = parts.standInIDs;
    this.buffers = parts.pieces.flatMap((piece) => [piece.vertexBuffer, piece.indexBuffer, piece.paintBuffer, ...(piece.shadow === undefined ? [] : [piece.shadow.vertexBuffer, piece.shadow.indexBuffer])]);
    this.costInBytes = this.buffers.reduce((bytes, buffer) => bytes + buffer.size, 0);
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const buffer of this.buffers) buffer.destroy();
  }
}

/** A block in a buffer of its own, of whole words and never empty. */
function bufferOf(device: GPUDevice, label: string, block: Uint8Array<ArrayBuffer>, usage: GPUBufferUsageFlags): GPUBuffer {
  const buffer = device.createBuffer({ label, size: Math.max(16, Math.ceil(block.byteLength / 4) * 4), usage: usage | GPUBufferUsage.COPY_DST, mappedAtCreation: true });
  new Uint8Array(buffer.getMappedRange()).set(block);
  buffer.unmap();
  return buffer;
}

/** The decoded tile written to the GPU. `paintLayout` is the layout of the paint table's group (`RoadPipelines.paintLayout`). */
export function uploadRoadTile(device: GPUDevice, paintLayout: GPUBindGroupLayout, decoded: DecodedRoadTile): RoadTileMesh {
  const { tile } = decoded;
  const pieces = decoded.pieces.map((piece, index) => uploadPiece(device, paintLayout, `road tile ${tile.z}/${tile.x}/${tile.y} piece ${index}`, piece));
  return new RoadTileMesh({
    tile: { x: tile.x, y: tile.y, z: tile.z },
    pieces,
    cells: decoded.cells,
    sourceETag: decoded.sourceETag,
    standInIDs: [...new Set(decoded.pieces.flatMap((piece) => piece.meta.standInIds))],
  });
}

function uploadPiece(device: GPUDevice, paintLayout: GPUBindGroupLayout, name: string, decoded: DecodedRoadPiece): RoadTilePiece {
  const { meta } = decoded;
  const vertexBuffer = bufferOf(device, `${name} vertices`, decoded.vertices, GPUBufferUsage.VERTEX);
  const indexBuffer = bufferOf(device, `${name} indices`, decoded.indices, GPUBufferUsage.INDEX);
  const paintBuffer = bufferOf(device, `${name} paint`, decoded.paint, GPUBufferUsage.STORAGE);
  const paintGroup = device.createBindGroup({ label: `${name} paint`, layout: paintLayout, entries: [{ binding: 0, resource: { buffer: paintBuffer } }] });
  const shadow =
    decoded.shadowVertices !== undefined && decoded.shadowIndices !== undefined && meta.shadowIndexCount > 0
      ? {
          vertexBuffer: bufferOf(device, `${name} shadow vertices`, decoded.shadowVertices, GPUBufferUsage.VERTEX),
          indexBuffer: bufferOf(device, `${name} shadow indices`, decoded.shadowIndices, GPUBufferUsage.INDEX),
          indexCount: meta.shadowIndexCount,
        }
      : undefined;
  return { vertexBuffer, indexBuffer, indexCount: meta.indexCount, paintBuffer, paintGroup, shadow, baseHeight: meta.baseHeight, topHeight: meta.topHeight };
}
