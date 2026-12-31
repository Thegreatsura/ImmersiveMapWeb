// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The models of a tile, the map's own or a closer building tile, as a tile
 * worker decodes them and hands them over (`parseBuildingPart`, the workers' Wasm
 * `decodeBuildingTileModels`): a model tile of version 7 of the format
 * (`CompactTile` in the core), which has its colours in its vertices and no
 * texture. Its blocks cross transferred, and its metadata as a plain object.
 *
 * A tile may bring the parts its generated houses repeat (`instances`, the
 * core's `model_tile::instances`): each shape once, and a placement for every
 * place it stands at. A run of placements names the model whose painted
 * pieces it draws in place of, by that model's range of the tile's indices.
 */

/** A cell of the grid over a tile: its run of the tile's indices and the box of its models, in tile space. */
export interface ModelTileCell {
  readonly firstIndex: number;
  readonly indexCount: number;
  readonly boundsMinimum: readonly [number, number, number];
  readonly boundsMaximum: readonly [number, number, number];
}

/**
 * A run of a tile's placements, as the core writes it: the range of the
 * tile's indices of the model it draws in place of (of its shadow indices for
 * a run of the shadow pass), the range of the parts' indices of its shape,
 * and its range of the placements, each a first and the one past the last.
 */
export type ModelTileInstanceRun = readonly [modelFirst: number, modelEnd: number, indexFirst: number, indexEnd: number, instanceFirst: number, instanceEnd: number];

/** The parts of a tile's generated houses: how the `instances` block is cut, and the runs of its placements. */
export interface ModelTileInstancesMeta {
  /** The bytes of the shapes' vertices, 24 a vertex, the first of the block. */
  readonly vertexBytes: number;
  /** The bytes of the shapes' 32-bit indices, counted from the block's first vertex, after the vertices. The rest is the placements' storage. */
  readonly indexBytes: number;
  /** The runs of the world pass, in the placements' order, the runs of a shape together. */
  readonly runs: readonly ModelTileInstanceRun[];
  /** The runs of the shadow pass, depth alone. */
  readonly shadowRuns: readonly ModelTileInstanceRun[];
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
    /** The cell of the tile's buildings its origin is in, 0 to 63 (building-tile-cells.ts). */
    readonly buildingCell: number;
    readonly latitude: number;
    readonly longitude: number;
    readonly altitudeMeters: number;
  }[];
  /** The parts of the tile's generated houses, missing for a tile without any or whose parts could not be read. */
  readonly instances?: ModelTileInstancesMeta;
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
  /**
   * The parts' block: the shapes' vertices (24 bytes each: the position as
   * three floats, the normal and the tint's share as four signed normalized
   * bytes, the UV as two floats), their indices, and the storage the vertex
   * stage reads (the box of the tile's models as its minimum and its inverse
   * size, 32 bytes, then 64 bytes a placement).
   */
  readonly instances?: Uint8Array<ArrayBuffer> | undefined;
}

/** The buffers of a decoded tile's blocks, the ones it has, for the transfer. */
export function modelTileBuffers({ vertices, indices, shadowVertices, shadowIndices, instances }: DecodedModelTile): ArrayBuffer[] {
  return [vertices, indices, shadowVertices, shadowIndices, instances].flatMap((block) => (block === undefined ? [] : [block.buffer]));
}
