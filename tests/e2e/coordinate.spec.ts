// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { expect, test } from "@playwright/test";

// The coordinate under a point of the live map and the point of a coordinate,
// at a device pixel ratio that is not one, on the flat map and the globe.
test.use({ deviceScaleFactor: 2 });

for (const [name, view] of [["flat", "lon=37.6175&lat=55.752&zoom=14.2&pitch=50&bearing=30"], ["globe", "lon=37.6175&lat=55.752&zoom=2"]] as const) {
  test(`a point of the ${name} map and its coordinate are each other's`, async ({ page }) => {
    await page.goto(`/?archive=/fixtures/fixtures.pmtiles&${view}`);
    await page.waitForFunction(() => (window as any).map?.camera?.coordinateAt?.({ x: 1, y: 1 }) !== undefined && (window as any).map.camera.coordinateAt({ x: 640, y: 400 }) !== null);
    const result = await page.evaluate(() => {
      const { camera, canvas } = (window as any).map;
      const centre = { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 };
      const aside = { x: centre.x + 90, y: centre.y + 60 };
      const position = camera.currentCameraPosition();
      return {
        centre: camera.coordinateAt(centre),
        looksAt: [position.latitudeDegrees, position.longitudeDegrees],
        aside,
        back: camera.pointFor(camera.coordinateAt(aside)),
        ratio: canvas.width / canvas.clientWidth,
        corner: camera.coordinateAt({ x: 1, y: 1 }),
      };
    });
    expect(result.ratio).toBeCloseTo(2, 1);
    const tolerance = name === "flat" ? 1e-4 : 0.5;
    expect(Math.abs(result.centre.latitude - result.looksAt[0]!)).toBeLessThan(tolerance);
    expect(Math.abs(result.centre.longitude - result.looksAt[1]!)).toBeLessThan(tolerance);
    expect(Math.hypot(result.back.x - result.aside.x, result.back.y - result.aside.y)).toBeLessThan(0.5);
    if (name === "globe") expect(result.corner).toBeNull();
  });
}
