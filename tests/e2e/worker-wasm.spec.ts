// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The tile workers' Wasm module: one load for all of them, and no map without it.

import { expect, test, type Page } from "@playwright/test";

const MAP = "/?archive=/fixtures/fixtures.pmtiles&lon=37.6175&lat=55.752&zoom=3";

const MODULE = /worker_wasm_bg.*\.wasm/;

const tilesDrawn = (page: Page) => page.waitForFunction(() => (window as any).tileStats?.length >= 1, null, { timeout: 30_000 });

test("the tile workers share one load of their Wasm module", async ({ page }) => {
  let loads = 0;
  await page.context().route(MODULE, (route) => (loads++, route.continue()));
  await page.goto(MAP);
  await tilesDrawn(page);
  await page.evaluate(() => (window as any).map.ready);
  expect(loads).toBe(1);
});

test("a module that does not load is asked for once, and the page hears why", async ({ page }) => {
  let loads = 0;
  await page.context().route(MODULE, (route) => (loads++, route.fulfill({ status: 404 })));
  const told = new Promise<string>((resolve) => {
    page.on("pageerror", (error) => resolve(error.message));
    page.on("console", (message) => message.type() === "error" && message.text().includes("Wasm module") && resolve(message.text()));
  });
  await page.goto(MAP);
  expect(await told).toContain("the tile workers' Wasm module did not load: HTTP 404");
  expect(loads).toBe(1);
});
