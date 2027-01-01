// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { labelCountThroughZoom, type TileTextLabels } from "./tile-text-labels.ts";

/**
 * How many of a tile's labels the working set takes at a camera zoom (the
 * Swift `LabelZoomHead`). The deepest tile serves every zoom past its own,
 * so it holds the labels of all of them: the places a street shows at 15 and
 * the house numbers that wait for 17. They are ordered by the zoom they show
 * from, and the set takes the head the camera has reached or is about to, so
 * a change of the tiles packs the labels of this zoom and not of the ones
 * below it.
 *
 * The labels of a zoom the camera has reached are always in the head: it is
 * found anew every frame, for a zoom ahead of the camera's.
 */
export const LabelZoomHead = {
  /** How far ahead of the camera, in zooms, a label joins the set. */
  joiningLead: 0.5,
  /**
   * How far ahead of the camera a label already in the set may be and stay,
   * so a camera resting on a limit does not repack the set every frame.
   */
  leavingLead: 0.75,

  /**
   * The labels to take of `labels`, counted from the first. `heldCount` is
   * how many of them the set holds already, 0 for a tile new to it. A label
   * still on screen stays until it has faded out, and the labels before it
   * with it: `hasLitLabels` tells of a range of the tile's own indices, end
   * exclusive.
   */
  count(labels: Pick<TileTextLabels, "minCameraZoom">, cameraZoom: number, heldCount: number, hasLitLabels: (start: number, end: number) => boolean): number {
    const joining = labelCountThroughZoom(labels, cameraZoom + LabelZoomHead.joiningLead);
    if (heldCount <= joining) return joining;
    const staying = Math.min(heldCount, labelCountThroughZoom(labels, cameraZoom + LabelZoomHead.leavingLead));
    return staying < heldCount && hasLitLabels(staying, heldCount) ? heldCount : staying;
  },
} as const;
