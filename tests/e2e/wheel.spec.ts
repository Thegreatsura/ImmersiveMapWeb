// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { expect, type Page, test } from "@playwright/test";

test.use({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 2 });

async function openMap(page: Page, zoom: number, pitch: number): Promise<void> {
  await page.goto(`/?archive=/fixtures/fixtures.pmtiles&lon=37.6175&lat=55.752&zoom=${zoom}&pitch=${pitch}&hud=0`);
  await page.waitForFunction(() => {
    const map = (window as any).map;
    return map?.canvas?.clientWidth === 800 && map.canvas.clientHeight === 600 && map.canvas.width === 1600 && map.canvas.height === 1200 && map.camera.coordinateAt({ x: 400, y: 300 }) !== null;
  });
  // A resize may already have updated canvas.width while coordinateAt
  // still uses the projection of the initial 300 x 150 canvas.
  await page.evaluate(() => new Promise<void>((resolve) => {
    const map = (window as any).map;
    const stop = map.onFrame(() => {
      stop();
      resolve();
    });
    map.requestFrame();
  }));
}

async function checkWheel(page: Page, point: { x: number; y: number }, deltas: number[], mode: "lines" | "pixels" | "pinch" = "pixels"): Promise<void> {
  const result = await page.evaluate(async ({ point, deltas, mode }) => {
    const { canvas, camera } = (window as any).map;
    const coordinate = camera.coordinateAt(point);
    const before = camera.currentCameraPosition().zoom;
    for (const deltaY of deltas) {
      canvas.dispatchEvent(new WheelEvent("wheel", {
        bubbles: true, cancelable: true, clientX: point.x, clientY: point.y,
        deltaMode: mode === "lines" ? WheelEvent.DOM_DELTA_LINE : WheelEvent.DOM_DELTA_PIXEL, deltaY, ctrlKey: mode === "pinch",
      }));
    }
    const zoomDelta = camera.currentCameraPosition().zoom - before;
    // pointFor reads the last presented frame. Wait for the new projection.
    await new Promise<void>((resolve) => {
      const stop = (window as any).map.onFrame(() => {
        stop();
        resolve();
      });
    });
    return { zoomDelta, after: camera.pointFor(coordinate) };
  }, { point, deltas, mode });
  if (mode === "pinch") expect(result.zoomDelta).toBeGreaterThan(0);
  else expect(result.zoomDelta).toBeCloseTo(-deltas.reduce((sum, delta) => sum + delta, 0) / (mode === "lines" ? 9 : 150), 6);
  expect(Math.hypot(result.after.x - point.x, result.after.y - point.y)).toBeLessThan(0.5);
}

for (const pitch of [0, 45]) {
  test(`wheel zoom holds the ground under the cursor at ${pitch} degrees`, async ({ page }) => {
    await openMap(page, 15.3, pitch);
    for (const point of [{ x: 400, y: 300 }, { x: 400, y: 120 }, { x: 710, y: 480 }]) {
      await checkWheel(page, point, [-3], "lines");
      await checkWheel(page, point, [50]);
    }
  });
}

for (const zoom of [2, 5.5, 15.3]) {
  test(`rapid wheel steps and a reversal keep the anchor at zoom ${zoom}`, async ({ page }) => {
    await openMap(page, zoom, 0);
    await checkWheel(page, { x: 540, y: 345 }, [-50, -50, -50, 50]);
  });
}

test("trackpad pinch holds its anchor and a wheel outside the map scrolls the page", async ({ page }) => {
  await openMap(page, 15.3, 45);
  await checkWheel(page, { x: 620, y: 145 }, [-10], "pinch");
  const before = await page.evaluate(() => {
    document.documentElement.style.overflow = "auto";
    document.body.style.height = "200vh";
    document.getElementById("map")!.style.right = "100px";
    return (window as any).map.camera.currentCameraPosition().zoom;
  });
  await page.mouse.move(760, 300);
  await page.mouse.wheel(0, 100);
  await page.waitForFunction(() => window.scrollY > 0);
  expect(await page.evaluate(() => (window as any).map.camera.currentCameraPosition().zoom)).toBe(before);
});
