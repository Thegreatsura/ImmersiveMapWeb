// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The part of a shadow window's slice that changed casters cover: when
 * casters leave a window (a tile leaving the coverage, children giving way
 * to their parent), only the texels their boxes project to in the light's
 * view can hold their depth, so the pass clears that rectangle and draws
 * again the casters over it (`ShadowCasterPassPlan.region`).
 */

import { ImmersiveMapProjection } from "../geo/immersive-map-projection.ts";
import type { Mat4 } from "../math/matrix.ts";
import type { Vec2, Vec3 } from "../math/vec.ts";
import { type ShadowCasterKeyPlacement, type ShadowCasterRegion, ShadowMapReuseController } from "./shadow-map-reuse-controller.ts";

/** Tile-local coordinates, with 4096 units across the tile. */
export interface ShadowCasterBox {
  readonly min: Vec3;
  readonly max: Vec3;
}

export interface ShadowCasterBounds extends ShadowCasterBox {
  /** The buildings each model can replace, grouped by the model's ID. */
  readonly replacements?: ReadonlyMap<string, ShadowCasterBox>;
}

/** Only numeric bounds and immutable ID sets survive a frame. Never retain resident tiles or GPU buffers. */
type CasterExtent = { readonly bounds: ShadowCasterBounds; readonly hidden: ReadonlySet<string> | undefined };
export type ShadowCasterSnapshot = ReadonlyMap<string, CasterExtent>;

function replacedBuildings(bounds: ShadowCasterBounds, before: ReadonlySet<string>, after: ReadonlySet<string>): ShadowCasterBox {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const [id, box] of bounds.replacements!) {
    if (before.has(id) === after.has(id)) continue;
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis]!, box.min[axis]!);
      max[axis] = Math.max(max[axis]!, box.max[axis]!);
    }
  }
  return min[0] <= max[0] ? { min, max } : bounds;
}

