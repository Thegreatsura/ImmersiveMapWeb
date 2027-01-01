// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { expect, type Page, test } from "@playwright/test";

const ARCHIVE = "/fixtures/fixtures.pmtiles";
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") errors.push(m.text());
  });
  return errors;
}

test("a still capture settles the scene offscreen and returns a PNG of the configured size", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto(`/?archive=${ARCHIVE}&lon=37.6175&lat=55.752&zoom=15&pitch=45&pins=1&hud=0`);
  await page.waitForFunction(() => (window as any).tileStats?.length >= 1, null, { timeout: 30_000 });
  const result = await page.evaluate(async () => {
    const map = (window as any).map;
    const viewBefore = JSON.stringify(map.view);
    const blob: Blob = await map.captureStill({ configuration: { width: 640, height: 360, pixelsPerPoint: 1, settleTimeout: 20 } });
    const bitmap = await createImageBitmap(blob);
    return {
      type: blob.type,
      bytes: blob.size,
      head: [...new Uint8Array(await blob.slice(0, 8).arrayBuffer())],
      width: bitmap.width,
      height: bitmap.height,
      // The capture draws a map of its own: the one on the page keeps its camera.
      viewKept: JSON.stringify(map.view) === viewBefore,
    };
  });
  expect(result.type).toBe("image/png");
  expect(result.head).toEqual(PNG_SIGNATURE);
  expect([result.width, result.height]).toEqual([640, 360]);
  // A drawn map, not a blank frame: a uniform 640 × 360 PNG is a few hundred bytes.
  expect(result.bytes).toBeGreaterThan(20_000);
  expect(result.viewKept).toBe(true);
  expect(errors).toEqual([]);
});

test("a still wider than 8192 pixels is drawn, and one wider than the device draws is refused", async ({ page }) => {
  const errors = collectErrors(page);
  // The page's devices are given no more than 8192 once the test says so, as on a smaller GPU.
  await page.addInitScript(() => {
    const request = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = function (this: GPUAdapter, descriptor?: GPUDeviceDescriptor) {
      if (!(window as any).smallDevices) return request.call(this, descriptor);
      return request.call(this, { ...descriptor, requiredLimits: { ...descriptor?.requiredLimits, maxTextureDimension2D: 8192 } });
    };
  });
  await page.goto(`/?archive=${ARCHIVE}&lon=37.6175&lat=55.752&zoom=15&hud=0`);
  await page.waitForFunction(() => (window as any).tileStats?.length >= 1, null, { timeout: 30_000 });
  const largest = await page.evaluate(async () => (await navigator.gpu.requestAdapter())!.limits.maxTextureDimension2D);
  const capture = () =>
    page.evaluate(async () => {
      try {
        const blob: Blob = await (window as any).map.captureStill({ configuration: { width: 8200, height: 256, pixelsPerPoint: 1, settleTimeout: 10 } });
        const bitmap = await createImageBitmap(blob);
        return { width: bitmap.width, height: bitmap.height };
      } catch (error) {
        return { code: (error as { code?: string }).code, message: (error as Error).message };
      }
    });
  if (largest >= 8200) expect(await capture()).toEqual({ width: 8200, height: 256 });
  await page.evaluate(() => ((window as any).smallDevices = true));
  expect(await capture()).toEqual({ code: "invalidConfiguration", message: expect.stringContaining("width must be at most 8192") });
  expect(errors).toEqual([]);
});

test("a short tour exports to an MP4 the browser plays at the configured size", async ({ page }) => {
  // The fixture archive lacks a few tiles the tour's far rings ask for, so a
  // frame that wants them waits its readiness timeout, kept short here.
  test.setTimeout(120_000);
  const errors = collectErrors(page);
  await page.goto(`/?archive=${ARCHIVE}&lon=37.6175&lat=55.752&zoom=15&export=1&annotations=1&hud=0`);
  await page.waitForFunction(() => (window as any).tileStats?.length >= 1 && (window as any).exportDemo !== undefined, null, { timeout: 30_000 });
  const result = await page.evaluate(async () => {
    const last = await (window as any).exportDemo.recordTour({ framesPerSecond: 10, width: 320, height: 180, tileReadinessTimeout: 0.5 });
    const video = document.querySelector("video")!;
    await new Promise<void>((resolve, reject) => {
      if (video.readyState >= 1) resolve();
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error(video.error?.message ?? "the video did not load"));
    });
    const phases = [...new Set(((window as any).exportDemo.progress as { phase: string }[]).map((p) => p.phase))];
    return { last, width: video.videoWidth, height: video.videoHeight, duration: video.duration, phases };
  });
  expect(result.last.type).toBe("video/mp4");
  // The file starts with its `ftyp` box.
  expect(String.fromCharCode(...result.last.head.slice(4, 8))).toBe("ftyp");
  expect([result.width, result.height]).toEqual([320, 180]);
  // The sample tour: 2 + 0.5 + 2 + 0.5 + 1.5 seconds, every frame at 10 per second, both ends included.
  expect(result.last.frames).toBe(66);
  expect(result.duration).toBeCloseTo(6.6, 1);
  expect(result.phases).toEqual(["preparing", "rendering", "finishing"]);
  expect(errors).toEqual([]);
});

