// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { expect, test } from "vitest";
import type { Tile } from "../tile.ts";
import { LocalTileWaiters } from "./local-tile-waiters.ts";

const tiles: Tile[] = [{ z: 15, x: 1, y: 1 }, { z: 15, x: 2, y: 1 }];

test("answers once every tile in view is drawn, and tells one that could not be loaded", async () => {
  const waiters = new LocalTileWaiters();
  let isSettled = false;
  const first = waiters.add(Promise.resolve("current")).finally(() => (isSettled = true));
  waiters.settle(tiles, (tile) => tile.x === 2, () => false);
  await Promise.resolve();
  expect(isSettled, "one is on its way").toBe(false);
  waiters.settle(tiles, () => false, () => false);
  expect(await first).toBe("current");

  const failed = waiters.add(Promise.resolve("current"));
  waiters.settle(tiles, (tile) => tile.x === 2, () => true);
  expect(await failed).toBe("incomplete");

  const gone = waiters.add(Promise.resolve("current"));
  waiters.release();
  expect(await gone).toBe("released");
});
