// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { Frustum } from "../../camera/frustum.ts";
import type { Mat4 } from "../../math/matrix.ts";
import type { Vec3 } from "../../math/vec.ts";

/** A frame's instances, shared by the trees and their ground shadows. */
export class TreeVisibility {
  private readonly clip = new Frustum();
  private readonly point = new Float64Array(3);
  private stretch = 1;
  private words = new Uint32Array(1024);
  count = 0;

  begin(projectionView: Mat4, light: Vec3): void {
    this.count = 0;
    this.clip.update(projectionView);
    // trees.wgsl lays the crown down along the light. The largest stretch
    // of (x,y,z) -> (x,y) - slide * z is the length of (slide.x, slide.y, 1).
    const divisor = Math.max(light[2], 0.2 * Math.hypot(...light)) || 1;
    this.stretch = Math.hypot(1, light[0] / divisor, light[1] / divisor);
  }

  /** A tree is four words. Copy them as integers to preserve its packed turn and tint. */
  append(bytes: Uint8Array, ranges: readonly [number, number][], share: number, reach: number, ox: number, oy: number, size: number): void {
    const f = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    const u = new Uint32Array(bytes.buffer, bytes.byteOffset, f.length);
    const scale = size / 4096;
    const radiusScale = reach * this.stretch;
    let out = this.count * 4;
    for (const [start, end] of ranges) {
      for (let i = start * 4; i < end * 4; i += 4) {
        // The same partition as treeIsOfOtherKind in trees.wgsl.
        if (share !== 0 && (Math.imul(u[i + 3]!, 0x9e3779b1) >>> 31) !== share - 1) continue;
        this.point[0] = ox + scale * f[i]!;
        this.point[1] = oy + scale * f[i + 1]!;
        if (!this.clip.isSphereVisible(this.point, (f[i + 2]! * radiusScale + 0.25) * scale)) continue;
        if (out === this.words.length) {
          const larger = new Uint32Array(this.words.length * 2);
          larger.set(this.words);
          this.words = larger;
        }
        this.words[out++] = u[i]!;
        this.words[out++] = u[i + 1]!;
        this.words[out++] = u[i + 2]!;
        this.words[out++] = u[i + 3]!;
      }
    }
    this.count = out / 4;
  }

  get instances(): Uint32Array<ArrayBuffer> {
    return this.words.subarray(0, this.count * 4);
  }
}
