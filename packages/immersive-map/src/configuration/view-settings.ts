// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The groups of the settings about the map's view rather than what it
// draws: the render loop, the reuse of a dismantled map, the controls over
// the map, the debug panel and the post-processing passes.

import type { Rgb } from "./color.ts";

export interface RenderLoopSettings {
  /** Whether a frame is drawn on every display refresh, whatever changed. Off in the day's file: the map draws on demand. */
  readonly forceContinuousRendering: boolean;
  /**
   * Requested frame rate while the map is interacting or animating, and
   * whenever `forceContinuousRendering` keeps the loop running. 60 in the
   * day's file. Displays that cannot reach the requested rate clamp to their
   * own maximum, and the browser may cap the effective rate below this
   * value (a background tab, a power saver).
   */
  readonly interactionFramesPerSecond: number;
  /** Exact low-power cadence for label fade animations. It gets no high-refresh headroom. 30 in the day's file. */
  readonly labelFadeFramesPerSecond: number;
}

/**
 * Reuse of dismantled map views. When a screen with a map goes away, its
 * renderer (GPU tile cache, text atlases) is parked for `parkedTimeToLive`
 * seconds instead of being destroyed, and the next map adopts it warm. New
 * settings are reconciled on adoption through the regular settings-apply
 * path, so adopting with a different configuration is safe. An adopted map
 * keeps its previous camera unless the new map provides an explicit camera
 * position or an attached camera controller.
 */
export interface ViewReuseSettings {
  /** On in the day's file. */
  readonly isEnabled: boolean;
  /** How long a dismantled map waits for a new one to adopt it, in seconds. 30 in the day's file. */
  readonly parkedTimeToLive: number;
}

/**
 * What is drawn over the map for the person at it to work it by: the debug
 * panel (`DebugSettings.enableDebugPanel`), the camera's on-screen controls
 * and the control zones at the screen's edges (`CameraSettings.controlZones`).
 */
export interface ControlsSettings {
  /**
   * Whether every control is hidden at once, for a clean frame: a
   * screenshot, a recording, a look at the map alone. Each control keeps its
   * configuration and the debug panel the values dragged in it, so showing
   * them again brings them back as they were, and the renderer is not
   * rebuilt either way. The hidden debug panel costs the frame nothing. The
   * attribution stays: the map data's license requires it on screen
   * (`AttributionSettings`). False in the day's file.
   */
  readonly isHidden: boolean;
}

export interface DebugSettings {
  /** Whether the debug panel is drawn over the map. Off in the day's file. A change recreates the renderer, which instruments the tiles for it. */
  readonly enableDebugPanel: boolean;
  /**
   * Whether the debug panel shows the zoom badge in the map's top trailing
   * corner: the camera's zoom and the planning zoom, large, to read at a
   * glance while a gesture is under way. On in the day's file, shown only with the
   * panel.
   */
  readonly showsZoomBadge: boolean;
  readonly coordinateScale: number;
  readonly diagnosticsScale: number;
  readonly leftPadding: number;
  readonly topPadding: number;
  readonly sectionSpacing: number;
  readonly textColor: Rgb;
}

