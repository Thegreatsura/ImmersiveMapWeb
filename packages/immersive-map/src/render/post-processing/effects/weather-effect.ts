// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The rain and the snow over the flat map (`ImmersiveMapSettings.weather`),
 * a port of the Swift `WeatherEffect`: an animation of a sky tint and a
 * field of drops or flakes. The camera moves the field once for each new
 * view. On kept frames only the scene's clock advances it.
 */

import { hasPrecipitation, type PostProcessingEffect, type PostProcessingEffectPlan, type PostProcessingFrame, type PostProcessingFrameSettings, type PostProcessingScene } from "../post-processing-effect.ts";
import type { PostProcessingBuild } from "../post-processing-pipeline-states.ts";
import { WeatherPipeline } from "./weather-pipeline.ts";
import {
  ParticleMotion,
  weatherField,
  weatherIntensity,
  weatherParticleCount,
  weatherProjection,
  weatherSize,
  WeatherUniformLayout,
  weatherVisibility,
  weatherWind,
  writeWeatherUniform,
} from "./weather-projection.ts";

export class WeatherEffect implements PostProcessingEffect {
  readonly name = "Weather";
  /** Made when a map first has weather, and kept: a map that never does pays nothing for it. */
  private pipeline: WeatherPipeline | undefined;
  private readonly motion = new ParticleMotion();
  /** The uniform of the plan made last: only that plan is ever drawn. */
  private readonly values = new Float32Array(WeatherUniformLayout.byteLength / 4);

  constructor(private readonly build: PostProcessingBuild) {}

  isEnabled(settings: PostProcessingFrameSettings): boolean {
    return hasPrecipitation(settings);
  }

  visibility(scene: PostProcessingScene | undefined): number {
    return weatherVisibility(scene);
  }

  plan(frame: PostProcessingFrame): PostProcessingEffectPlan {
    const { visibility } = frame;
    const { size, pixelsPerPoint } = weatherSize(frame.drawWidth, frame.drawHeight, frame.pixelsPerPoint);
    const field = weatherField(size);
    const offset = this.motion.offset(frame.scene, size, field);
    const projection = weatherProjection(frame.scene, size, field, offset);
    const pipeline = (this.pipeline ??= new WeatherPipeline(this.build));
    const values = this.values;
    return {
      kind: "animation",
      draw: (tick, pass) => {
        const intensity = weatherIntensity(tick.settings);
        const snow = tick.settings.weather === "snow";
        writeWeatherUniform(values, projection, size, pixelsPerPoint, { time: tick.time, snow, intensity, wind: weatherWind(tick.settings), visibility });
        pipeline.draw(values, weatherParticleCount(field, intensity, snow), pass);
      },
    };
  }

  releaseResources(): void {
    this.motion.reset();
  }

  destroy(): void {
    this.pipeline?.destroy();
    this.pipeline = undefined;
  }
}
