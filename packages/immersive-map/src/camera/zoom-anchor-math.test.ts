// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { describe, expect, test } from "vitest";
import { ImmersiveMapProjection } from "../geo/immersive-map-projection.ts";
import { type Mat4, Matrix, mat4Multiply, mat4TransformVec4, mat4Transpose } from "../math/matrix.ts";
import type { Vec2, Vec3 } from "../math/vec.ts";
import { PresentationStateResolver } from "../presentation/presentation-state-resolver.ts";
import type { GlobeRenderState } from "../presentation/resolved-presentation-state.ts";
import { ImmersiveMapCameraState } from "./immersive-map-camera-state.ts";
import { RenderCamera } from "./render-camera.ts";
import { RenderCameraPoseResolver } from "./render-camera-pose-resolver.ts";
import { ZoomAnchorMath } from "./zoom-anchor-math.ts";
import { daySettings } from "../testing/day-settings.ts";

const viewport: Vec2 = [800, 600];

function expectClose(actual: number, expected: number, accuracy: number): void {
  expect(Math.abs(actual - expected), `${actual} vs ${expected}`).toBeLessThanOrEqual(accuracy);
}

function makeCameraState(latitude: number, longitude: number, zoom: number, bearing = 0): ImmersiveMapCameraState {
  const center = ImmersiveMapProjection.worldMercator((latitude * Math.PI) / 180.0, (longitude * Math.PI) / 180.0);
  return ImmersiveMapCameraState.make(center, zoom, bearing, 0);
}

function compensatedCenter(stateBefore: ImmersiveMapCameraState, stateAfter: ImmersiveMapCameraState, anchorPoint: Vec2, anchorFactor = 1.0): Vec2 {
  return ZoomAnchorMath.compensatedCenterWorldMercator({
    anchorPoint,
    viewportSize: viewport,
    before: stateBefore,
    after: stateAfter,
    resolve: (state) => PresentationStateResolver.resolve(state, daySettings.data.presentation),
    anchorFactor,
  });
}

/** Spherical position of a globe point at transition 0, built independently of the projection code. */
function sphereWorldPosition(latitudeRadians: number, longitudeRadians: number, globeRenderState: GlobeRenderState): Vec3 {
  const radius = globeRenderState.renderRadius;
  const panLatitude = globeRenderState.pan[1] * ImmersiveMapProjection.maxMercatorLatitude;
  const panLongitude = globeRenderState.pan[0] * Math.PI;
  const xRotation = Matrix.rotationMatrixX(new Float64Array(16), -panLatitude);
  const yRotation = Matrix.rotationMatrixY(new Float64Array(16), -panLongitude);
  const rotation: Mat4 = mat4Multiply(new Float64Array(16), yRotation, xRotation);
  const cosLatitude = Math.cos(latitudeRadians);
  const unit: Vec3 = [cosLatitude * Math.sin(longitudeRadians), Math.sin(latitudeRadians), cosLatitude * Math.cos(longitudeRadians)];
  const rotated = mat4TransformVec4(mat4Transpose(rotation, rotation), [unit[0] * radius, unit[1] * radius, unit[2] * radius, 1]);
  return [rotated[0], rotated[1], rotated[2] - radius];
}

/**
 * Projects a geo point into view coordinates (top-left origin) with the same
 * formulas as the renderer: the flat world or the globe sphere (transition 0)
 * and the RenderCamera perspective camera.
 */
function projectToScreen(latitude: number, longitude: number, cameraState: ImmersiveMapCameraState): Vec2 | null {
  const presentation = PresentationStateResolver.resolve(cameraState, daySettings.data.presentation);
  const camera = new RenderCamera();
  camera.recalculateProjection(viewport[0] / viewport[1]);
  new RenderCameraPoseResolver().updateIfNeeded(camera, cameraState, presentation.presentationState.transition);
  const latitudeRadians = (latitude * Math.PI) / 180.0;
  const longitudeRadians = (longitude * Math.PI) / 180.0;
  let worldPosition: Vec3;
  if (presentation.screenSpaceProjectionMode === "flat") {
    const flat = ImmersiveMapProjection.flatWorldPosition(
      latitudeRadians,
      longitudeRadians,
      presentation.flatRenderState.pan,
      presentation.flatRenderState.renderMapSize,
    );
    worldPosition = [flat[0], flat[1], 0];
  } else {
    if (presentation.presentationState.transition !== 0) {
      // The sphere-to-plane morph is not reproduced in the test projection.
      return null;
    }
    worldPosition = sphereWorldPosition(latitudeRadians, longitudeRadians, presentation.globeRenderState);
  }
  const clip = mat4TransformVec4(camera.cameraMatrix!, [worldPosition[0], worldPosition[1], worldPosition[2], 1]);
  if (!(clip[3] > 0)) {
    return null;
  }
  return [((clip[0] / clip[3]) * 0.5 + 0.5) * viewport[0], (1.0 - ((clip[1] / clip[3]) * 0.5 + 0.5)) * viewport[1]];
}

/**
 * Invariant for the flat phase: a geo point projected into the anchor before
 * the zoom projects to the same screen point after the anchored zoom.
 */
