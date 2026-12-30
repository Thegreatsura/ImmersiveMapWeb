// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The post-processing, a port of the Swift `PostProcessingSystem`: what is
 * done to the finished world before the overlay (the labels, the tile grid,
 * the pins) is drawn over it.
 *
 * The frame draws the world, and then this system carries it through its
 * effects into the frame's target:
 *
 *     world pass -> input -> [effects] -> frame's target -> overlay
 *
 * The renderer calls `plan` for each new scene. When only an effect moves,
 * it calls the plan's `drawOutput` again with the new scene time. The plan
 * (`PostProcessingFramePlan`) has three parts:
 * - the way in is `input`, the texture the world pass draws into in place
 *   of the frame's target,
 * - the way out is `drawOutput`, the draws that write the frame's target,
 *   the first of the overlay pass,
 * - between the two are `passes`, the system's own render passes.
 *
 * The call returns `undefined` when the system is off: the master switch is
 * off (`PostProcessingAppState.isEnabled`) or no effect is on. The world
 * pass then draws straight into the frame's target, and the system holds no
 * texture and runs no pass.
 *
 * A canvas hands out a new texture every frame and none of them can be
 * read or kept, so everything a later tick draws again is a texture of the
 * system's own: the input, the background and the overlay.
 *
 * Boundary: this folder owns everything of the post-processing, the
 * effects (`effects/`), their pipelines and shaders, and every texture they
 * draw into. Nothing outside names an effect: `FrameEngine` turns the plan
 * into passes and holds no texture of it. An effect knows nothing of the
 * frame's passes or of another effect. The effects of the engine are
 * listed in `standardEffects`, and that list is the one place a new effect
 * is added (`PostProcessingEffect`).
 */

import { BloomEffect } from "./effects/bloom-effect.ts";
import { CloudEffect } from "./effects/cloud-effect.ts";
import { FXAAEffect } from "./effects/fxaa-effect.ts";
import { WeatherEffect } from "./effects/weather-effect.ts";
import type {
  PostProcessingDestination,
  PostProcessingEffect,
  PostProcessingFrame,
  PostProcessingFrameSettings,
  PostProcessingPass,
  PostProcessingScene,
  PostProcessingTick,
} from "./post-processing-effect.ts";
import { type PostProcessingBuild, PostProcessingCarryPipeline } from "./post-processing-pipeline-states.ts";

/**
 * What can stand still while the effects move. An export or a moving
 * camera takes the direct path through the overlay pass (`none`).
 */
export type PostProcessingCache = "none" | "world" | "worldAndOverlay";

/** What the system needs of a frame to plan it. */
export interface PostProcessingPlanInput {
  readonly settings: PostProcessingFrameSettings;
  /** The size of the frame's target, in pixels. */
  readonly drawWidth: number;
  readonly drawHeight: number;
  /** 1 when left out. */
  readonly pixelsPerPoint?: number;
  readonly scene?: PostProcessingScene | undefined;
  /** `none` when left out. */
  readonly cache?: PostProcessingCache;
}

/**
 * The post-processing of one frame, as the frame's passes take it
 * (`FrameEngine`): the way in, the passes between, the way out.
 */
export interface PostProcessingFramePlan {
  /** The way in: the world pass draws the finished world into it, in place of the frame's target. */
  readonly input: GPUTexture;
  /** The render passes between the world pass and the overlay pass, in the order they run. */
  readonly passes: readonly PostProcessingPass[];
  /** Keeps the render loop awake while an effect moves on its own. */
  readonly isAnimated: boolean;
  /** Whether `drawOutput` alone, at a later time, draws this scene again: everything it reads is kept. */
  readonly canReplay: boolean;
  /** If present, the overlay's layers are drawn here, on transparent black, before `drawOutput` is called. */
  readonly overlay: GPUTexture | undefined;
  /**
   * The way out: draws the processed picture into the frame's target,
   * every pixel of it, as the first draws of the overlay pass.
   */
  readonly drawOutput: (tick: PostProcessingTick, pass: GPURenderPassEncoder) => void;
}

type Rewrite = { readonly name: string; readonly draw: (source: GPUTexture, destination: PostProcessingDestination, pass: GPURenderPassEncoder) => void };

