// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/// <reference lib="webworker" />

/**
 * The road tile worker: a tile comes from the disk cache or from its source
 * (`serveVersionedTiles`, as the model tiles do) and is decoded and checked
 * in the worker's own Wasm (crates/model-wasm, `decodeRoadTile`, the core's
 * `road-tile`). What goes back is the tile as the GPU takes it, each block
 * transferred.
 *
 * A tile whose bytes do not decode (another version, a damaged file, an
 * index past its vertices) is answered as unreadable, and the map draws its
 * own flat roads there meanwhile.
 */

import init, { Archive, decodeRoadTile, LocateKind } from "../wasm/model_wasm/model_wasm.js";
import { blockBuffers, serveVersionedTiles } from "../tile/loading/versioned/versioned-tile-worker-host.ts";
import { type DecodedRoadPiece, type DecodedRoadTile, type RoadTileMeta, roadTileDatabaseName, type RoadTileWorkerConfig } from "./road-tile-worker-protocol.ts";
import { roadTileZooms } from "./road-tile-zooms.ts";

serveVersionedTiles<RoadTileWorkerConfig, DecodedRoadTile>({
  databaseName: roadTileDatabaseName,
  zooms: roadTileZooms,
  start: () => init({ module_or_path: new URL("../wasm/model_wasm/model_wasm_bg.wasm", import.meta.url) }),
  archive: () => ({ Archive, LocateKind, tileId: (z, x, y) => Archive.tileId(z, x, y) }),
  decode: (bytes, tile, sourceETag) => {
    const decoded = decodeRoadTile(bytes, tile.z, tile.x, tile.y);
    try {
      const pieces: DecodedRoadPiece[] = [];
      const blocks: (Uint8Array<ArrayBuffer> | undefined)[] = [];
      for (let index = 0; index < decoded.pieceCount; index++) {
        const piece = decoded.takePiece(index);
        if (piece === undefined) continue;
        try {
          const meta = JSON.parse(piece.meta) as RoadTileMeta;
          const vertices = piece.takeVertices() as Uint8Array<ArrayBuffer>;
          const indices = piece.takeIndices() as Uint8Array<ArrayBuffer>;
          const paint = piece.takePaint() as Uint8Array<ArrayBuffer>;
          const shadowVertices = piece.takeShadowVertices() as Uint8Array<ArrayBuffer> | undefined;
          const shadowIndices = piece.takeShadowIndices() as Uint8Array<ArrayBuffer> | undefined;
          pieces.push({ meta, vertices, indices, paint, shadowVertices, shadowIndices });
          blocks.push(vertices, indices, paint, shadowVertices, shadowIndices);
        } finally {
          piece.free();
        }
      }
      return { tile: { tile: { z: tile.z, x: tile.x, y: tile.y }, sourceETag, cells: decoded.cells, pieces }, transfer: blockBuffers(blocks) };
    } finally {
      decoded.free();
    }
  },
});
