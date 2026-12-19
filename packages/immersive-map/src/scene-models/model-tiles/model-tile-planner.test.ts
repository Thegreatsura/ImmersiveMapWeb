// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import type { VisibleTile } from "../../tile/placement/place-tile.ts";
import { type Tile, tileKey } from "../../tile/tile.ts";
import { planModelTiles } from "./model-tile-planner.ts";

/**
 * Swift `ModelTilePlannerTests`: which model tiles a frame draws while the
 * ones it wants are on their way.
 */

/** A zoom 14 tile, its four zoom 15 tiles and the zoom 16 tiles of the first of them. */
const coarse: Tile = { x: 9904, y: 5120, z: 14 };
const middle: Tile[] = [0, 1, 2, 3].map((i) => ({ x: 19808 + (i % 2), y: 10240 + Math.floor(i / 2), z: 15 }));
const fine: Tile[] = [0, 1, 2, 3].map((i) => ({ x: 39616 + (i % 2), y: 20480 + Math.floor(i / 2), z: 16 }));

const wanted = (tiles: readonly Tile[], worldWrap = 0): VisibleTile[] => tiles.map((tile) => ({ tile, worldWrap }));
const keys = (tiles: readonly Tile[]) => new Set(tiles.map(tileKey));

function plan(wantedTiles: readonly Tile[], sets: { ready?: readonly Tile[]; pending?: readonly Tile[]; loaded?: readonly Tile[]; shown?: readonly Tile[] } = {}) {
  const ready = keys(sets.ready ?? []);
  const pending = keys(sets.pending ?? []);
  const loaded = keys(sets.loaded ?? []);
  return planModelTiles(
    wanted(wantedTiles),
    (tile) => (ready.has(tileKey(tile)) ? "ready" : pending.has(tileKey(tile)) ? "pending" : "absent"),
    (tile) => loaded.has(tileKey(tile)),
    wanted(sets.shown ?? []),
  );
}

describe("planModelTiles", () => {
  it("draws the loaded tiles, and the pending ones wait", () => {
    const result = plan(fine, { ready: [fine[0]!, fine[1]!], pending: [fine[2]!] });
    expect(result.drawn).toEqual(wanted([fine[0]!, fine[1]!]));
  });

  /** Zooming in: the coarser tile on screen stays over all the wanted tiles under it, the loaded ones too, so no model draws twice. */
  it("keeps a coarser tile until every tile under it is in", () => {
    const waiting = plan(fine, { ready: [fine[0]!], pending: [fine[1]!], loaded: [coarse] });
    expect(waiting.drawn).toEqual(wanted([coarse]));

    // All in: the swap is one frame.
    const arrived = plan(fine, { ready: [fine[0]!, fine[1]!], loaded: [coarse] });
    expect(arrived.drawn).toEqual(wanted([fine[0]!, fine[1]!]));
  });

  /** The nearest loaded zoom stands in, and only over its own ground. */
  it("lets the nearest coarser tile stand in over its own ground", () => {
    const other: Tile = { x: 39618, y: 20480, z: 16 };
    const result = plan([...fine, other], { ready: [fine[0]!, other], pending: [fine[1]!], loaded: [middle[0]!] });
    // The loaded tile under another zoom 15 tile draws as itself.
    expect(result.drawn).toEqual(wanted([middle[0]!, other]));
  });

  /** Zooming in from zoom 15: its tiles on screen stand in for the finer ones, not the coarser tile over them, loaded as it is. */
  it("lets the tiles on screen stand in before a coarser one", () => {
    const result = plan(fine, { pending: fine, loaded: [coarse, middle[0]!], shown: [middle[0]!] });
    expect(result.drawn).toEqual(wanted([middle[0]!]));
  });

  /** Zooming out from zoom 16: its tiles on screen stand in for the coarser one, not the tile over them. */
  it("lets the finer tiles on screen stand in before a coarser one", () => {
    const result = plan([middle[0]!], { pending: [middle[0]!], loaded: [coarse, ...fine], shown: fine });
    expect(new Set(result.drawn.map((t) => tileKey(t.tile)))).toEqual(keys(fine));
  });

  /** The coarser tile on screen stays while the tiles under it load. */
  it("keeps a coarser tile on screen", () => {
    const result = plan(fine, { pending: fine, loaded: [coarse, middle[0]!], shown: [coarse] });
    expect(result.drawn).toEqual(wanted([coarse]));
  });

  /** Zooming out: the finer tiles on screen stay inside a wanted tile still on its way. */
  it("lets the finer tiles stand in for a tile on its way", () => {
    const result = plan([coarse], { pending: [coarse], loaded: [middle[1]!, fine[0]!, fine[3]!] });
    expect(new Set(result.drawn.map((t) => tileKey(t.tile)))).toEqual(keys([middle[1]!, fine[0]!, fine[3]!]));

    const arrived = plan([coarse], { ready: [coarse], loaded: [middle[1]!, fine[0]!] });
    expect(arrived.drawn).toEqual(wanted([coarse]));
  });

  it("does not draw a finer tile under a loaded one", () => {
    const result = plan([coarse], { pending: [coarse], loaded: [middle[0]!, fine[0]!] });
    expect(result.drawn).toEqual(wanted([middle[0]!]));
  });

  /** A stand-in draws in the copy of the world its wanted tile is in. */
  it("keeps a stand-in in the copy of the world", () => {
    const result = planModelTiles(wanted([fine[0]!], 1), () => "pending", (tile) => tileKey(tile) === tileKey(coarse));
    expect(result.drawn).toEqual(wanted([coarse], 1));
  });

  /** The near ring and the far one at once: each tile draws itself, and a coarser one stands in for the tiles of both zooms under it. */
  it("draws tiles of two zooms together", () => {
    const mixed = [...fine, ...middle.slice(1)];
    expect(new Set(plan(mixed, { ready: mixed }).drawn.map((t) => tileKey(t.tile)))).toEqual(keys(mixed));
    expect(plan(mixed, { ready: mixed.slice(0, -1), pending: [middle[3]!], loaded: [coarse] }).drawn).toEqual(wanted([coarse]));
  });

  /** Ground whose own tile has no models shows no other zoom's. */
  it("lets nothing stand in for a tile the archive does not have", () => {
    expect(plan([middle[0]!], { loaded: [coarse, fine[0]!] }).drawn).toEqual([]);
  });
});
