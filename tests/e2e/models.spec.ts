// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { existsSync, readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

// The fixture map archive, the fixture building tiles
// (fixtures/buildings.pmtiles, the hosted building tiles over the Kremlin
// with the models they carry, packed by `cargo run -p fixture-archive`) and
// the e2e app's own glTF and OBJ models (`models=1`): nothing leaves the
// machine.
const ARCHIVE = "/fixtures/fixtures.pmtiles";
const BUILDINGS = "/fixtures/buildings.pmtiles";

interface ModelFrame {
  draws: number;
  renderedTiles: number;
  pendingSceneModelMeshes: number;
  pendingBuildingTiles: number;
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") errors.push(m.text());
  });
  return errors;
}

/**
 * The first frame of a settled second: every frame for a second has drawn
 * map tiles, had no building tile and no app mesh on its way, and drawn the
 * app's models (their hit volumes in the frame's selection data). A single
 * quiet frame is not enough: the building tiles a frame wants follow the
 * map tiles in view, so a frame between two loads can have none in flight
 * with one more still to be asked for. The map tiles' own loading is not waited
 * on: a tile the fixture archive lacks (the globe's z6 and z7 around
 * Moscow) stays requested, as in Swift's tile store. The map is asked for
 * a frame every display frame while it waits, so an idle map keeps
 * reporting.
 */
async function settledModelFrame(page: Page, drawnModels: number): Promise<ModelFrame> {
  await page.waitForFunction(() => (window as any).map !== undefined && (window as any).tileStats?.length >= 4, null, { timeout: 30_000 });
  return page.evaluate(
    (drawn) =>
      new Promise<ModelFrame>((resolve, reject) => {
        const map = (window as any).map;
        let quietSince: number | undefined;
        let last: ModelFrame | undefined;
        let pump = 0;
        const finish = (): void => {
          off();
          cancelAnimationFrame(pump);
          clearTimeout(timeout);
        };
        const timeout = setTimeout(() => {
          finish();
          reject(new Error(`the map did not settle: ${JSON.stringify(last)}`));
        }, 45_000);
        const off = map.onFrame((e: ModelFrame) => {
          const entries = map.renderer?.models.sceneModels.selectionSnapshot?.entries.length ?? 0;
          last = { draws: e.draws, renderedTiles: e.renderedTiles, pendingSceneModelMeshes: e.pendingSceneModelMeshes, pendingBuildingTiles: e.pendingBuildingTiles };
          if (e.pendingSceneModelMeshes !== 0 || e.pendingBuildingTiles !== 0 || e.renderedTiles === 0 || entries < drawn) {
            quietSince = undefined;
            return;
          }
          quietSince ??= performance.now();
          if (performance.now() - quietSince < 1000) return;
          finish();
          resolve(last);
        });
        const ask = (): void => {
          map.requestFrame();
          pump = requestAnimationFrame(ask);
        };
        ask();
      }),
    drawnModels,
  );
}

