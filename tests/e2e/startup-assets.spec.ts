// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// What a map asks for as it starts: the files only a closer view or a tool needs wait for it.

import { expect, test, type Page } from "@playwright/test";

const ARCHIVE = "/fixtures/fixtures.pmtiles";

/** The names of the label atlases' and the trees' files the page asks for, as they are asked. */
function watchAssets(page: Page): Set<string> {
  const names = new Set<string>();
  page.on("request", (request) => {
    const name = new URL(request.url()).pathname.split("/").pop()!;
    if (/^(atlas|tree_)/.test(name) && !name.endsWith(".ts")) names.add(name);
  });
  return names;
}

const tilesDrawn = (page: Page) => page.waitForFunction(() => (window as any).tileStats?.length >= 1, null, { timeout: 30_000 });

test("a map of the globe asks for neither the baked label atlases nor the trees", async ({ page }) => {
  const assets = watchAssets(page);
  await page.goto(`/?archive=${ARCHIVE}&lon=37.6175&lat=55.752&zoom=3`);
  await tilesDrawn(page);
  await page.evaluate(() => (window as any).map.ready);
  await page.waitForTimeout(1000);
  expect([...assets]).toEqual([]);
});

test("a map at the trees' zoom asks for them, and still for no baked atlas", async ({ page }) => {
  const assets = watchAssets(page);
  await page.goto(`/?archive=${ARCHIVE}&lon=37.6175&lat=55.752&zoom=15`);
  await tilesDrawn(page);
  await expect.poll(() => [...assets].filter((name) => name.startsWith("tree_")).length).toBe(11);
  expect([...assets].filter((name) => name.startsWith("atlas"))).toEqual([]);
});

test("the tile grid asks for the bold atlas it writes with, and not for the thin one", async ({ page }) => {
  const assets = watchAssets(page);
  await page.goto(`/?archive=${ARCHIVE}&lon=37.6175&lat=55.752&zoom=3&grid=1`);
  await tilesDrawn(page);
  await expect.poll(() => [...assets].sort()).toEqual(["atlas.json", "atlas.webp"]);
});
