// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The tiles the app gives the map itself, in place of the ones its sources
 * have at the same addresses (`ImmersiveMap.setLocalTiles`): a page that has
 * put a tile together before its server has (the Swift `LocalTiles`).
 *
 * A tile given is read, checked and drawn as one that came from the source,
 * and is never kept on disk. The tiles belong to the map and outlive its
 * renderers and a change of the settings.
 */

import type { ImmersiveMapLocalTile } from "../../ui/immersive-map-host.ts";
import { type Tile, tileKey } from "../tile.ts";

/** A layer's tile as the app gave it. */
export interface LocalTile {
  /** The tile's bytes, decompressed, empty for a tile with nothing in it. */
  readonly bytes: Uint8Array<ArrayBuffer>;
  /** What the tile is told apart by from every other given one. No server's ETag: those are in quotes. */
  readonly tag: string;
}

/** One layer's tiles as a store's load reads them. */
export interface LocalTilesSource {
  tile(tile: Tile): LocalTile | undefined;
}

/** Whether a tile held on the GPU was the app's own: a source is not asked for it by this tag. */
export const isLocalTag = (tag: string | undefined): boolean => tag?.startsWith("local:") === true;

let lastTag = 0;

/** One layer's tiles, the map's side of them. */
export class LocalTiles implements LocalTilesSource {
  private tiles: ReadonlyMap<string, LocalTile & { readonly address: Tile }> = new Map();

  tile(tile: Tile): LocalTile | undefined {
    return this.tiles.get(tileKey(tile));
  }

  /** Other tiles in place of the last ones. Answers the addresses whose tile is another now. A tile given again as the same bytes object is the same tile. */
  set(given: Iterable<ImmersiveMapLocalTile>): Tile[] {
    const next = new Map<string, LocalTile & { readonly address: Tile }>();
    for (const { z, x, y, bytes } of given) {
      const address = { z, x, y };
      const key = tileKey(address);
      const last = this.tiles.get(key);
      next.set(key, last?.bytes === bytes ? last : { address, bytes, tag: `local:${++lastTag}` });
    }
    const changed = [...next].filter(([key, tile]) => this.tiles.get(key) !== tile);
    const gone = [...this.tiles].filter(([key]) => !next.has(key));
    this.tiles = next;
    return [...changed, ...gone].map(([, tile]) => tile.address);
  }
}
