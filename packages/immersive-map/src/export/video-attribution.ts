// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { ImmersiveMapAttribution } from "../configuration/attribution.ts";
import type { ImmersiveMapSettings } from "../configuration/immersive-map-settings.ts";
import { AttributionBadgeLayoutMath as layout } from "../ui/attribution/attribution-badge-layout-math.ts";

const insets = { top: 0, left: 0, bottom: 0, right: 0 };

/** The page's DOM badge cannot accompany a file. Fit all applicable credits into the frame. */
export function drawVideoAttribution(context: OffscreenCanvasRenderingContext2D, settings: ImmersiveMapSettings, zoom: number, scale: number): void {
  const credits = ImmersiveMapAttribution.creditsAtZoom(settings.resolvedAttribution, zoom);
  if (credits.length === 0) return;
  const text = credits.map((credit) => credit.text).join(layout.creditSeparator);
  const { position, size, margin } = settings.attribution;
  const metrics = layout.metrics(size);
  const bounds = { x: 0, y: 0, width: context.canvas.width / scale, height: context.canvas.height / scale };
  const inset = Math.min(Math.max(0, margin), Math.min(bounds.width, bounds.height) / 4);
  context.save();
  context.scale(scale, scale);
  context.font = `600 ${metrics.fontSize}px system-ui, sans-serif`;
  const textSize = { width: context.measureText(text).width, height: metrics.fontSize };
  const badge = layout.badgeSize(textSize, metrics, layout.availableWidth(bounds, insets, inset));
  const rect = layout.badgeFrame(badge, position, bounds, insets, inset, false);
  context.fillStyle = "rgba(0,0,0,0.68)";
  context.fillRect(rect.x, rect.y, rect.width, rect.height);
  context.fillStyle = "white";
  context.textBaseline = "middle";
  context.textAlign = "center";
  context.fillText(text, rect.x + rect.width / 2, rect.y + rect.height / 2, rect.width - 2 * metrics.horizontalInset);
  context.restore();
}