function assertFlatAnchorInvariant(zoomBefore: number, zoomAfter: number, bearing: number, pitch = 0, pitchAfter = pitch): void {
  const stateBefore = { ...makeCameraState(55.7558, 37.6173, zoomBefore, bearing), pitch };
  let stateAfter: ImmersiveMapCameraState = { ...stateBefore, zoom: zoomAfter, pitch: pitchAfter };
  const anchor = projectToScreen(55.7625, 37.63, stateBefore)!;
  stateAfter = { ...stateAfter, centerWorldMercator: compensatedCenter(stateBefore, stateAfter, anchor) };
  const projected = projectToScreen(55.7625, 37.63, stateAfter)!;
  expectClose(projected[0], anchor[0], 0.5);
  expectClose(projected[1], anchor[1], 0.5);
}

/**
 * Anchored zoom must keep the world point under the cursor in place: the
 * invariant is checked with the full render projection (the presentation
 * resolver and the render camera) before and after the center compensation.
 */
describe("ZoomAnchorMath", () => {
  test("a flat anchored zoom keeps the point under the cursor", () => {
    assertFlatAnchorInvariant(15.3, 15.9, 0);
  });

  test("a flat anchored zoom across an integer zoom boundary", () => {
    assertFlatAnchorInvariant(15.8, 16.4, 0);
  });

  test("a flat anchored zoom with a bearing", () => {
    assertFlatAnchorInvariant(15.3, 15.9, 0.7);
  });

  test("a flat anchored zoom out keeps the point under the cursor", () => {
    assertFlatAnchorInvariant(15.5, 14.8, 0);
  });

  test("tilted views keep a ground point through a zoom and a pitch clamp", () => {
    assertFlatAnchorInvariant(15.3, 15.3 + 1 / 3, 0, Math.PI / 4);
    assertFlatAnchorInvariant(16.1, 15.7, 0.7, 1.1, 1);
    assertFlatAnchorInvariant(15.8, 16.2, -1.3, 0.9);
  });

  test("a cursor above the horizon leaves the centre alone", () => {
    const before = { ...makeCameraState(55.75, 37.61, 17), pitch: 1.35 };
    expect(compensatedCenter(before, { ...before, zoom: 18 }, [650, 10])).toEqual(before.centerWorldMercator);
  });

  test("a globe anchor survives the antimeridian and a change of zoom", () => {
    const before = makeCameraState(50, 179, 2, 0.25);
    const after = { ...before, zoom: 2.6 };
    const anchor = projectToScreen(44, -161, before)!;
    const centerWorldMercator = compensatedCenter(before, after, anchor);
    const projected = projectToScreen(44, -161, { ...after, centerWorldMercator })!;
    expectClose(projected[0], anchor[0], 0.01);
    expectClose(projected[1], anchor[1], 0.01);
    const halfway = compensatedCenter(before, after, anchor, 0.5);
    expect(halfway[0]).toBeCloseTo(ImmersiveMapProjection.wrapNormalizedWorldX((before.centerWorldMercator[0] + 1 + centerWorldMercator[0]) / 2), 8);
  });

  test("a cursor outside the globe keeps the centre", () => {
    const before = makeCameraState(10, 20, 1);
    expect(compensatedCenter(before, { ...before, zoom: 1.3 }, [5, 5])).toEqual(before.centerWorldMercator);
  });

  test("a camera padding moves the still point with the picture, on the plane and on the globe", () => {
    const centerOffset: Vec2 = [0, -120];
    for (const [zoom, pitch] of [[15.3, 0.8], [2, 0]] as const) {
      const before = { ...makeCameraState(50, 20, zoom), pitch };
      const input = {
        viewportSize: viewport,
        before,
        after: { ...before, zoom: zoom + 0.5 },
        resolve: (state: ImmersiveMapCameraState) => PresentationStateResolver.resolve(state, daySettings.data.presentation),
        anchorFactor: 1,
      };
      // The padded centre holds still, and a point off it moves the camera as the same point off the middle does.
      expect(ZoomAnchorMath.compensatedCenterWorldMercator({ ...input, anchorPoint: [400, 180], centerOffset })).toEqual(before.centerWorldMercator);
      const plain = ZoomAnchorMath.compensatedCenterWorldMercator({ ...input, anchorPoint: [460, 330] });
      const padded = ZoomAnchorMath.compensatedCenterWorldMercator({ ...input, anchorPoint: [460, 210], centerOffset });
      expect(plain).not.toEqual(before.centerWorldMercator);
      expect(padded[0]).toBeCloseTo(plain[0], 6);
      expect(padded[1]).toBeCloseTo(plain[1], 6);
    }
  });

  test("an anchor factor of zero keeps the center", () => {
    const stateBefore = makeCameraState(55.75, 37.61, 15.0);
    const center = compensatedCenter(stateBefore, { ...stateBefore, zoom: 16.0 }, [600, 150], 0.0);
    expect(center).toEqual(stateBefore.centerWorldMercator);
  });

  test("an anchor at the center keeps the center", () => {
    const stateBefore = makeCameraState(55.75, 37.61, 15.0);
    const center = compensatedCenter(stateBefore, { ...stateBefore, zoom: 16.0 }, [viewport[0] * 0.5, viewport[1] * 0.5]);
    expect(center).toEqual(stateBefore.centerWorldMercator);
  });

  test("equal zooms keep the center", () => {
    const state = makeCameraState(55.75, 37.61, 20.0);
    expect(compensatedCenter(state, state, [600, 150])).toEqual(state.centerWorldMercator);
  });
});
