// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { isLocalTag, LocalTiles } from "./local-tiles.ts";

const at = (x: number, bytes: Uint8Array<ArrayBuffer>) => ({ z: 16, x, y: 2, bytes });
const [one, two] = [Uint8Array.of(1), Uint8Array.of(2)];

describe("the app's own tiles", () => {
  it("answers the addresses that changed, came or went, and no others", () => {
    const tiles = new LocalTiles();
    expect(tiles.set([at(1, one), at(2, one)])).toEqual([{ z: 16, x: 1, y: 2 }, { z: 16, x: 2, y: 2 }]);
    const kept = tiles.tile({ z: 16, x: 1, y: 2 })!;
    expect(isLocalTag(kept.tag)).toBe(true);
    expect(tiles.set([at(1, one), at(2, two), at(3, one)])).toEqual([{ z: 16, x: 2, y: 2 }, { z: 16, x: 3, y: 2 }]);
    expect(tiles.tile({ z: 16, x: 1, y: 2 })).toBe(kept);
    expect(tiles.set([at(1, one)])).toEqual([{ z: 16, x: 2, y: 2 }, { z: 16, x: 3, y: 2 }]);
    expect(tiles.tile({ z: 16, x: 2, y: 2 })).toBeUndefined();
    expect(tiles.set([at(1, one)])).toEqual([]);
  });

  it("tells its tags from a server's", () => {
    expect([isLocalTag('"local:1"'), isLocalTag(undefined)]).toEqual([false, false]);
  });
});