test("the app's glTF models draw on the flat map, and a tap on a model selects it", async ({ page }) => {
  const errors = collectErrors(page);
  // The camera over the sample tower.
  await page.goto(`/?archive=${ARCHIVE}&buildings=${BUILDINGS}&lon=37.6175&lat=55.752&zoom=16.4&pitch=40&globe=0&models=1&hud=0`);
  const frame = await settledModelFrame(page, 1);
  expect(frame.pendingSceneModelMeshes).toBe(0);
  expect(frame.renderedTiles).toBeGreaterThan(0);
  expect(frame.draws).toBeGreaterThan(0);
  // The tower stands at the point the camera looks at: the centre of the canvas.
  const box = (await page.locator("#map canvas").boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForFunction(() => (window as any).sampleSceneModelEvents?.taps >= 1, null, { timeout: 10_000 });
  const events = await page.evaluate(() => (window as any).sampleSceneModelEvents);
  expect(events.lastTapped).toBe(1);
  expect(events.selections).toBeGreaterThanOrEqual(1);
  expect(await page.evaluate(() => (window as any).map.selection.currentSelection())).toEqual({ kind: "sceneModel", objectID: 1 });
  expect(errors).toEqual([]);
});

test("the models a building tile carries draw on the ground of its zoom, a tile a draw", async ({ page }) => {
  const errors = collectErrors(page);
  // The fixture's building tiles are of zoom 14 alone, so the camera is at that zoom over the Kremlin.
  await page.goto(`/?archive=${ARCHIVE}&buildings=${BUILDINGS}&lon=37.6175&lat=55.752&zoom=14.4&pitch=40&globe=0&hud=0`);
  await settledModelFrame(page, 0);
  // The Kremlin's models stand in for its buildings: the frame names the models drawn.
  expect(await page.evaluate(() => (window as any).map.renderer.models.state.drawnModelIDs.size)).toBeGreaterThan(0);
  // A tile whole in the view draws whole, and one at its edge by runs of its cells.
  const runs: (number | null)[] = await page.evaluate(() => (window as any).map.renderer.models.modelTiles.drawItems.map((item: any) => item.runs?.length ?? null));
  expect(runs.length).toBeGreaterThan(0);
  // With the models off the same tiles stand as boxes.
  await page.evaluate(() => (window as any).map.setSettings((s: any) => s.modelArchive(null)));
  await settledModelFrame(page, 0);
  expect(await page.evaluate(() => (window as any).map.renderer.models.state.drawnModelIDs.size)).toBe(0);
  expect(await page.evaluate(() => (window as any).map.renderer.buildings.standing.length)).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test("the app's models draw on the globe and through its unroll with no error", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto(`/?archive=${ARCHIVE}&lon=37.6175&lat=55.752&zoom=6.5&models=1&hud=0`);
  const frame = await settledModelFrame(page, 0);
  expect(frame.renderedTiles).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

/** The fixture's building tiles by address, as a host that knows their ETags: what it answers with, and what it was asked. */
async function hostBuildingTiles(page: Page): Promise<{ version: number; status: number | undefined; asked: { tile: string; etag: string | undefined; version: string | undefined; answer: number }[] }> {
  const host = { version: 1, status: undefined as number | undefined, asked: [] as { tile: string; etag: string | undefined; version: string | undefined; answer: number }[] };
  await page.context().route(/\/hosted-buildings\/(\d+)\/(\d+)\/(\d+)\.mvt$/, async (route) => {
    const tile = /(\d+)\/(\d+)\/(\d+)\.mvt$/.exec(route.request().url())!.slice(1).join("-");
    const headers = route.request().headers();
    const file = `fixtures/buildings/${tile}.mvt`;
    const etag = `"${tile}-v${host.version}"`;
    const answer = host.status ?? (!existsSync(file) ? 204 : headers["if-none-match"] === etag ? 304 : 200);
    host.asked.push({ tile, etag: headers["if-none-match"], version: headers["x-archive-version"], answer });
    await route.fulfill({ status: answer, headers: { ETag: etag }, ...(answer === 200 ? { body: readFileSync(file) } : {}) });
  });
  return host;
}

/** The canvas of a settled map, as a PNG. */
async function picture(page: Page): Promise<Buffer> {
  await settledModelFrame(page, 0);
  return page.locator("#map canvas").screenshot();
}

test("a model hidden by its id goes from the picture and comes back, and a refresh swaps the tiles with no frame without them", async ({ page }) => {
  const errors = collectErrors(page);
  const host = await hostBuildingTiles(page);
  await page.goto(`/?archive=${ARCHIVE}&lon=37.6175&lat=55.752&zoom=14.4&pitch=40&globe=0&hud=0`);
  // The page's element of that name stands there until the map does.
  await page.waitForFunction(() => (window as any).map?.setSettings !== undefined);
  await page.evaluate(() => (window as any).map.setSettings((s: any) => s.buildingTiles({ tileURLTemplate: "/hosted-buildings/{z}/{x}/{y}.mvt" })));
  const whole = await picture(page);
  const ids: string[] = await page.evaluate(() => [...(window as any).map.renderer.models.state.drawnModelIDs]);
  expect(ids.length).toBeGreaterThan(1);

  await page.evaluate((hidden) => (window as any).map.setHiddenModelIDs(hidden), ids);
  const without = await picture(page);
  expect(without.equals(whole)).toBe(false);
  // One model goes and the others stay: its tile draws what is left of it.
  await page.evaluate((id) => (window as any).map.setHiddenModelIDs([id]), ids[0]);
  const part = await picture(page);
  expect(part.equals(whole) || part.equals(without)).toBe(false);
  const left: string[][] = await page.evaluate(() => (window as any).map.renderer.models.modelTiles.drawItems.filter((item: any) => item.cut !== undefined).map((item: any) => item.cut.models.map((model: any) => model.id)));
  expect(left.length).toBeGreaterThan(0);
  expect(left.flat()).not.toContain(ids[0]);
  await page.evaluate(() => (window as any).map.setHiddenModelIDs([]));
  expect((await picture(page)).equals(whole), "the picture is what it was").toBe(true);

  // Every frame of a refresh draws the tiles standing, by the old contents or the new.
  const refresh = (version: string) =>
    page.evaluate(async (value) => {
      const map = (window as any).map;
      const { modelTiles } = map.renderer.models;
      const meshes = () => new Set(modelTiles.drawItems.map((item: any) => item.mesh));
      const before = meshes();
      let bare = 0;
      let frames = 0;
      const off = map.onFrame(() => {
        frames++;
        if (modelTiles.drawItems.length < before.size || modelTiles.drawItems.some((item: any) => item.isRising)) bare++;
      });
      const outcome = await map.refreshModelTiles({ requestHeaders: { "X-Archive-Version": value } });
      off();
      return { outcome, bare, frames, drawn: before.size, kept: [...meshes()].filter((mesh) => before.has(mesh)).length };
    }, version);

  host.asked.length = 0;
  const unchanged = await refresh("1");
  expect(unchanged).toMatchObject({ outcome: "current", bare: 0, kept: unchanged.drawn });
  expect(unchanged.drawn).toBeGreaterThan(0);
  expect(host.asked.filter((asked) => asked.answer === 200)).toEqual([]);
  expect(host.asked.filter((asked) => asked.answer === 304).length).toBeGreaterThan(0);
  expect(host.asked.every((asked) => asked.version === "1")).toBe(true);

  host.version = 2;
  expect(await refresh("2")).toMatchObject({ outcome: "current", bare: 0, kept: 0 });
  expect((await picture(page)).equals(whole), "the same models by another ETag").toBe(true);

  host.status = 500;
  expect(await refresh("3")).toMatchObject({ outcome: "incomplete", bare: 0, kept: unchanged.drawn });

  host.status = 204;
  expect((await refresh("4")).outcome).toBe("current");
  await settledModelFrame(page, 0);
  expect(await page.evaluate(() => (window as any).map.renderer.models.state.drawnModelIDs.size)).toBe(0);

  // The tiles filled again come up as tiles new to the view do.
  host.status = undefined;
  expect((await refresh("5")).outcome).toBe("current");
  expect((await picture(page)).equals(whole)).toBe(true);
  // The browser itself reports the failures the host was told to answer with.
  expect(errors.filter((error) => !error.includes("500"))).toEqual([]);
});

test("a stand-in takes a hidden model's place and gives it back to the new tile in one frame each", async ({ page }) => {
  const errors = collectErrors(page);
  const host = await hostBuildingTiles(page);
  await page.goto(`/?archive=${ARCHIVE}&lon=37.6175&lat=55.752&zoom=14.4&pitch=40&globe=0&hud=0`);
  // The page's element of that name stands there until the map does.
  await page.waitForFunction(() => (window as any).map?.setSettings !== undefined);
  await page.evaluate(() => (window as any).map.setSettings((s: any) => s.buildingTiles({ tileURLTemplate: "/hosted-buildings/{z}/{x}/{y}.mvt" })));
  const whole = await picture(page);
  host.version = 2;
  // The README's sequence, over the app's own sample model, each frame saying what it drew.
  const seen = await page.evaluate(async (url) => {
    const map = (window as any).map;
    const { modelTiles, sceneModels, state } = map.renderer.models;
    const id = [...state.drawnModelIDs][0];
    const frames: string[] = [];
    const off = map.onFrame(() => {
      const isHidden = modelTiles.drawItems.some((item: any) => item.cut !== undefined);
      frames.push(`${isHidden ? "hidden" : "shown"}, ${sceneModels.drawItems.length} stand-ins`);
    });
    const standIn = { id: 77, source: { url: new URL(url, location.href).href, format: null }, coordinate: { latitude: 55.752, longitude: 37.6175 }, altitudeMeters: 0, headingDegrees: 0, pitchDegrees: 0, rollDegrees: 0, scale: 1, fitDiameterMeters: 150, cutsIntoGround: false };
    map.sceneModels.add({ ...standIn, scale: 0 });
    await new Promise<void>((resolve) => {
      const stop = map.onFrame((frame: any) => {
        if (frame.pendingSceneModelMeshes > 0) return;
        stop();
        resolve();
      });
    });
    map.sceneModels.add(standIn);
    map.setHiddenModelIDs([id]);
    const outcome = await map.refreshModelTiles();
    map.setHiddenModelIDs([]);
    map.sceneModels.remove(standIn.id);
    await new Promise<void>((resolve) => {
      const stop = map.onFrame(() => {
        stop();
        resolve();
      });
    });
    off();
    return { outcome, changes: frames.filter((frame, i) => frame !== frames[i - 1]) };
  }, "/models/test-tower.gltf");
  expect(seen).toEqual({ outcome: "current", changes: ["shown, 0 stand-ins", "hidden, 1 stand-ins", "shown, 0 stand-ins"] });
  expect((await picture(page)).equals(whole), "nothing of the stand-in is left, its shadow neither").toBe(true);
  expect(errors).toEqual([]);
});

test("a tile the app gives draws in place of the server's with no bare frame, and goes back to it", async ({ page }) => {
  const errors = collectErrors(page);
  const host = await hostBuildingTiles(page);
  await page.goto(`/?archive=${ARCHIVE}&lon=37.6175&lat=55.752&zoom=14.4&pitch=40&globe=0&hud=0`);
  await page.waitForFunction(() => (window as any).map?.setSettings !== undefined);
  await page.evaluate(() => (window as any).map.setSettings((s: any) => s.buildingTiles({ tileURLTemplate: "/hosted-buildings/{z}/{x}/{y}.mvt" })));
  const whole = await picture(page);
  host.asked.length = 0;
  // The tile drawn, given back as the app's own, then an empty one, then none.
  const seen = await page.evaluate(async () => {
    const map = (window as any).map;
    const { modelTiles } = map.renderer.models;
    const { z, x, y } = modelTiles.drawItems[0].mesh.tile;
    const drawn = modelTiles.drawItems.length;
    const bytes = new Uint8Array(await (await fetch(`/hosted-buildings/${z}/${x}/${y}.mvt`)).arrayBuffer());
    let bare = 0;
    const off = map.onFrame(() => void (modelTiles.drawItems.length < drawn && bare++));
    // The models are their building tile's, and so is the ETag.
    const etagOf = () => map.renderer.buildings.placements.map((placement: any) => placement.tile).find((tile: any) => tile.tile.z === z && tile.tile.x === x && tile.tile.y === y)?.sourceETag;
    const given = await map.setLocalTiles({ buildings: [{ z, x, y, bytes }] });
    const own = etagOf();
    await map.setSettings((s: any) => s.buildingTilesSettings({ requestHeaders: { "X-Archive-Version": "9" } }));
    await map.refreshModelTiles();
    const after = etagOf();
    off();
    const emptied = await map.setLocalTiles({ buildings: [{ z, x, y, bytes: new Uint8Array() }] });
    const without = modelTiles.drawItems.length;
    const back = await map.setLocalTiles({});
    return { given, own, after, bare, emptied, gone: drawn - without, back, etag: etagOf() };
  });
  expect(seen).toMatchObject({ given: "current", bare: 0, emptied: "current", back: "current" });
  expect(seen.own).toMatch(/^local:/);
  expect(seen.after, "a refresh leaves it").toBe(seen.own);
  expect(seen.gone).toBeGreaterThan(0);
  expect(seen.etag).not.toMatch(/^local:/);
  expect((await picture(page)).equals(whole)).toBe(true);
  expect(errors).toEqual([]);
});