test("route video samples the camera and moving pin once per frame on a curved path", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto(`/?archive=${ARCHIVE}&lon=37.6175&lat=55.752&zoom=15&export=1&hud=0`);
  await page.waitForFunction(() => (window as any).tileStats?.length >= 1 && (window as any).map?.tourVideoRecorder);
  const result = await page.evaluate(async () => {
    const { map, ImmersiveMapPin } = window as any;
    const recorder = map.tourVideoRecorder;
    const image = new OffscreenCanvas(128, 128);
    image.getContext("2d")!.fillRect(0, 0, 128, 128);
    const original = { latitude: 55.752, longitude: 37.6175 };
    map.pins.set([ImmersiveMapPin.make({ id: 1, coordinate: original, image })]);
    const view = JSON.stringify(map.view);
    const times: number[] = [];
    const configuration = { width: 640, height: 360, framesPerSecond: 10, tileReadinessTimeout: 1 };
    const [codec] = await recorder.constructor.supportedCodecs(configuration);
    const blob = await recorder.exportRoute({
      configuration: { ...configuration, codec },
      duration: 1,
      sample(t: number) {
        times.push(t);
        const latitude = original.latitude + 0.001 * Math.sin(t * Math.PI);
        const longitude = original.longitude + 0.005 * t;
        return {
          position: { latitudeDegrees: latitude, longitudeDegrees: longitude, zoom: 15, bearing: 0, pitch: 0 },
          pins: [{ id: 1, coordinate: { latitude, longitude } }],
        };
      },
    });
    const video = document.createElement("video");
    const url = URL.createObjectURL(blob);
    video.src = url;
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(new Error(video.error?.message));
    });
    URL.revokeObjectURL(url);
    return { times, duration: video.duration, type: blob.type, pin: map.pins.pin(1).coordinate, viewKept: view === JSON.stringify(map.view) };
  });
  expect(result.times).toEqual(Array.from({ length: 10 }, (_, i) => i / 10));
  expect(result.type).toBe("video/mp4");
  expect(result.duration).toBeCloseTo(1, 3);
  expect(result.pin).toEqual({ latitude: 55.752, longitude: 37.6175 });
  expect(result.viewKept).toBe(true);
  expect(errors).toEqual([]);
});

test("a cancelled route releases the recorder and shares its lock with tours", async ({ page }) => {
  await page.goto(`/?archive=${ARCHIVE}&lon=37.6175&lat=55.752&zoom=15&export=1&hud=0`);
  await page.waitForFunction(() => (window as any).tileStats?.length >= 1 && (window as any).map?.tourVideoRecorder);
  const result = await page.evaluate(async () => {
    const { map } = window as any;
    const recorder = map.tourVideoRecorder;
    const position = map.camera.currentCameraPosition();
    const configuration = { width: 320, height: 180, framesPerSecond: 10, tileReadinessTimeout: 0.5 };
    const [codec] = await recorder.constructor.supportedCodecs(configuration);
    const options = { configuration: { ...configuration, codec }, duration: 1, sample: () => ({ position }) };
    const code = (e: { code: string }) => e.code;
    recorder.onProgress = ({ framesCompleted }: { framesCompleted: number }) => {
      if (framesCompleted === 1) recorder.cancel();
    };
    const running = recorder.exportRoute(options).catch(code);
    const concurrent = await recorder.export([]).catch(code);
    const cancelled = await running;
    recorder.onProgress = null;
    const next = await recorder.exportRoute({ ...options, duration: 0.1 });
    return { concurrent, cancelled, type: next.type, busy: recorder.isExporting };
  });
  expect(result).toEqual({ concurrent: "exportAlreadyInProgress", cancelled: "cancelled", type: "video/mp4", busy: false });
});
