// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * FXAA over the picture (`PostProcessingSettings.fxaaEnabled`), a port of
 * the Swift `FXAAEffect`: a rewrite of one draw that holds no texture of
 * its own.
 */

import type { PostProcessingEffect, PostProcessingEffectPlan, PostProcessingFrameSettings } from "../post-processing-effect.ts";
import type { PostProcessingBuild } from "../post-processing-pipeline-states.ts";
import { FXAAPipeline } from "./fxaa-pipeline.ts";

export class FXAAEffect implements PostProcessingEffect {
  readonly name = "FXAA";
  /** Made when a map first turns FXAA on, and kept: a map that never does pays nothing for it. */
  private pipeline: FXAAPipeline | undefined;

  constructor(private readonly build: PostProcessingBuild) {}

  isEnabled(settings: PostProcessingFrameSettings): boolean {
    return settings.fxaaEnabled;
  }

  plan(): PostProcessingEffectPlan {
    const pipeline = (this.pipeline ??= new FXAAPipeline(this.build));
    return { kind: "rewrite", draw: (source, destination, pass) => pipeline.draw(source, destination, pass) };
  }
}
