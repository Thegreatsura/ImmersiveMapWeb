// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// Ported from the Swift `DebugTileZoomPaletteTests`.

import { describe, expect, test } from "vitest";
import { DebugTileZoomPalette } from "./debug-tile-zoom-palette.ts";

describe("DebugTileZoomPalette", () => {
  test("a zoom always takes the same colour", () => {
    for (let zoom = 0; zoom <= 20; zoom++) {
      const color = DebugTileZoomPalette.color(zoom);
      expect(DebugTileZoomPalette.color(zoom)).toEqual(color);
    }
  });

  test("the hue wheel is the usual one", () => {
    expect(DebugTileZoomPalette.rgb(0, 1, 1)).toEqual([1, 0, 0]);
    expect(DebugTileZoomPalette.rgb(1 / 3, 1, 1)).toEqual([0, 1, 0]);
    expect(DebugTileZoomPalette.rgb(2 / 3, 1, 1)).toEqual([0, 0, 1]);
  });
});
