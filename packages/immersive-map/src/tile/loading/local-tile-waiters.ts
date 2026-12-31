// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * Who waits for the tiles the app gave the map to be drawn
 * (`ImmersiveMap.setLocalTiles`): each is answered on the first frame that
 * draws every one of them in view, with `incomplete` when one could not be
 * loaded (the Swift `TileRenderStore.settleLocalTiles`).
 */

import type { Tile } from "../tile.ts";
import type { VersionedTileRefreshOutcome } from "./versioned/versioned-tile-store.ts";

type Outcome = VersionedTileRefreshOutcome;

export class LocalTileWaiters {
  private waiters: ((outcome: Outcome) => void)[] = [];

  /** Settles once the map's tiles have, and `others`, the closer building tiles', with them. */
  async add(others: Promise<Outcome>): Promise<Outcome> {
    const mine = new Promise<Outcome>((resolve) => this.waiters.push(resolve));
    const outcomes = await Promise.all([mine, others]);
    return outcomes.find((outcome) => outcome === "released") ?? outcomes.find((outcome) => outcome === "incomplete") ?? "current";
  }

  /** The frame's answer: `isOutdated` names the tiles in view still drawn without what the app gave, `hasFailed` the ones whose load did. */
  settle(tiles: readonly Tile[], isOutdated: (tile: Tile) => boolean, hasFailed: (tile: Tile) => boolean): void {
    if (this.waiters.length === 0) return;
    let outcome: Outcome = "current";
    for (const tile of tiles) {
      if (!isOutdated(tile)) continue;
      if (!hasFailed(tile)) return;
      outcome = "incomplete";
    }
    this.answer(outcome);
  }

  /** The renderer goes before the tiles were drawn. */
  release(): void {
    this.answer("released");
  }

  private answer(outcome: Outcome): void {
    for (const resolve of this.waiters.splice(0)) resolve(outcome);
  }
}
