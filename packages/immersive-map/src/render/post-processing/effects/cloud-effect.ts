// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The clouds drifting over the globe (`PostProcessingSettings.cloudsEnabled`),
 * a port of the Swift `CloudEffect`: an animation. Only the drift and the
 * coverage change on a kept frame.
 *
 * The cover (`CloudMask`) is fetched when a frame first needs it, and the
 * frame it lands in is asked for: until then the frame goes on without
 * clouds. Nothing here is made until then, so a map that never shows
 * clouds pays nothing for them.
 */

import { hasClouds, type PostProcessingEffect, type PostProcessingEffectPlan, type PostProcessingFrame, type PostProcessingFrameSettings, type PostProcessingScene } from "../post-processing-effect.ts";
import type { PostProcessingBuild } from "../post-processing-pipeline-states.ts";
import { bundledCloudMaskURL, CloudMask } from "./cloud-mask.ts";
import { type CloudCover, CloudPipeline } from "./cloud-pipeline.ts";
import { CloudUniformLayout, cloudVisibility, writeCloudDrift, writeCloudProjection } from "./cloud-projection.ts";

export class CloudEffect implements PostProcessingEffect {
  readonly name = "Clouds";
  private pipeline: CloudPipeline | undefined;
  private cover: CloudCover | undefined;
  /** The cover is on its way. */
  private loading = false;
  /** The cover could not be loaded: it is not asked for again. */
  private failed = false;
  private destroyed = false;
  /** The uniform of the plan made last: only that plan is ever drawn. */
  private readonly values = new Float32Array(CloudUniformLayout.byteLength / 4);

  /** `onLoaded` asks the map for a frame when the cover lands. */
  constructor(
    private readonly build: PostProcessingBuild,
    private readonly onLoaded: () => void,
    private readonly maskURL: string = bundledCloudMaskURL,
  ) {}

  isEnabled(settings: PostProcessingFrameSettings): boolean {
    return hasClouds(settings);
  }

  visibility(scene: PostProcessingScene | undefined): number {
    return cloudVisibility(scene);
  }

  get isLoading(): boolean {
    return this.loading;
  }

  plan(frame: PostProcessingFrame): PostProcessingEffectPlan | undefined {
    const { scene } = frame;
    if (scene === undefined || this.destroyed) return undefined;
    if (this.cover === undefined) this.loadCover();
    const cover = this.cover;
    if (cover === undefined) return undefined;
    const values = this.values;
    if (!writeCloudProjection(values, scene, frame.visibility)) return undefined;
    const pipeline = (this.pipeline ??= new CloudPipeline(this.build));
    return {
      kind: "animation",
      draw: (tick, pass) => {
        writeCloudDrift(values, tick.time, tick.settings.cloudCoverage);
        pipeline.draw(values, cover, pass);
      },
    };
  }

  /** The cover goes, and comes back with the clouds. One on its way still lands, and goes with the next frame that has no use for it. */
  releaseResources(): void {
    this.cover?.texture.destroy();
    this.cover = undefined;
  }

  destroy(): void {
    this.destroyed = true;
    this.releaseResources();
    this.pipeline?.destroy();
    this.pipeline = undefined;
  }

  /** Fetches the cover once. What cannot be loaded says why, and the map goes on without clouds. */
  private loadCover(): void {
    if (this.loading || this.failed) return;
    this.loading = true;
    void (async () => {
      try {
        const response = await fetch(this.maskURL);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const mask = CloudMask.read(new Uint8Array(await response.arrayBuffer()));
        if (mask === undefined) throw new Error("the file is not a cloud cover this engine reads");
        this.loading = false;
        if (this.destroyed) return;
        this.pipeline ??= new CloudPipeline(this.build);
        this.cover = this.pipeline.makeCover(mask);
        this.onLoaded();
      } catch (error) {
        this.loading = false;
        this.failed = true;
        if (!this.destroyed) console.error(`ImmersiveMap could not load the cover of its clouds ${this.maskURL}: ${String(error)}`);
      }
    })();
  }
}