export class PostProcessingSystem {
  /** The finished world, held only while the system is on. */
  private inputTexture: GPUTexture | undefined;
  /**
   * What one rewrite draws and the next reads, held only in a frame with
   * more than one rewrite: one texture for two rewrites, two to draw by
   * turns for more.
   */
  private intermediateTextures: GPUTexture[] = [];
  /**
   * Only needed if an animated effect shares a frame with static effects.
   * Otherwise the input itself is the background of the animation.
   */
  private backgroundTexture: GPUTexture | undefined;
  /**
   * The layers above a moving effect, drawn once on transparent black when
   * the scene comes to rest. A frame with no overlay needs none.
   */
  private overlayTexture: GPUTexture | undefined;

  constructor(
    private readonly device: GPUDevice,
    /** The format of the frame's target, which the input and the textures between the rewrites share. */
    private readonly colorFormat: GPUTextureFormat,
    private readonly effects: readonly PostProcessingEffect[],
    private readonly carryPipeline: Pick<PostProcessingCarryPipeline, "draw">,
  ) {}

  /** The system of a renderer, with the engine's effects. `onLoaded` asks the map for a frame when a picture an effect waits for lands. */
  static standard(build: PostProcessingBuild, onLoaded: () => void): PostProcessingSystem {
    return new PostProcessingSystem(build.device, build.colorFormat, PostProcessingSystem.standardEffects(build, onLoaded), new PostProcessingCarryPipeline(build));
  }

  /**
   * The engine's effects, in the order they run. A new effect is added
   * here, and nowhere else outside its own files.
   */
  static standardEffects(build: PostProcessingBuild, onLoaded: () => void): PostProcessingEffect[] {
    return [new FXAAEffect(build), new BloomEffect(build), new CloudEffect(build, onLoaded), new WeatherEffect(build)];
  }

  /** A picture an effect draws with is on its way (the clouds' cover). */
  get isLoading(): boolean {
    return this.effects.some((effect) => effect.isLoading === true);
  }

  /** The post-processing of one frame, or `undefined` when it is off, see the file's comment. */
  plan(frameInput: PostProcessingPlanInput): PostProcessingFramePlan | undefined {
    const { settings, drawWidth, drawHeight, scene } = frameInput;
    const pixelsPerPoint = frameInput.pixelsPerPoint ?? 1;
    const cache = frameInput.cache ?? "none";
    const enabledEffects: { effect: PostProcessingEffect; visibility: number }[] = [];
    for (const effect of this.effects) {
      if (!settings.isEnabled || !effect.isEnabled(settings)) {
        effect.releaseResources?.();
        continue;
      }
      // Crossing a zoom threshold can hide an effect for a while. It
      // keeps what it has loaded, and its draws and its animation are skipped.
      const visibility = effect.visibility?.(scene) ?? 1;
      if (visibility > 0) enabledEffects.push({ effect, visibility });
    }
    const input = enabledEffects.length > 0 ? this.ensureInputTexture(drawWidth, drawHeight) : undefined;
    if (input === undefined) {
      this.releaseTextures();
      return undefined;
    }

    let rewrites: Rewrite[] = [];
    const additions: ((pass: GPURenderPassEncoder) => void)[] = [];
    const animations: ((tick: PostProcessingTick, pass: GPURenderPassEncoder) => void)[] = [];
    // The additions are made of the world as it came in, so their passes
    // come first, before anything is rewritten.
    const passes: PostProcessingPass[] = [];
    for (const { effect, visibility } of enabledEffects) {
      const frame: PostProcessingFrame = { world: input, drawWidth, drawHeight, pixelsPerPoint, settings, scene, visibility };
      const plan = effect.plan(frame);
      switch (plan?.kind) {
        case "rewrite":
          rewrites.push({ name: effect.name, draw: plan.draw });
          break;
        case "addition":
          passes.push(...plan.passes);
          additions.push(plan.draw);
          break;
        case "animation":
          animations.push(plan.draw);
          break;
        case undefined:
          effect.releaseResources?.();
          break;
      }
    }
    if (rewrites.length === 0 && additions.length === 0 && animations.length === 0) {
      this.releaseTextures();
      return undefined;
    }

    // Every rewrite but the last draws into a texture the next reads. The
    // last one writes the frame's target.
    let source = input;
    this.ensureIntermediateTextures(Math.min(Math.max(rewrites.length - 1, 0), 2), input);
    rewrites.slice(0, -1).forEach((rewrite, index) => {
      const target = this.intermediateTextures[index % this.intermediateTextures.length]!;
      const from = source;
      passes.push({ label: rewrite.name, target, draw: (pass) => rewrite.draw(from, "texture", pass) });
      source = target;
    });
    rewrites = rewrites.slice(-1);

    const lastRewrite = rewrites[0]?.draw;
    const carryPipeline = this.carryPipeline;
    const backgroundSource = source;
    const drawBackground = (pass: GPURenderPassEncoder): void => {
      if (lastRewrite) {
        lastRewrite(backgroundSource, "output", pass);
      } else {
        // No effect rewrites the picture, and the world still has to reach
        // the frame's target for the additions to lie on.
        carryPipeline.draw(pass, backgroundSource);
      }
      for (const addition of additions) addition(pass);
    };

    const isAnimated = animations.length > 0;
    this.overlayTexture = this.held(this.overlayTexture, isAnimated && cache === "worldAndOverlay", input, "post-processing overlay");
    const canReplay = isAnimated && cache !== "none";
    // Keeps the last rewrite and the additions out of the ticks that
    // follow: they are drawn once into the background.
    this.backgroundTexture = this.held(this.backgroundTexture, canReplay && (lastRewrite !== undefined || additions.length > 0), input, "post-processing background");
    const background = this.backgroundTexture;
    const overlay = this.overlayTexture;
    if (background) passes.push({ label: "Static effects", target: background, destination: "output", draw: drawBackground });
    return {
      input,
      passes,
      isAnimated,
      canReplay,
      overlay,
      drawOutput: (tick, pass) => {
        if (background) carryPipeline.draw(pass, background);
        else drawBackground(pass);
        for (const animation of animations) animation(tick, pass);
        if (overlay) carryPipeline.draw(pass, overlay, true);
      },
    };
  }

