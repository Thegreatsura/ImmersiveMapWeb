// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * What the models tell the rest of a frame, a port of the Swift
 * `SceneModelFrameState`: the ids of the models
 * the frame draws, whose buildings it leaves out, and what the models cast
 * into the shadow map. It lives in Render because both the models and the
 * buildings read it, and neither reaches into the other.
 */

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
   * The ids of the models of the model tiles the frame draws. A building
   * that names one is left out of the same frame, and still casts its shadow
   * for the model, which casts none. A model is here only once it is loaded and shown, so there is never a frame with
   * neither.
   */
  drawnModelIDs: ReadonlySet<string> = new Set();
  /**
   * The ones of `drawnModelIDs` the app has hidden: their buildings cast no
   * shadow either, since the app stands a model of its own there.
   */
  hiddenDrawnModelIDs: ReadonlySet<string> = new Set();
  /** At least one model draws in the world pass this frame. */
  hasDrawnModels = false;
  /** Whether a model tile is still rising out of the ground. */
  isRising = false;

  /** Starts a frame over. */
  reset(): void {
    this.hasActiveAnimations = false;
    this.hasShadowCasters = false;
    this.hasMovingShadowCasters = false;
    this.drawnModelIDs = new Set();
    this.hiddenDrawnModelIDs = new Set();
    this.hasDrawnModels = false;
    this.isRising = false;
  }
}
