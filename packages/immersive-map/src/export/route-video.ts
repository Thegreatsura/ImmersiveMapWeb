// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import type { ImmersiveMapCameraPosition } from "../camera/immersive-map-camera-position.ts";
import type { GeoCoordinate } from "../geo/geo-coordinate.ts";
import type { ImmersiveMapPinsController } from "../pins/immersive-map-pins-controller.ts";
import { ImmersiveMapVideoExportError } from "./immersive-map-export-errors.ts";
import type { ImmersiveMapTourVideoExportOptions } from "./immersive-map-tour-video-recorder.ts";

/** The exact camera and optional moves of existing pins for one output frame. */
export interface ImmersiveMapRouteVideoFrame {
  readonly position: ImmersiveMapCameraPosition;
  /** Pin ids from the attached map. Omitted pins keep their last position. Ignored with includesPins off. */
  readonly pins?: readonly { readonly id: number; readonly coordinate: GeoCoordinate }[];
}

export interface ImmersiveMapRouteVideoExportOptions extends Omit<ImmersiveMapTourVideoExportOptions, "establish"> {
  /** Positive playback length in seconds, rounded up to whole frames. */
  readonly duration: number;
  /** Called once per output frame, at 0, 1/fps, 2/fps, ... strictly before duration. */
  readonly sample: (timeSeconds: number) => ImmersiveMapRouteVideoFrame;
}

export function routeFrameCount(duration: number, fps: number): number {
  const count = Math.ceil(duration * fps);
  if (!(duration > 0) || !Number.isSafeInteger(count)) {
    throw new ImmersiveMapVideoExportError("invalidConfiguration", "Route duration must be positive and finite");
  }
  // A decimal duration such as 0.07 can multiply to 7.000000000000001.
  return (count - 1) / fps >= duration ? count - 1 : count;
}

export function sampleRoute(route: ImmersiveMapRouteVideoExportOptions, time: number, pins: ImmersiveMapPinsController | null): ImmersiveMapCameraPosition {
  try {
    const frame = route.sample(time);
    const { latitudeDegrees, longitudeDegrees, zoom, pitch, bearing } = frame.position;
    if (![latitudeDegrees, longitudeDegrees, zoom, pitch, bearing].every(Number.isFinite)) throw new Error("Invalid camera position");
    if (pins !== null && frame.pins !== undefined) {
      for (const { id, coordinate } of frame.pins) {
        if (!Number.isFinite(coordinate.latitude) || !Number.isFinite(coordinate.longitude)) throw new Error(`Invalid coordinate for pin ${id}`);
        pins.move(id, coordinate);
      }
    }
    return frame.position;
  } catch (cause) {
    throw new ImmersiveMapVideoExportError("renderFrameFailure", `Route sample at ${time}s failed`, { cause });
  }
}