  /**
   * Lets go of every texture of the post-processing, the effects' own
   * included: the renderer frees its memory. The next frame that needs
   * them makes them again. A plan made before is not to be drawn again.
   */
  releaseResources(): void {
    this.releaseTextures();
    for (const effect of this.effects) effect.releaseResources?.();
  }

  /** For good: the renderer is gone. */
  destroy(): void {
    this.releaseResources();
    for (const effect of this.effects) effect.destroy?.();
  }

  private releaseTextures(): void {
    this.inputTexture?.destroy();
    this.inputTexture = undefined;
    for (const texture of this.intermediateTextures) texture.destroy();
    this.intermediateTextures = [];
    this.backgroundTexture?.destroy();
    this.backgroundTexture = undefined;
    this.overlayTexture?.destroy();
    this.overlayTexture = undefined;
  }

  /** `current` kept when it is wanted and fits `input`, made anew when it is wanted and does not, let go when it is not wanted. */
  private held(current: GPUTexture | undefined, wanted: boolean, input: GPUTexture, label: string): GPUTexture | undefined {
    if (wanted && current && current.width === input.width && current.height === input.height) return current;
    current?.destroy();
    return wanted ? this.makeTexture(input.width, input.height, label) : undefined;
  }

  private ensureInputTexture(drawWidth: number, drawHeight: number): GPUTexture | undefined {
    const width = Math.floor(drawWidth);
    const height = Math.floor(drawHeight);
    if (!(width > 0 && height > 0)) return undefined;
    const current = this.inputTexture;
    if (current && current.width === width && current.height === height) return current;
    current?.destroy();
    this.inputTexture = this.makeTexture(width, height, "post-processing input");
    return this.inputTexture;
  }

  private ensureIntermediateTextures(count: number, input: GPUTexture): void {
    const fits = this.intermediateTextures.length === count && this.intermediateTextures.every((texture) => texture.width === input.width && texture.height === input.height);
    if (fits) return;
    for (const texture of this.intermediateTextures) texture.destroy();
    this.intermediateTextures = Array.from({ length: count }, (_, index) => this.makeTexture(input.width, input.height, `post-processing intermediate ${index}`));
  }

  /** Written by one pass and read by the next. */
  private makeTexture(width: number, height: number, label: string): GPUTexture {
    return this.device.createTexture({ label, size: [width, height], format: this.colorFormat, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  }
}