export const ShadowCasterRegionResolver = {
  /** Keep a window's bounds until its next update, even if some tiles leave the cache. */
  snapshot(placements: readonly ShadowCasterKeyPlacement[]): ShadowCasterSnapshot {
    const snapshot = new Map<string, CasterExtent>();
    for (const placement of placements) {
      const { bounds, hidden } = placement;
      if (!bounds || placement.riseStep === 0) continue;
      snapshot.set(ShadowMapReuseController.casterKey(placement), { bounds, hidden: bounds.replacements ? hidden : undefined });
    }
    return snapshot;
  },

  /** A new working index buffer for the same tile only changes the shadows of the replaced buildings. */
  changedBounds(removed: readonly string[], added: ReadonlySet<string>, previous: ShadowCasterSnapshot | undefined, current: ShadowCasterSnapshot): Map<string, ShadowCasterBox> {
    const boxes = new Map<string, ShadowCasterBox>();
    for (const key of added) {
      const now = current.get(key);
      if (now) boxes.set(key, now.bounds);
    }
    for (const key of removed) {
      const old = previous?.get(key);
      if (!old) continue;
      boxes.set(key, old.bounds);
      if (!old.bounds.replacements || !old.hidden) continue;
      // Match placement, wrap, quarters and rise step. A reloaded tile has different bounds by identity.
      const placement = key.slice(key.indexOf("|"));
      for (const other of added) {
        const now = current.get(other);
        if (now?.bounds !== old.bounds || !now.hidden || !other.endsWith(placement)) continue;
        const changed = replacedBuildings(old.bounds, old.hidden, now.hidden);
        boxes.set(key, changed);
        boxes.set(other, changed);
        break;
      }
    }
    return boxes;
  },

  /**
   * The largest share of the slice a region may cover: past it, drawing
   * the casters over the region costs about what the whole slice does, and
   * the pass clears and draws everything.
   */
  maximumSliceShare: 0.5,

  /**
   * The region the casters of `keys` cover in a window's slice of
   * `resolution` texels a side: the changed geometry (or its whole tile
   * from ground to roof on relief or without bounds), projected by the
   * window's light camera, the rectangle around them all, a texel wider on
   * every side and clamped to the slice. `undefined` when it covers more
   * than `maximumSliceShare` of the slice.
   */
  resolve(
    keys: Iterable<string>,
    lightProjectionView: Mat4,
    flatRenderPan: Vec2,
    renderMapSize: number,
    heights: readonly [number, number],
    resolution: number,
    boxes?: ReadonlyMap<string, ShadowCasterBox>,
  ): ShadowCasterRegion | undefined {
    const m = lightProjectionView;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const key of keys) {
      const { tile, worldWrap } = ShadowMapReuseController.casterPlace(key);
      const [ox, oy, size] = ImmersiveMapProjection.flatTileOriginAndSize(tile.x, tile.y, tile.z, worldWrap, flatRenderPan, renderMapSize);
      const box = boxes?.get(key);
      const scale = size / 4096;
      let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
      for (let corner = 0; corner < 8; corner++) {
        const x = ox + (box ? (corner & 1 ? box.max[0] : box.min[0]) * scale : (corner & 1) * size);
        const y = oy + (box ? (corner & 2 ? box.max[1] : box.min[1]) * scale : ((corner >> 1) & 1) * size);
        const z = box ? (corner & 4 ? box.max[2] : box.min[2]) * scale : heights[corner >> 2]!;
        // The light camera is orthographic: w stays 1.
        const cx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
        const cy = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
        left = Math.min(left, cx);
        right = Math.max(right, cx);
        bottom = Math.min(bottom, cy);
        top = Math.max(top, cy);
      }
      // Two casters outside opposite edges should not invalidate the space between them.
      const limit = 1 + 2 / resolution;
      if (right < -limit || left > limit || top < -limit || bottom > limit) continue;
      minX = Math.min(minX, left);
      maxX = Math.max(maxX, right);
      minY = Math.min(minY, bottom);
      maxY = Math.max(maxY, top);
    }
    // Clip space to texels: u = 0.5x + 0.5, v = 0.5 - 0.5y (the texture's origin is top-left).
    const clampTexel = (v: number) => Math.min(Math.max(v, 0), resolution);
    let x0 = 0;
    let x1 = 0;
    let y0 = 0;
    let y1 = 0;
    if (minX <= maxX && minY <= maxY) {
      x0 = clampTexel(Math.floor((minX * 0.5 + 0.5) * resolution) - 1);
      x1 = clampTexel(Math.ceil((maxX * 0.5 + 0.5) * resolution) + 1);
      y0 = clampTexel(Math.floor((0.5 - maxY * 0.5) * resolution) - 1);
      y1 = clampTexel(Math.ceil((0.5 - minY * 0.5) * resolution) + 1);
    }
    const width = Math.max(x1 - x0, 0);
    const height = Math.max(y1 - y0, 0);
    if (width * height > ShadowCasterRegionResolver.maximumSliceShare * resolution * resolution) return undefined;
    return { scissor: [x0, y0, width, height], cullingProjectionView: croppedProjection(m, x0, y0, width, height, resolution) };
  },
} as const;

/**
 * The light camera with its clip square narrowed to the texel rectangle:
 * what lies outside the rectangle lies outside this camera's view, so the
 * casters are culled by it as by the window's own camera. An empty
 * rectangle crops to a sliver nothing passes.
 */
function croppedProjection(m: Mat4, x0: number, y0: number, width: number, height: number, resolution: number): Float64Array {
  const left = (x0 / resolution) * 2 - 1;
  const right = ((x0 + Math.max(width, 1e-6)) / resolution) * 2 - 1;
  const top = 1 - (y0 / resolution) * 2;
  const bottom = 1 - ((y0 + Math.max(height, 1e-6)) / resolution) * 2;
  const sx = 2 / (right - left);
  const sy = 2 / (top - bottom);
  const tx = -(right + left) / (right - left);
  const ty = -(top + bottom) / (top - bottom);
  const out = new Float64Array(16);
  for (let column = 0; column < 4; column++) {
    const c = column * 4;
    out[c] = sx * m[c]! + tx * m[c + 3]!;
    out[c + 1] = sy * m[c + 1]! + ty * m[c + 3]!;
    out[c + 2] = m[c + 2]!;
    out[c + 3] = m[c + 3]!;
  }
  return out;
}