export interface PostProcessingSettings {
  /**
   * FXAA over the finished frame, off in the day's file and the night's: the engine renders at one
   * sample per pixel with the ground lines antialiased analytically in the
   * tile shaders, and FXAA is the optional extra smoothing of geometry
   * silhouettes (building edges most visibly), at the price of one
   * fullscreen pass.
   */
  readonly fxaaEnabled: boolean;
  /**
   * Multisampling of the world pass: 1 (as in the day's file) renders one sample per
   * pixel, 4 is MSAA 4x. The device decides what it can do. A count it does
   * not support falls back to the largest one under it that it does. Unlike
   * FXAA this is not a pass over the finished frame but four depth and
   * colour samples per pixel of the whole world pass, which cleans geometry
   * silhouettes (buildings, models) while the tile shaders still run once
   * per pixel. The frame costs more in memory bandwidth and the overlay
   * (labels, pins) takes its own pass over the resolved image. Every
   * pipeline state depends on it, so changing it recreates the renderer.
   */
  readonly multisampleCount: number;
  /**
   * A glow around the bright parts of the world: lit windows, lamps,
   * illuminated spires. Off in the day's file and the night's. The pixels
   * brighter than `bloomThreshold` are blurred at a quarter, an eighth and a
   * sixteenth of the frame and added back over the world, under the labels,
   * which stay sharp. It costs five passes over those small pictures and one
   * over the whole frame, which FXAA shares when both are on.
   */
  readonly bloomEnabled: boolean;
  /**
   * How bright a pixel must be to glow, by its brightest channel, 0 to 1:
   * nothing glows at the threshold, and a pixel of full brightness glows
   * with its whole colour. Lower it and more of the map glows, the pale
   * roads and roofs of a day included.
   */
  readonly bloomThreshold: number;
  /** How much of the glow is added to the frame: 0 adds none, 1 the blurred brightness as it is. */
  readonly bloomIntensity: number;
  /**
   * How far the glow spreads, 0 to 1: the share of each wider blur in the
   * mix with the narrower one under it. 0 keeps a tight halo around each
   * light, 1 only the widest haze.
   */
  readonly bloomScatter: number;
  /**
   * Clouds drifting over the globe, from the archived NASA Blue Marble
   * composite (not the weather of today). Off in the day's file and the
   * night's. They lie over the finished world and under the labels and the
   * pins, and fade out as the camera nears the surface and before the globe
   * unrolls into the plane. While they show, the map keeps drawing at the
   * label fades' frame rate (`RenderLoopSettings.labelFadeFramesPerSecond`):
   * over a map at rest each of those frames is the kept picture of the
   * world, the clouds and the kept labels and pins, three draws.
   */
  readonly cloudsEnabled: boolean;
  /** How much of the sky the clouds cover, 0 (clear, and nothing is drawn) to 1 (the densest). */
  readonly cloudCoverage: number;
}

/** What falls over the flat map, under the labels and the pins (`ImmersiveMapSettings.weather`). */
export type Weather = "clear" | "rain" | "snow";

/** Every weather, in the order an app lists them. */
export const weathers: readonly Weather[] = Object.freeze(["clear", "rain", "snow"]);

/**
 * The post-processing as the app sets it on a map: what no style file
 * holds (`ImmersiveMapAppState`). A style says which effects a map has, and
 * the app says whether they run at all and what the weather is.
 */
export interface PostProcessingAppState {
  /**
   * The master switch of the post-processing: the effects applied to the
   * finished world before the labels and the pins are drawn over it (FXAA,
   * the glow, the clouds and the weather). Off, the world is drawn straight
   * into the frame whatever the effects' own switches say, and the
   * post-processing holds no texture and runs no pass. On, as it is until
   * the app turns it off, each effect runs by its own switch. It does not
   * touch `PostProcessingSettings.multisampleCount`, which is part of the
   * world pass.
   */
  readonly isEnabled: boolean;
  /** The weather the app has chosen. A map starts under clear skies. */
  readonly weather: Weather;
  /** How dense the rain or the snow is, 0 to 1. Zero also stops the animation. */
  readonly weatherIntensity: number;
  /**
   * The drift along the map's east-west axis, from -1 (west) to 1 (east).
   * At zero the rain falls straight and the snow drifts gently.
   */
  readonly weatherWind: number;
}

/**
 * What an app sets on a map's settings and no style file holds: it is not
 * in `ImmersiveMapSettings.data`, is not written to a file or to JSON, and
 * settings made of a file or of plain data start with `defaultAppState`.
 */
export interface ImmersiveMapAppState {
  readonly postProcessing: PostProcessingAppState;
}

/** The app state of settings just made: the post-processing on, clear skies, and the intensity and the wind a weather starts with. */
export const defaultAppState: ImmersiveMapAppState = Object.freeze({
  postProcessing: Object.freeze({ isEnabled: true, weather: "clear" as const, weatherIntensity: 0.7, weatherWind: 0.25 }),
});

