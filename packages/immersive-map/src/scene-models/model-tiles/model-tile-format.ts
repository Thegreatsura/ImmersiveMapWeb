// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The models of a building tile as a tile worker decodes them and hands
 * them over (`BuildingTileLoader`, the workers' Wasm
 * `decodeBuildingTileModels`): a model tile of version 7 of the format
 * (`CompactTile` in the core), which has its colours in its vertices and no
 * texture. Its blocks cross transferred, and its metadata as a plain object.
 */

/** A cell of the grid over a tile: its run of the tile's indices and the box of its models, in tile space. */
export interface ModelTileCell {
  readonly firstIndex: number;
  readonly indexCount: number;
  readonly boundsMinimum: readonly [number, number, number];
  readonly boundsMaximum: readonly [number, number, number];
}

/** A decoded tile's metadata, as the core's `prepare_compact` writes it. */
export interface ModelTileMeta {
  readonly zoom: number;
  readonly x: number;
  readonly y: number;
  readonly vertexCount: number;
  readonly indexCount: number;
  /** The tile's shadow geometry, 0 or missing for none. */
  readonly shadowVertexCount?: number;
  readonly shadowIndexCount?: number;
  readonly boundsMinimum: readonly [number, number, number];
  readonly boundsMaximum: readonly [number, number, number];
  /** The stored positions into tile space, column-major. */
  readonly positionMatrix: readonly number[];
  /** The cells along a side of the grid over the tile: more in a coarser tile. */
  readonly cellsPerSide: number;
  /**
   * The cells along a Z-order curve from the tile's south-west corner, the
   * column in the lowest bit. The models lie in the indices in the cells'
   * order, each in the cell of its origin.
   */
  readonly cells: readonly ModelTileCell[];
  readonly models: readonly {
    readonly id: string;
    /** The model's first of the tile's vertices. The indices count from the tile's first. */
    readonly firstVertex?: number;
    readonly firstIndex: number;
    readonly indexCount: number;
    /** The model's part of the tile's shadow indices, 0 or missing for a model that casts no shadow of its own. */
    readonly firstShadowIndex?: number;
    readonly shadowIndexCount?: number;
    readonly boundsMinimum: readonly [number, number, number];
    readonly boundsMaximum: readonly [number, number, number];
    readonly latitude: number;
    readonly longitude: number;
    readonly altitudeMeters: number;
  }[];
}

/** A tile's models ready for the GPU: their metadata and their blocks. */
export interface DecodedModelTile {
  readonly meta: ModelTileMeta;
  /** 24 bytes a vertex, the last four the height of the vertex's model. */
  readonly vertices: Uint8Array<ArrayBuffer>;
  /** 32-bit indices counted from the tile's first vertex. */
  readonly indices: Uint8Array<ArrayBuffer>;
  /** The shadow meshes, eight bytes a vertex (the position as three of four unsigned normalized shorts across the tile's box) and 32-bit indices counted from the first. */
  readonly shadowVertices?: Uint8Array<ArrayBuffer> | undefined;
  readonly shadowIndices?: Uint8Array<ArrayBuffer> | undefined;
}

/** The buffers of a decoded tile's blocks, the ones it has, for the transfer. */
export function modelTileBuffers({ vertices, indices, shadowVertices, shadowIndices }: DecodedModelTile): ArrayBuffer[] {
  return [vertices, indices, shadowVertices, shadowIndices].flatMap((block) => (block === undefined ? [] : [block.buffer]));
}
