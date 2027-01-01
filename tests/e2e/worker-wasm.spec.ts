// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The tile workers' Wasm module: one load for all of them, and each its own when that one fails.

import { expect, test, type Page } from "@playwright/test";

const MAP = "/?archive=/fixtures/fixtures.pmtiles&lon=37.6175&lat=55.752&zoom=3";

const tilesDrawn = (page: Page) => page.waitForFunction(() => (window as any).tileStats?.length >= 1, null, { timeout: 30_000 });

/** Counts the loads of the module; the first `failures` of them fail. */
async function watchModule(page: Page, failures: number): Promise<() => number> {
  let loads = 0;
  await page.context().route(/worker_wasm_bg.*\.wasm/, (route) => (++loads <= failures ? route.abort() : route.continue()));
  return () => loads;
}

test("the tile workers share one load of their Wasm module", async ({ page }) => {
  const loads = await watchModule(page, 0);
  await page.goto(MAP);
  await tilesDrawn(page);
  await page.evaluate(() => (window as any).map.ready);
  expect(loads()).toBe(1);
});

test("a shared load that fails leaves each worker to load its own", async ({ page }) => {
  const loads = await watchModule(page, 1);
  await page.goto(MAP);
  await tilesDrawn(page);
  await page.evaluate(() => (window as any).map.ready);
  expect(loads()).toBeGreaterThan(2);
});
