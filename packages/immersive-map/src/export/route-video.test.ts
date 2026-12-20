// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { expect, test } from "vitest";
import { ImmersiveMapCameraPosition } from "../camera/immersive-map-camera-position.ts";
import { ImmersiveMapAttribution } from "../configuration/attribution.ts";
import { ImmersiveMapPin, type PinImage } from "../pins/immersive-map-pin.ts";
import { ImmersiveMapPinsController } from "../pins/immersive-map-pins-controller.ts";
import { PinPresentationStateStore } from "../pins/presentation/pin-presentation-state-store.ts";
import { daySettings } from "../testing/day-settings.ts";
import { routeFrameCount, sampleRoute } from "./route-video.ts";
import { drawVideoAttribution } from "./video-attribution.ts";

test("the route ends before a sample at duration, including decimal rounding", () => {
  expect(routeFrameCount(1, 30)).toBe(30);
  expect(routeFrameCount(1.01, 30)).toBe(31);
  expect(routeFrameCount(0.07, 100)).toBe(7);
  expect(routeFrameCount(0.001, 30)).toBe(1);
  for (const duration of [0, -1, NaN, Infinity, Number.MAX_VALUE]) {
    expect(() => routeFrameCount(duration, 30)).toThrow(/duration/);
  }
});

test("a sampled move reaches the renderer immediately on the detached copy alone", () => {
  const live = new ImmersiveMapPinsController();
  const coordinate = { latitude: 55, longitude: 37 };
  live.set([ImmersiveMapPin.make({ id: 7, coordinate, image: {} as PinImage })]);
  const pins = live.makeDetachedCopyForExport();
  const store = new PinPresentationStateStore();
  store.apply(pins.consumeSnapshot()!, 0);
  const route = {
    duration: 2,
    sample(time: number) {
      const latitude = 55 + time * time;
      const longitude = 37 + time;
      return { position: ImmersiveMapCameraPosition.make(latitude, longitude, 15), pins: [{ id: 7, coordinate: { latitude, longitude } }] };
    },
  };
  for (const time of [0.1, 0.2, 0.3]) {
    const camera = sampleRoute(route, time, pins);
    store.apply(pins.consumeSnapshot()!, time);
    expect(store.presentedPins(time)[0]!.coordinate).toEqual({ latitude: camera.latitudeDegrees, longitude: camera.longitudeDegrees });
    expect(store.hasActiveAnimations).toBe(false);
  }
  expect(live.pin(7)!.coordinate).toEqual(coordinate);
  expect(sampleRoute(route, 1, null).zoom).toBe(15);
});

test("sample failures keep their cause and frame time", () => {
  const cause = new Error("missing track");
  const route = { duration: 1, sample: () => { throw cause; } };
  expect(() => sampleRoute(route, 0.25, null)).toThrow(expect.objectContaining({ code: "renderFrameFailure", cause, message: expect.stringContaining("0.25s") }));
  expect(() => sampleRoute({ duration: 1, sample: () => ({ position: ImmersiveMapCameraPosition.make(0, NaN, 10) }) }, 0, null)).toThrow(/Route sample/);
});

test("route frames credit the configured sources at the rendered zoom even with the page badge hidden", () => {
  const lines: string[] = [];
  const context = {
    canvas: { width: 640, height: 360 },
    save() {}, restore() {}, scale() {}, fillRect() {},
    measureText: () => ({ width: 200 }),
    fillText: (line: string) => lines.push(line),
  } as unknown as OffscreenCanvasRenderingContext2D;
  const settings = daySettings.attributionSettings({ showsEngineCredit: false, isVisible: false, attributionOverride: ImmersiveMapAttribution.single("Local tiles") });
  drawVideoAttribution(context, settings, 2, 1);
  drawVideoAttribution(context, settings, 15, 1);
  expect(lines).toEqual(["Local tiles · Biomes © RESOLVE, CC BY 4.0", "Local tiles"]);
});
