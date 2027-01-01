// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import type { Mat4 } from "../../math/matrix.ts";
import type { RoadLabelsMeta } from "../../tile/store/prepared-labels.ts";

/** A box in a tile's uv: the lowest u and v, then the highest, v from the north edge. */
export type LabelUVBounds = readonly [minU: number, minV: number, maxU: number, maxV: number];

/** The uv box of a tile and of its named roads' paths: a road runs past the tile's edge and its name with it. */
export function labelUVBounds(road: Pick<RoadLabelsMeta, "pathInputs">): LabelUVBounds {
  let minU = 0;
  let minV = 0;
  let maxU = 1;
  let maxV = 1;
  for (const [u, v] of road.pathInputs) {
    minU = Math.min(minU, u);
    minV = Math.min(minV, v);
    maxU = Math.max(maxU, u);
    maxV = Math.max(maxV, v);
  }
  return [minU, minV, maxU, maxV];
}

/**
 * Which tiles of the flat map can show a label at all (the Swift
 * `LabelTileReach`): a label deeper than the labels' reach
 * (`LabelDistanceRules.scale`) is hidden, so a tile that lies past it whole
 * has nothing to offer, and a tilted camera brings several such tiles into
 * view at once. They are left out of the working set before it is packed.
 *
 * A tile is measured by its nearest possible label: the box of its labels'
 * points, from the lowest ground to the highest roof. A point up on a roof
 * is nearer to a tilted camera than the ground under it, so the ground alone
 * would leave out a tower whose name is in reach.
 */
export class LabelTileReach {
  /**
   * A tile joins the set a little before its nearest point is in reach and
   * leaves it a little after, so a camera resting on the limit does not
   * repack the set every frame.
   */
  static readonly joiningShare = 1.05;
  static readonly leavingShare = 1.15;

  constructor(
    /** The CPU's projection-view, column-major. */
    readonly projectionView: Mat4,
    /** The clip-space w past which a label is hidden. */
    readonly maximumDepth: number,
  ) {}

  /**
   * The least clip-space w of a tile's labels. `origin` is the tile's corner
   * and size in the flat render world, `uvBounds` the box of the labels'
   * points, `lowest` and `highest` the world heights they can draw at. The
   * depth is linear in the position, so each axis gives its nearer end.
   */
  nearestDepth(origin: readonly [x: number, y: number, size: number], uvBounds: LabelUVBounds, lowest: number, highest: number): number {
    const m = this.projectionView;
    const [x, y, size] = origin;
    const [minU, minV, maxU, maxV] = uvBounds;
    const nearer = (slope: number, lower: number, upper: number): number => Math.min(slope * lower, slope * upper);
    return nearer(m[3]!, x + minU * size, x + maxU * size) + nearer(m[7]!, y + (1 - maxV) * size, y + (1 - minV) * size) + nearer(m[11]!, lowest, highest) + m[15]!;
  }

  /**
   * Whether the set takes a tile. One already in it that still shows a label
   * stays until the label has faded out, or it would vanish at once.
   */
  keeps(nearestDepth: number, isInSet: boolean, hasLitLabels: () => boolean): boolean {
    if (nearestDepth <= this.maximumDepth * (isInSet ? LabelTileReach.leavingShare : LabelTileReach.joiningShare)) return true;
    return isInSet && hasLitLabels();
  }
}
