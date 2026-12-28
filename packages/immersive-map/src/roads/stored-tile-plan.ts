// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * A frame's plan over the store of the road tiles: the wanted tiles are
 * asked of the store, and the planner (`planRoadTiles`) is handed the
 * store's answers.
 */

import type { VersionedTileContents, VersionedTileStore } from "../tile/loading/versioned/versioned-tile-store.ts";
import type { VisibleTile } from "../tile/placement/place-tile.ts";
import type { PyramidZooms } from "../tile/placement/pyramid-coverage.ts";
import { type Tile, tileKey } from "../tile/tile.ts";
import { planRoadTiles } from "./road-tile-planner.ts";

export interface StoredTilePlan<Contents> {
  /** The tiles the frame draws, each in its copy of the world (`RoadTilePlan.drawn`). */
  readonly drawn: VisibleTile[];
  /** The contents of every drawn tile, by `tileKey`. */
  readonly contents: ReadonlyMap<string, Contents>;
  /** How many wanted tiles are still on their way. */
  readonly pendingCount: number;
}

/**
 * Asks `store` for the tiles of `wanted`, each once and in their order, the
 * order the missing ones start loading in, and plans the frame's draws by
 * what it holds. `shown` is what the last frame drew.
 */
export function planStoredTiles<Contents extends VersionedTileContents>(store: VersionedTileStore<Contents>, wanted: readonly VisibleTile[], shown: readonly VisibleTile[], zooms?: PyramidZooms): StoredTilePlan<Contents> {
  const tiles: Tile[] = [];
  const seen = new Set<string>();
  for (const { tile } of wanted) {
    const key = tileKey(tile);
    if (seen.has(key)) continue;
    seen.add(key);
    tiles.push(tile);
  }
  const { ready, pending } = store.contents(tiles);
  const contents = new Map<string, Contents>();
  for (const loaded of ready) contents.set(tileKey(loaded.tile), loaded);
  const readyTiles = new Set(contents.keys());
  const pendingTiles = new Set(pending.map(tileKey));
  const { drawn } = planRoadTiles(
    wanted,
    (tile) => {
      const key = tileKey(tile);
      return readyTiles.has(key) ? "ready" : pendingTiles.has(key) ? "pending" : "absent";
    },
    (tile) => {
      const held = store.heldContents(tile);
      if (held === undefined) return false;
      contents.set(tileKey(tile), held);
      return true;
    },
    shown,
    zooms,
  );
  return { drawn, contents, pendingCount: pending.length };
}
