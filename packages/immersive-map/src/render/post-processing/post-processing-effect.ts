// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * One effect of the post-processing (`PostProcessingSystem`), a port of the
 * Swift `PostProcessingEffect.swift`: FXAA, the glow, the clouds, the
 * weather, and whatever is added after them.
 *
 * To add an effect, write a type of `PostProcessingEffect` in `effects/`,
 * with its pipelines and its shaders beside it, and name it in
 * `PostProcessingSystem.standardEffects`. Nothing else of the renderer
 * changes: the frame's passes, the attachments and the other effects do not
 * know it.
 *
 * An effect holds the textures it draws into itself, makes them when a
 * frame first needs them, and lets them go in `releaseResources`.
 */

import type { ViewMode } from "../../camera/view-mode.ts";
import type { ImmersiveMapSettings } from "../../configuration/immersive-map-settings.ts";
import type { PresentationSettings } from "../../configuration/presentation-settings.ts";
import type { GlobeLightSettings } from "../../configuration/scene-settings.ts";
import type { PostProcessingAppState, PostProcessingSettings } from "../../configuration/view-settings.ts";
import type { GlobeUniform } from "../../globe/globe-uniform.ts";
import type { Mat4 } from "../../math/matrix.ts";
import type { Vec3 } from "../../math/vec.ts";
import type { FlatRenderState } from "../../presentation/resolved-presentation-state.ts";

/**
 * The post-processing's settings as the effects read them, the Swift
 * `PostProcessingSettings`: the style file's group with what the app alone
 * sets (the master switch and the weather).
 */
export type PostProcessingFrameSettings = PostProcessingSettings & PostProcessingAppState;

const resolved = new WeakMap<ImmersiveMapSettings, PostProcessingFrameSettings>();

/** The post-processing's settings of a map's settings, made once for each settings value. */
export function postProcessingFrameSettings(settings: ImmersiveMapSettings): PostProcessingFrameSettings {
  let value = resolved.get(settings);
  if (value === undefined) {
    value = Object.freeze({ ...settings.data.postProcessing, ...settings.appState.postProcessing });
    resolved.set(settings, value);
  }
  return value;
}

export interface PostProcessingEffect {
  /** Names the effect's passes in a GPU capture. */
  readonly name: string;

  /**
   * Whether the effect runs by these settings. The system asks only when
   * the post-processing as a whole is on (`PostProcessingAppState.isEnabled`).
   */
  isEnabled(settings: PostProcessingFrameSettings): boolean;

  /**
   * How much of the effect this camera sees, 1 when left out. At zero the
   * effect needs no world texture, no draw and no animation tick.
   */
  visibility?(scene: PostProcessingScene | undefined): number;

  /**
   * The effect's part of the frame, or `undefined` when it cannot draw in
   * it (a picture of its own still on its way): the frame then goes on
   * without it.
   */
  plan(frame: PostProcessingFrame): PostProcessingEffectPlan | undefined;

  /**
   * Lets go of the textures the effect holds: it is off, or the renderer
   * frees its memory.
   */
  releaseResources?(): void;

  /** A picture the effect draws with is on its way: a frame that waits for everything waits for it (an export). */
  readonly isLoading?: boolean;

  /** Lets go of everything for good: the renderer is gone. */
  destroy?(): void;
}

/**
 * What the effects tied to the camera read of a frame. The eye and the
 * matrix are the frame's own arrays, written again by the next frame: an
 * effect reads them while it plans and keeps none of them. The draws a
 * plan keeps hold neither the frame's context nor the scene's resources.
 */
export interface PostProcessingScene {
  readonly surface: ViewMode;
  readonly globe: GlobeUniform;
  readonly flat: FlatRenderState;
  /** The camera's eye in the world. Its origin is the point the camera looks at: on the front of the globe, one radius from its centre. */
  readonly eye: Vec3;
  /** The camera's projection-view, the CPU's (`FrameCameraMatrices.projectionView`). */
  readonly projectionView: Mat4;
  readonly light: GlobeLightSettings;
  /** The camera's zoom. */
  readonly zoom: number;
  /** The transition the globe's light fades out by, the one the tiles' light reads (`GlobeLight.resolve`). */
  readonly lightTransition: number;
  readonly presentation: PresentationSettings;
}

/**
 * The eye from the planet's centre, in planet radii, in the world's axes.
 * Used only while the surface is spherical.
 */
