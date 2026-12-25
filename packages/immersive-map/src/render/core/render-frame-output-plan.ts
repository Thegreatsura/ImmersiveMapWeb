// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * Where the world pass writes its colour, a port of the Swift
 * `RenderFrameOutputPlan` and `RenderFrameOutputPlanner`: straight into the
 * drawable, or into the post-processing input that the overlay pass then
 * begins by reading into the drawable, through FXAA, with the glow added, or both.
 * Multisampling resolves into whichever it is.
 */
export interface RenderFrameOutputPlan {
  readonly worldColorDestination: "drawable" | "postProcessingInput";
  readonly usesMultisampleResolve: boolean;
  /** The overlay pass begins with the post-processing layer, and runs for it in a frame with no overlay. */
  readonly includesPostProcessingPass: boolean;
  /** FXAA carries the world into the drawable. Without it, in a frame with the glow, the glow's own draw does. */
  readonly appliesFXAA: boolean;
  /** The glow's passes run between the world and the overlay pass, which adds their result. */
  readonly includesBloomPasses: boolean;
}

/** The frame's output for the settings as they are this frame: nothing of an earlier plan is kept. */
export function planRenderFrameOutput(fxaaEnabled: boolean, bloomEnabled: boolean, renderSampleCount: number): RenderFrameOutputPlan {
  const postProcesses = fxaaEnabled || bloomEnabled;
  return {
    worldColorDestination: postProcesses ? "postProcessingInput" : "drawable",
    usesMultisampleResolve: renderSampleCount > 1,
    includesPostProcessingPass: postProcesses,
    appliesFXAA: fxaaEnabled,
    includesBloomPasses: bloomEnabled,
  };
}
