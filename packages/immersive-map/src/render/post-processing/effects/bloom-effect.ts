// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The glow around the bright parts of the world
 * (`PostProcessingSettings.bloomEnabled`), a port of the Swift
 * `BloomEffect`: an addition. It is made of the world as it came in, in
 * five passes over small textures of its own (`BloomPipeline`), and added
 * over the finished picture.
 */

import type { PostProcessingEffect, PostProcessingEffectPlan, PostProcessingFrame, PostProcessingFrameSettings } from "../post-processing-effect.ts";
import type { PostProcessingBuild } from "../post-processing-pipeline-states.ts";
import { BloomPipeline, type BloomTextures } from "./bloom-pipeline.ts";

export class BloomEffect implements PostProcessingEffect {
  readonly name = "Bloom";
  /** Made when a map first turns the glow on, and kept: a map that never does pays nothing for it. */
  private pipeline: BloomPipeline | undefined;
  /** Held only while the glow is on. */
  private textures: BloomTextures | undefined;

  constructor(private readonly build: PostProcessingBuild) {}

  isEnabled(settings: PostProcessingFrameSettings): boolean {
    // A glow of no intensity adds nothing, so its passes are not run.
    return settings.bloomEnabled && settings.bloomIntensity > 0;
  }

  plan(frame: PostProcessingFrame): PostProcessingEffectPlan {
    const pipeline = (this.pipeline ??= new BloomPipeline(this.build));
    pipeline.apply(frame.settings);
    // The world is another texture after a resize: the passes read it, and the textures follow its size.
    if (this.textures?.world !== frame.world) {
      this.releaseResources();
      this.textures = pipeline.makeTextures(frame.world);
    }
    const textures = this.textures;
    return {
      kind: "addition",
      passes: textures.steps.map((step) => ({ label: step.label, target: step.target, draw: (pass: GPURenderPassEncoder) => pipeline.draw(step, pass) })),
      draw: (pass) => pipeline.drawAdd(textures, pass),
    };
  }

  releaseResources(): void {
    for (const texture of this.textures?.textures ?? []) texture.destroy();
    this.textures = undefined;
  }

  destroy(): void {
    this.releaseResources();
    this.pipeline?.destroy();
    this.pipeline = undefined;
  }
}