export function eyeInGlobeRadii(scene: PostProcessingScene): Vec3 {
  const radius = scene.globe.radius;
  return [scene.eye[0] / radius, scene.eye[1] / radius, scene.eye[2] / radius + 1];
}

/** One frame as an effect sees it. */
export interface PostProcessingFrame {
  /** The finished world, as the world pass drew it: the system's input. */
  readonly world: GPUTexture;
  /** The size of the frame's target and of `world`, in pixels. */
  readonly drawWidth: number;
  readonly drawHeight: number;
  /** The effects of the screen move in points at every display scale. */
  readonly pixelsPerPoint: number;
  readonly settings: PostProcessingFrameSettings;
  readonly scene: PostProcessingScene | undefined;
  readonly visibility: number;
}

/**
 * What can change between two draws of the same scene. An animated effect
 * reads its live controls here, even while the camera is still.
 */
export interface PostProcessingTick {
  /** The scene's clock, in seconds. */
  readonly time: number;
  readonly settings: PostProcessingFrameSettings;
}

/** Whether the settings ask for clouds at all. */
export function hasClouds(settings: PostProcessingFrameSettings): boolean {
  return settings.cloudsEnabled && Number.isFinite(settings.cloudCoverage) && settings.cloudCoverage > 0;
}

/** Whether the settings ask for rain or snow at all. */
export function hasPrecipitation(settings: PostProcessingFrameSettings): boolean {
  return settings.weather !== "clear" && Number.isFinite(settings.weatherIntensity) && settings.weatherIntensity > 0;
}

/**
 * Whether a kept scene can follow the change: the values a slider drives
 * (the clouds' coverage, the weather, its intensity and its wind) while the
 * same draws stay. Adding or removing a draw needs a new frame plan.
 */
export function canUpdateAnimation(current: PostProcessingFrameSettings, next: PostProcessingFrameSettings): boolean {
  if (!current.isEnabled || !(hasClouds(current) || hasPrecipitation(current))) return false;
  if (hasClouds(current) !== hasClouds(next) || hasPrecipitation(current) !== hasPrecipitation(next)) return false;
  const animated: ReadonlySet<string> = new Set(["cloudCoverage", "weather", "weatherIntensity", "weatherWind"]);
  const keys = new Set([...Object.keys(current), ...Object.keys(next)]) as Set<keyof PostProcessingFrameSettings>;
  for (const key of keys) {
    if (!animated.has(key) && current[key] !== next[key]) return false;
  }
  return true;
}

/**
 * Where a draw of the post-processing lands. A pipeline is built for one of
 * the two (`PostProcessingPipelineStates`), since the attachments differ.
 */
export type PostProcessingDestination =
  /** A texture of the post-processing's own, in a pass with no depth. */
  | "texture"
  /**
   * The frame's target or a picture kept for it, in a pass with the
   * overlay's depth, which the draw neither tests nor writes.
   */
  | "output";

/** What an effect does to a frame. */
export type PostProcessingEffectPlan =
  /**
   * The effect rewrites the picture: it reads the picture so far and writes
   * every pixel of the next one. The rewrites run in the order of the
   * effects, the first reading the world and the last writing the frame's
   * target. `draw` is called once, with the texture to read and the kind of
   * place it draws into.
   */
  | { readonly kind: "rewrite"; readonly draw: (source: GPUTexture, destination: PostProcessingDestination, pass: GPURenderPassEncoder) => void }
  /**
   * The effect adds something over the finished picture. It makes it of the
   * world as it came in, in `passes` of its own, each into a texture it
   * owns, and `draw` blends the result over the frame's target after the
   * last rewrite (a pipeline for the `output` destination).
   */
  | { readonly kind: "addition"; readonly passes: readonly PostProcessingPass[]; readonly draw: (pass: GPURenderPassEncoder) => void }
  /**
   * An addition that moves even while the world stands still. These draws
   * run after all static additions, so that only the animation needs a new
   * time and its background can be kept.
   */
  | { readonly kind: "animation"; readonly draw: (tick: PostProcessingTick, pass: GPURenderPassEncoder) => void };

/**
 * A render pass of the post-processing between the world pass and the
 * overlay pass. It writes every texel of its target.
 */
export interface PostProcessingPass {
  /** Names the pass in a GPU capture. */
  readonly label: string;
  readonly target: GPUTexture;
  /** `texture` when left out. A kept composite uses the output pipelines, which expect the overlay's depth. */
  readonly destination?: PostProcessingDestination;
  readonly draw: (pass: GPURenderPassEncoder) => void;
}
