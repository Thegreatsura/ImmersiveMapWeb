// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * What the models tell the rest of a frame, a port of the Swift
 * `SceneModelFrameState` and `StaticModelCasterKey`: the ids of the models
 * the frame draws, whose buildings it leaves out, and what the models cast
 * into the shadow map. It lives in Render because both the models and the
 * buildings read it, and neither reaches into the other.
 */

import type { ShadowCasterKeyPlacement } from "../../shadows/shadow-map-reuse-controller.ts";

/**
 * The models' part of one frame. The scene models' subsystem starts it
 * over each frame and the model tiles' subsystem adds to it. The buildings
 * read it once every subsystem has updated.
 */
export class SceneModelFrameState {
  /** A scene model is animating: the frames keep coming. */
  hasActiveAnimations = false;
  /** At least one model survived the light's culling this frame: it opens the shadow gate with the buildings. */
  hasShadowCasters = false;
  /** At least one of those casters can move between frames (the app's scene models): the shadow map renders again every frame while one is in it. */
  hasMovingShadowCasters = false;
  /**
   * The casters that never move, the model tiles, one key each in the
   * shadow map's caster set (`ShadowMapReuseController.casterKey`): the
   * map renders again when the set changes.
   */
  staticShadowCasters: ShadowCasterKeyPlacement[] = [];
  /**
   * The ids of the models of the model archive the frame draws. A building
   * that names one is left out of the same frame, its shadow too. A model is
   * here only once it is loaded and shown, so there is never a frame with
   * neither.
   */
  drawnModelIDs: ReadonlySet<string> = new Set();
  /** At least one model draws in the world pass this frame. */
  hasDrawnModels = false;
  /** Whether a model tile is still rising out of the ground. */
  isRising = false;

  /** Starts a frame over. */
  reset(): void {
    this.hasActiveAnimations = false;
    this.hasShadowCasters = false;
    this.hasMovingShadowCasters = false;
    this.staticShadowCasters = [];
    this.drawnModelIDs = new Set();
    this.hasDrawnModels = false;
    this.isRising = false;
  }
}
