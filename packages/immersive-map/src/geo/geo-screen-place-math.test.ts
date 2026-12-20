// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { describe, expect, test } from "vitest";
import { ImmersiveMapCameraState } from "../camera/immersive-map-camera-state.ts";
import { RenderCamera } from "../camera/render-camera.ts";
import { RenderCameraPoseResolver } from "../camera/render-camera-pose-resolver.ts";
import { PresentationStateResolver } from "../presentation/presentation-state-resolver.ts";
import { TileGridSelectionSnapshot } from "../tile-grid/selection/tile-grid-selection-snapshot.ts";
import { GeoScreenPlaceMath } from "./geo-screen-place-math.ts";
import { GeoScreenProjectionFrameConstants } from "./geo-screen-projection-math.ts";
import { ImmersiveMapProjection } from "./immersive-map-projection.ts";
import { daySettings } from "../testing/day-settings.ts";

const drawWidth = 800;
const drawHeight = 600;
const degrees = Math.PI / 180;

/** The projection of a frame over Moscow, the camera assembled as the renderer assembles it. */
function projection(zoom: number, pitchDegrees: number): GeoScreenProjectionFrameConstants {
  const center = ImmersiveMapProjection.worldMercator(55.75 * degrees, 37.61 * degrees);
  const cameraState = ImmersiveMapCameraState.make(center, zoom, 20 * degrees, pitchDegrees * degrees);
  const presentation = PresentationStateResolver.resolve(cameraState, daySettings.data.presentation);
  const camera = new RenderCamera();
  camera.recalculateProjection(drawWidth / drawHeight);
  new RenderCameraPoseResolver().updateIfNeeded(camera, cameraState, presentation.presentationState.transition);
  return new GeoScreenProjectionFrameConstants(drawWidth, drawHeight, { matrix: camera.cameraMatrix!.slice(), eye: camera.eye }, presentation);
}

/** The pixels of the lower half of the screen, which under any of the pitches below shows the ground. */
function lowerHalf(): [number, number][] {
  const pixels: [number, number][] = [];
  for (let y = 5; y < drawHeight / 2; y += 25) for (let x = 5; x < drawWidth; x += 25) pixels.push([x, y]);
  return pixels;
}

describe("GeoScreenPlaceMath", () => {
  // The search once measured its first slope over a thousandth of the world:
  // tens of tiles at a street's zoom, which a tilted camera puts behind it, and
  // a tile at a city's, over which the perspective of a steep one turns the
  // search away from the pixel. A tap then found no place on the map.
  for (const zoom of [10, 15, 18]) {
    for (const pitch of [30, 60, 80]) {
      test(`every pixel of the ground has its place at zoom ${zoom}, pitch ${pitch}°`, () => {
        const frame = projection(zoom, pitch);
        expect(frame.mode).toBe("flat");
        for (const pixel of lowerHalf()) {
          const place = GeoScreenPlaceMath.place(pixel, frame);
          expect(place, `pixel ${pixel.join(",")}`).toBeDefined();
          const there = GeoScreenPlaceMath.project(place!.world, frame)!;
          expect(Math.hypot(there[0] - pixel[0], there[1] - pixel[1])).toBeLessThan(0.25);
        }
      });
    }
  }

  test("a tap on a tilted tile grid finds the tile under it", () => {
    const frame = projection(16, 60);
    const snapshot = new TileGridSelectionSnapshot(1, drawWidth, drawHeight, frame, 16, "tap", "multiple", null, null);
    const pixel: [number, number] = [620, 120];
    const hit = snapshot.hitTest({ x: pixel[0], y: pixel[1] })!;
    expect(hit).toBeDefined();
    const place = GeoScreenPlaceMath.place(pixel, frame)!;
    expect(hit.tile.zoom).toBe(16);
    expect(hit.tile.x).toBe(Math.floor(place.world[0] * 2 ** 16));
    expect(hit.tile.y).toBe(Math.floor(place.world[1] * 2 ** 16));
  });

  // The view is in CSS pixels, and the frame in the device's.
  for (const [name, zoom, pitch] of [["the globe", 2, 0], ["the tilted globe", 3, 30], ["the unroll", 5.5, 20], ["the flat map", 15, 60]] as const) {
    test(`a point of the view and the coordinate under it are each other's on ${name}`, () => {
      const frame = projection(zoom, pitch);
      for (const viewSize of [[800, 600], [400, 300], [320, 240]] as const) {
        for (const [x, y] of [[0.5, 0.5], [0.4, 0.6], [0.62, 0.55], [0.5, 0.7]] as const) {
          const point = [x * viewSize[0], y * viewSize[1]] as const;
          const coordinate = GeoScreenPlaceMath.coordinateAtViewPoint(point, viewSize, frame);
          expect(coordinate, `${x}, ${y}`).not.toBeNull();
          const back = GeoScreenPlaceMath.viewPointOf(coordinate!, viewSize, frame)!;
          expect(Math.hypot(back[0] - point[0], back[1] - point[1])).toBeLessThan(0.3);
        }
      }
    });
  }

  test("the middle of the view is the point the camera looks at, at any pixel ratio", () => {
    for (const zoom of [2, 5.5, 15]) {
      const coordinate = GeoScreenPlaceMath.coordinateAtViewPoint([200, 150], [400, 300], projection(zoom, 40))!;
      const tolerance = 360 / 2 ** zoom / 256;
      expect(Math.abs(coordinate.latitude - 55.75)).toBeLessThan(tolerance);
      expect(Math.abs(coordinate.longitude - 37.61)).toBeLessThan(tolerance);
    }
  });

  test("a point off the globe, over the horizon or of a view with no size has no coordinate", () => {
    expect(GeoScreenPlaceMath.coordinateAtViewPoint([2, 2], [800, 600], projection(1, 0))).toBeNull();
    expect(GeoScreenPlaceMath.coordinateAtViewPoint([400, 2], [800, 600], projection(15, 80))).toBeNull();
    expect(GeoScreenPlaceMath.coordinateAtViewPoint([0, 0], [0, 0], projection(15, 0))).toBeNull();
    expect(GeoScreenPlaceMath.viewPointOf({ latitude: -55.75, longitude: -142.39 }, [800, 600], projection(1, 0)), "the far side").toBeNull();
  });
});
