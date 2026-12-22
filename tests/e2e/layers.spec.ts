// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { expect, type Page, test } from "@playwright/test";

const ARCHIVE = "/fixtures/fixtures.pmtiles";

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") errors.push(m.text());
  });
  return errors;
}

/** Keeps the last frame's layer counters in `window.layerFrame`, and asks for a frame. */
async function watchLayerFrames(page: Page): Promise<void> {
  await page.evaluate(() => {
    const map = (window as any).map;
    map.onFrame((e: { drawnAppLayers: number; pendingLayerMeshes: number; draws: number }) => {
      (window as any).layerFrame = { drawnAppLayers: e.drawnAppLayers, pendingLayerMeshes: e.pendingLayerMeshes, draws: e.draws };
    });
    map.requestFrame();
  });
}

test("the layers of the app's data draw a local GeoJSON on the flat map, and a tap on a zone reports it", async ({ page }) => {
  const errors = collectErrors(page);
  // Central Moscow: the sample's zones, lines and stations (apps/e2e-app/public/layers/moscow.geojson).
  await page.goto(`/?archive=${ARCHIVE}&lon=37.6175&lat=55.752&zoom=14.2&layers=1`);
  await page.waitForFunction(() => (window as any).tileStats?.length >= 4, null, { timeout: 30_000 });
  await watchLayerFrames(page);
  // The document is read and the meshes built in the layers' worker, then laid on the GPU: a frame draws both layers.
  await page.waitForFunction(() => (window as any).layerFrame?.drawnAppLayers === 2 && (window as any).layerFrame?.pendingLayerMeshes === 0, null, { timeout: 30_000 });
  // The camera looks at the Kremlin: a tap in the middle of the view lands on its zone, of the layer drawn last. The
  // lines' layer leaves the zones' fill out, but the Kremlin's feature states its own fill, which wins in every layer.
  const box = (await page.locator("#map canvas").boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForFunction(() => ((window as any).layerTaps?.length as number) >= 1, null, { timeout: 5_000 });
  const tap = await page.evaluate(() => (window as any).layerTaps[0]);
  expect(tap).toEqual({ layer: "moscow-lines", shape: 1 });
  expect(errors).toEqual([]);
});

test("viewpoints draw as a dot and a view each, and a tap on one names it", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto(`/?archive=${ARCHIVE}&lon=37.6175&lat=55.752&zoom=16.5&viewpoints=1`);
  await page.waitForFunction(() => (window as any).tileStats?.length >= 4, null, { timeout: 30_000 });
  await watchLayerFrames(page);
  // The views' layer and the dots' layer, both prepared and drawn.
  await page.waitForFunction(() => (window as any).layerFrame?.drawnAppLayers === 2 && (window as any).layerFrame?.pendingLayerMeshes === 0, null, { timeout: 30_000 });
  // The first viewpoint stands where the camera looks: a tap in the middle of the view lands on its dot, and selects it.
  const box = (await page.locator("#map canvas").boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForFunction(() => ((window as any).viewpointTaps?.length as number) >= 1, null, { timeout: 5_000 });
  expect(await page.evaluate(() => (window as any).viewpointTaps[0])).toEqual({ id: 7, selected: true });
  // Selected, it is drawn again in its colour: the layers are prepared anew and both draw.
  await page.evaluate(() => (window as any).map.requestFrame());
  await page.waitForFunction(() => (window as any).layerFrame?.drawnAppLayers === 2 && (window as any).layerFrame?.pendingLayerMeshes === 0, null, { timeout: 30_000 });
  expect(await page.evaluate(() => [...(window as any).map.viewpoints.selectedIDs])).toEqual([7]);
  expect(errors).toEqual([]);
});

test("the layers of the app's data draw on the globe with no error", async ({ page }) => {
  const errors = collectErrors(page);
  // Zoom 3: the zones' layer draws on the sphere, the lines' layer is out of its zooms.
  await page.goto(`/?archive=${ARCHIVE}&lon=37.6175&lat=55.752&zoom=3&layers=1`);
  await page.waitForFunction(() => (window as any).tileStats?.length >= 1, null, { timeout: 30_000 });
  await watchLayerFrames(page);
  await page.waitForFunction(() => (window as any).layerFrame?.drawnAppLayers === 1 && (window as any).layerFrame?.pendingLayerMeshes === 0, null, { timeout: 30_000 });
  expect(errors).toEqual([]);
});

/** The share of the canvas a zone over the whole view paints in its own colour. */
async function paintedShare(page: Page): Promise<number> {
  await page.waitForFunction(() => performance.now() - (window as any).mapSettle.lastFrame > 700 && (window as any).mapSettle.loading === 0, null, { timeout: 30_000 });
  const png = (await page.locator("#map canvas").screenshot()).toString("base64");
  return page.evaluate(async (data) => {
    const picture = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const context = new OffscreenCanvas(picture.width, picture.height).getContext("2d")!;
    context.drawImage(picture, 0, 0);
    const pixels = context.getImageData(0, 0, picture.width, picture.height).data;
    let painted = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i]! > 240 && pixels[i + 1]! < 15 && pixels[i + 2]! > 240) painted++;
    return painted / (pixels.length / 4);
  }, png);
}

test("a layer lies over the buildings the map draws flat, and under the standing ones", async ({ page }) => {
  const errors = collectErrors(page);
  // Zoom 15, the deepest the fixtures have buildings at.
  await page.goto(`/?archive=${ARCHIVE}&lon=37.6175&lat=55.752&zoom=15&trees=0&shadows=0&hud=0&modelArchive=none`);
  await page.waitForFunction(() => (window as any).tileStats?.length >= 4, null, { timeout: 30_000 });
  await page.evaluate(() => {
    const map = (window as any).map;
    const corner = (longitude: number, latitude: number) => ({ longitude, latitude });
    map.layers.register("zone", { identity: "v1", polygons: [{ exterior: [corner(37.55, 55.72), corner(37.68, 55.72), corner(37.68, 55.78), corner(37.55, 55.78)] }] });
    map.layers.set([{ id: "zone", source: "zone", polygonStyle: { fillColor: [1, 0, 1, 1], strokeColor: [0, 0, 0, 0] } }]);
  });
  const standing = await paintedShare(page);
  // A zoom no camera reaches: every building lies flat, as in the site's editor.
  await page.evaluate(() => (window as any).map.setSettings((s: any) => s.sceneSettings({ extrusion: { ...s.data.scene.extrusion, buildingsMinimumZoom: 99 } })));
  const flat = await paintedShare(page);
  // The rest is the map's names, which stay over a layer.
  expect(flat).toBeGreaterThan(0.9);
  expect(standing).toBeLessThan(flat - 0.1);
  expect(errors).toEqual([]);
});
