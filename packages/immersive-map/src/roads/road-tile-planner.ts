// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * Decides which road tiles a frame draws while the ones it wants are still
 * on their way, a port of the Swift `RoadTilePlanner`, which plans the
 * road tiles alone since the models came into the building tiles.
 *
 * The wanted tiles are of the zooms the map's rings and the distance from
 * the eye give their ground (`pyramidSquares`), and a wanted tile that is
 * loaded draws itself. Until it is, the ground keeps the roads it had: the
 * tile is drawn as the loaded coarser tile it lies in, or as the loaded
 * finer tiles that lie in it, and the swap is one frame, with no frame of
 * bare ground and none of a road drawn twice. What the last frame showed
 * stays: a coarser tile stands in only where it was on screen, or where
 * nothing under it was. Nothing is loaded for a stand-in, and none stands in
 * for a tile the archive does not have: ground with no tile of its own zoom
 * has no roads of the tiles'.
 *
 * No ground is drawn twice because the tiles are a pyramid: a tile holds the
 * roads of the tiles under it and no others. So a coarser tile standing in
 * for one wanted tile stands in for every wanted tile under it, the loaded
 * ones among them, until all of them are in, and then gives way to them at
 * once.
 *
 * Pure functions over tiles, with no mesh and no store: the subsystem hands
 * in what the store answered.
 */

import { type VisibleTile, visibleTileKey } from "../tile/placement/place-tile.ts";
import { type Tile, tileCovers, tileParentAt } from "../tile/tile.ts";
import type { PyramidZooms } from "../tile/placement/pyramid-coverage.ts";
import { roadTileZooms } from "./road-tile-zooms.ts";

/** What the store says of a wanted tile: on the GPU, on its way, or not coming this frame (the archive has no roads there, or the tile failed and waits out its retry). */
export type RoadTileState = "ready" | "pending" | "absent";

export interface RoadTilePlan {
  /** The tiles the frame draws, each in its copy of the world: the wanted ones that are loaded, and the tiles of other zooms drawn in place of the ones that are not. */
  readonly drawn: VisibleTile[];
}

/**
 * The frame's draws. `wanted` are the tiles the frame asked the store for,
 * of any zooms and no two on the same ground, and `state` the store's answer
 * for each. `holdIfLoaded` says whether another tile is on the GPU, and holds
 * it for the frame if so (`VersionedTileStore.heldContents`): nothing is
 * loaded for a stand-in. `shown` is what the last frame drew
 * (`RoadTilePlan.drawn`): a coarser tile does not take the place of the
 * finer ones on screen.
 */
export function planRoadTiles(
  wanted: readonly VisibleTile[],
  state: (tile: Tile) => RoadTileState,
  holdIfLoaded: (tile: Tile) => boolean,
  shown: readonly VisibleTile[] = [],
  /** The zooms the tiles are at. */
  zooms: PyramidZooms = roadTileZooms,
): RoadTilePlan {
  const plan: RoadTilePlan = { drawn: [] };
  const wantedKeys = new Set(wanted.map(visibleTileKey));
  const shownKeys = new Set(shown.map(visibleTileKey));

  /** Whether the last frame showed a tile finer than `node` on its ground, in its copy of the world. */
  const hasShownTile = (node: VisibleTile): boolean =>
    shown.some((tile) => tile.worldWrap === node.worldWrap && tile.tile.z > node.tile.z && tileCovers(node.tile, tile.tile));

  /** The loaded finer tiles inside a tile that is not loaded, the nearest zoom first. */
  const drawFiner = (node: VisibleTile): void => {
    if (node.tile.z >= zooms.deepest) return;
    for (let dy = 0; dy <= 1; dy++) {
      for (let dx = 0; dx <= 1; dx++) {
        const child: VisibleTile = { tile: { x: node.tile.x * 2 + dx, y: node.tile.y * 2 + dy, z: node.tile.z + 1 }, worldWrap: node.worldWrap };
        if (holdIfLoaded(child.tile)) plan.drawn.push(child);
        else drawFiner(child);
      }
    }
  };

  /** The draws over the ground of `node`, a wanted tile or a coarser tile the wanted `members` lie in. */
  const draw = (node: VisibleTile, members: readonly VisibleTile[]): void => {
    if (wantedKeys.has(visibleTileKey(node))) {
      const answer = state(node.tile);
      if (answer === "ready") plan.drawn.push(node);
      else if (answer === "pending") drawFiner(node);
      return;
    }
    // Every wanted tile here has its answer: they draw, and a coarser tile
    // over them has nothing left to stand in for.
    if (members.every((member) => state(member.tile) !== "pending")) {
      for (const member of members) if (state(member.tile) === "ready") plan.drawn.push(member);
      return;
    }
    // The tile on screen stays. A finer one on screen under it stays too,
    // the coarser tile standing in only on ground nothing was shown on.
    if ((shownKeys.has(visibleTileKey(node)) || !hasShownTile(node)) && holdIfLoaded(node.tile)) {
      plan.drawn.push(node);
      return;
    }
    for (const [child, childMembers] of groups(members, node.tile.z + 1)) draw(child, childMembers);
  };

  for (const [root, members] of groups(wanted, zooms.coarsest)) draw(root, members);
  return plan;
}

/** The tiles grouped by the tile of `zoom` each lies in, in its copy of the world, the groups in the order their first tile came in. */
function groups(tiles: readonly VisibleTile[], zoom: number): [VisibleTile, VisibleTile[]][] {
  const byKey = new Map<string, [VisibleTile, VisibleTile[]]>();
  for (const tile of tiles) {
    const parent = tileParentAt(tile.tile, zoom);
    if (parent === undefined) continue;
    const key: VisibleTile = { tile: parent, worldWrap: tile.worldWrap };
    const id = visibleTileKey(key);
    let group = byKey.get(id);
    if (group === undefined) {
      group = [key, []];
      byKey.set(id, group);
    }
    group[1].push(tile);
  }
  return [...byKey.values()];
}
