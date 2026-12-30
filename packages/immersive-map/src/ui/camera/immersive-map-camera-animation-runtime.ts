// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { CameraBearingFollowMath } from "../../math/camera-bearing-follow-math.ts";
import { CameraBearingFollow, CameraBearingFollowConfiguration } from "../../camera/camera-bearing-follow.ts";
import { CameraPitchFollow, CameraPitchFollowConfiguration } from "../../camera/camera-pitch-follow.ts";
import { GlobeUprightPull } from "../../camera/globe-upright-pull.ts";
import type { CameraFlightOptions, ImmersiveMapCameraPosition } from "../../camera/immersive-map-camera-position.ts";
import type { CameraPadding } from "../../configuration/camera-settings.ts";
import type { ImmersiveMapGeoPath } from "../../geo/immersive-map-geo-path.ts";
import type { ImmersiveMapPathAnimationCurve } from "../../geo/immersive-map-path-animation-curve.ts";
import { GlobeCameraPanInertiaMath } from "../../math/globe-camera-pan-inertia-math.ts";
import type { Vec2 } from "../../math/vec.ts";
import { GlobeCameraPanInertia, GlobeCameraPanInertiaConfiguration } from "../gestures/globe-camera-pan-inertia.ts";
import { PinchZoomInertia } from "../gestures/pinch-zoom-inertia.ts";
import type { CameraRenderRequests } from "../render-loop-pacing.ts";
import type { CameraCompletion } from "./immersive-map-camera-controller.ts";
import { type CameraAnimationOwner, ImmersiveMapCameraFlightController } from "./immersive-map-camera-flight-controller.ts";
import type { ImmersiveMapCameraFollowOptions } from "./immersive-map-camera-follow-options.ts";
import { ImmersiveMapCameraPathFollowController } from "./immersive-map-camera-path-follow-controller.ts";
import type { ImmersiveMapCameraRuntime } from "./immersive-map-camera-runtime.ts";
import type { ImmersiveMapInteractionRuntime } from "./immersive-map-interaction-runtime.ts";

/**
 * Owns the time-based camera animations of one map: the flight, the path
 * follow, the glides after a pan and a pinch, the pitch and bearing follows, the elastic
 * bounds' pull and the globe's upright pull. The map advances them once per
 * frame (`advanceAnimationsIfNeeded`) before it resolves the frame's camera,
 * and the runtime keeps the render loop's camera animation activity set
 * while any of them runs.
 *
 * Times are seconds on the clock the render loop runs on (`now`).
 */
export class ImmersiveMapCameraAnimationRuntime implements CameraAnimationOwner {
  private readonly cameraRuntime: ImmersiveMapCameraRuntime;
  private readonly interactionRuntime: ImmersiveMapInteractionRuntime;
  private readonly render: CameraRenderRequests;
  private readonly now: () => number;
  private readonly flightController: ImmersiveMapCameraFlightController;
  private readonly pathFollowController: ImmersiveMapCameraPathFollowController;
  private readonly globeCameraPanInertia: GlobeCameraPanInertia;
  private globeCameraPanInertiaIsActive = false;
  private readonly pinchZoomInertia: PinchZoomInertia;
  /** Where the pinch was as the fingers lifted: the ground there stays put while the zoom glides on. */
  private pinchZoomInertiaAnchorPoint: Vec2 | null = null;
  private readonly cameraPitchFollow: CameraPitchFollow;
  private cameraPitchFollowIsActive = false;
  private readonly cameraBearingFollow: CameraBearingFollow;
  private cameraBearingFollowIsActive = false;
  private boundsPullIsActive = false;
  private boundsPullLastTickTime: number | null = null;
  private globeUprightPullIsActive = false;
  private globeUprightPullLastTickTime: number | null = null;

  constructor(cameraRuntime: ImmersiveMapCameraRuntime, interactionRuntime: ImmersiveMapInteractionRuntime, render: CameraRenderRequests, now: () => number) {
    this.cameraRuntime = cameraRuntime;
    this.interactionRuntime = interactionRuntime;
    this.render = render;
    this.now = now;
    this.flightController = new ImmersiveMapCameraFlightController(cameraRuntime, interactionRuntime, this, render);
    this.pathFollowController = new ImmersiveMapCameraPathFollowController(cameraRuntime, interactionRuntime, this, render);
    this.globeCameraPanInertia = new GlobeCameraPanInertia(this.makeGlobeCameraPanInertiaConfiguration());
    this.pinchZoomInertia = new PinchZoomInertia(this.makeGlobeCameraPanInertiaConfiguration());
    this.cameraPitchFollow = new CameraPitchFollow(this.makeCameraPitchFollowConfiguration());
    this.cameraBearingFollow = new CameraBearingFollow(this.makeCameraBearingFollowConfiguration());
  }

  get isCameraFlightActive(): boolean {
    return this.flightController.isActive;
  }

  get isCameraPathFollowActive(): boolean {
    return this.pathFollowController.isActive;
  }

  /** Whether a tilt's easing toward its target pitch is under way. */
  get isCameraPitchFollowActive(): boolean {
    return this.cameraPitchFollowIsActive;
  }

  /** Whether a turn's easing toward its target bearing is under way. */
  get isCameraBearingFollowActive(): boolean {
    return this.cameraBearingFollowIsActive;
  }

  get isGlobeCameraPanInertiaActive(): boolean {
    return this.globeCameraPanInertiaIsActive;
  }

  /** Whether the zoom glides on after a pinch. */
  get isPinchZoomInertiaActive(): boolean {
    return this.pinchZoomInertia.active;
  }

  /** Takes the camera settings over after `ImmersiveMapCameraRuntime.updateSettings`. */
  updateSettings(): void {
    this.globeCameraPanInertiaIsActive = this.globeCameraPanInertia.updateConfiguration(this.makeGlobeCameraPanInertiaConfiguration());
    this.pinchZoomInertia.updateConfiguration(this.makeGlobeCameraPanInertiaConfiguration());
    this.cameraPitchFollowIsActive = this.cameraPitchFollow.updateConfiguration(this.makeCameraPitchFollowConfiguration());
    this.cameraBearingFollowIsActive = this.cameraBearingFollow.updateConfiguration(this.makeCameraBearingFollowConfiguration());
    this.refreshRenderingState();
  }

  /**
   * Sets target angles (bearing and pitch) from the camera control, toward
   * which the actual angles are eased per frame. Interrupts an active camera
   * flight, since manual control wins.
   */
  setCameraAngleTarget(bearing: number, pitch: number, currentTime: number = this.now()): void {
    if (this.flightController.isActive) {
      this.flightController.cancel(true);
    }
    // Manual angle control wins over a traversal, same as over a flight.
    this.pathFollowController.cancel(true);
    this.setBearingTarget(bearing, currentTime);
    this.setPitchTarget(pitch, currentTime);
  }

  /**
   * A tilt gesture tilts the camera by `delta` more. The step is added to the
   * target the follow is still heading to, else to the camera's pitch. Swift adds the step to the
   * camera's current pitch, which lags the target by the follow, so every
   * step lost what the follow had not yet covered: a drag tilted about a
   * third of what `tiltGestureSensitivity` asks, and the tilt stopped as soon
   * as the pointer did. From the target the whole drag counts and the camera
   * eases into its end. It may pass what the globe's upright pull allows: the
   * pull draws the target back.
   */
  movePitchTarget(delta: number, currentTime: number = this.now()): void {
    const base = this.cameraPitchFollow.pendingTarget ?? this.cameraRuntime.currentPitch;
    if (base === null) {
      return;
    }
    this.easePitch(base + delta, this.cameraRuntime.currentMaximumPitch(), currentTime);
  }

  /**
   * Accepts a target pitch. Instead of applying instantly, it sets a goal
   * toward which the actual pitch is eased per frame. If the follow is
   * disabled, applies instantly. An absolute target above what the globe's
   * upright pull allows would only be pulled back, so it stops there.
   */
  setPitchTarget(pitch: number, currentTime: number = this.now()): void {
    const maximumPitch = Math.min(this.cameraRuntime.currentMaximumPitch(), this.cameraRuntime.currentGlobeUprightWindow()?.maximumPitch ?? Number.POSITIVE_INFINITY);
    this.easePitch(pitch, maximumPitch, currentTime);
  }

  private easePitch(pitch: number, maximumPitch: number, currentTime: number): void {
    const clampedTarget = Math.min(Math.max(this.cameraRuntime.currentMinimumPitch(), pitch), maximumPitch);
    if (!this.cameraPitchFollow.retarget(clampedTarget, currentTime)) {
      this.cameraPitchFollowIsActive = false;
      this.cameraRuntime.setCameraPitch(clampedTarget);
      this.refreshRenderingState();
      return;
    }
    this.cameraPitchFollowIsActive = true;
    this.refreshRenderingState();
    this.render.requestFrame();
  }

  /**
   * A turn by a mouse drag, eased by the bearing follow. A mouse is read at
   * its own rate, so the distance it reports per frame wanders by a tenth to
   * a quarter under a steady hand, and a turn applied straight to the camera
   * (as the Swift Mac gesture applies it) shows that as a slipping speed. The
   * step is added to the target the follow is still heading to, so none of
   * the drag is lost, and the follow's half-life smooths the uneven steps. It
   * may pass what the globe's upright pull allows: the pull draws the target
   * back.
   */
  rotateByGesture(delta: number, currentTime: number = this.now()): void {
    const base = this.cameraBearingFollow.pendingTarget ?? this.cameraRuntime.currentBearing;
    if (base === null) {
      return;
    }
    this.easeBearing(CameraBearingFollowMath.normalized(base + delta), this.cameraRuntime.currentMaximumAbsoluteBearing(), currentTime);
  }

  /**
   * Accepts a target bearing. The actual bearing is eased toward the goal per
   * frame along the shortest angular path. If the follow is disabled,
   * applies instantly. An absolute target past what the globe's upright pull
   * allows would only be pulled back, so it stops there.
   */
  setBearingTarget(bearing: number, currentTime: number = this.now()): void {
    const maximumAbsoluteBearing = Math.min(
      this.cameraRuntime.currentMaximumAbsoluteBearing(),
      this.cameraRuntime.currentGlobeUprightWindow()?.maximumAbsoluteBearing ?? Math.PI,
    );
    this.easeBearing(bearing, maximumAbsoluteBearing, currentTime);
  }

  private easeBearing(bearing: number, maximumAbsoluteBearing: number, currentTime: number): void {
    const clampedTarget = Math.min(Math.max(bearing, -maximumAbsoluteBearing), maximumAbsoluteBearing);
    if (!this.cameraBearingFollow.retarget(clampedTarget, currentTime)) {
      this.cameraBearingFollowIsActive = false;
      this.cameraRuntime.setCameraBearing(clampedTarget);
      this.refreshRenderingState();
      return;
    }
    this.cameraBearingFollowIsActive = true;
    this.refreshRenderingState();
    this.render.requestFrame();
  }

  cancelCameraPitchFollow(): void {
    this.cameraPitchFollow.cancel();
    this.cameraPitchFollowIsActive = false;
    this.refreshRenderingState();
  }

  cancelCameraBearingFollow(): void {
    this.cameraBearingFollow.cancel();
    this.cameraBearingFollowIsActive = false;
    this.refreshRenderingState();
  }

  startCameraFlight(
    cameraPosition: ImmersiveMapCameraPosition,
    options: CameraFlightOptions,
    completion: CameraCompletion | null,
    currentTime: number = this.now(),
    padding: CameraPadding | null = null,
  ): void {
    this.flightController.start(cameraPosition, options, completion, currentTime, padding);
  }

  cancelCameraFlight(notifyCompletion = true): void {
    this.flightController.cancel(notifyCompletion);
  }

  startCameraPathFollow(
    path: ImmersiveMapGeoPath,
    duration: number,
    curve: ImmersiveMapPathAnimationCurve,
    options: ImmersiveMapCameraFollowOptions,
    completion: CameraCompletion | null,
    currentTime: number = this.now(),
  ): void {
    this.pathFollowController.start(path, duration, curve, options, completion, currentTime);
  }

  cancelCameraPathFollow(notifyCompletion = true): void {
    this.pathFollowController.cancel(notifyCompletion);
  }

  advanceCameraPathFollowIfNeeded(currentTime: number): void {
    this.pathFollowController.advanceIfNeeded(currentTime);
  }

  advanceCameraFlightIfNeeded(currentTime: number): void {
    this.flightController.advanceIfNeeded(currentTime);
  }

  /** The pan's release: starts the inertia from `initialVelocity`, in CSS pixels per second, on the globe and on the flat map alike. */
  startGlobeCameraPanInertiaIfNeeded(initialVelocity: Vec2, currentTime: number = this.now()): void {
    const didStart = this.globeCameraPanInertia.start(initialVelocity, currentTime);
    this.globeCameraPanInertiaIsActive = didStart;
    this.refreshRenderingState();
    if (didStart) {
      this.render.requestFrame();
    }
  }

  cancelGlobeCameraPanInertia(): void {
    this.globeCameraPanInertia.cancel();
    this.globeCameraPanInertiaIsActive = false;
    this.refreshRenderingState();
  }

  /**
   * The fingers of a pinch lifted `fingerDistance` CSS pixels apart, parting
   * at `spreadVelocity` pixels per second: the zoom glides on when that is
   * fast enough (`PinchZoomInertia`).
   */
  startPinchZoomInertiaIfNeeded(spreadVelocity: number, fingerDistance: number, anchorPoint: Vec2, currentTime: number = this.now()): void {
    const didStart = this.pinchZoomInertia.start(spreadVelocity, fingerDistance, currentTime);
    this.pinchZoomInertiaAnchorPoint = didStart ? anchorPoint : null;
    this.refreshRenderingState();
    if (didStart) {
      this.render.requestFrame();
    }
  }

  cancelPinchZoomInertia(): void {
    this.pinchZoomInertia.cancel();
    this.pinchZoomInertiaAnchorPoint = null;
    this.refreshRenderingState();
  }

  /**
   * A finger or a button came down on the map: the glides a drag and a pinch
   * left behind stop under it. Whether there was one to stop.
   */
  stopGlides(): boolean {
    const wasGliding = this.globeCameraPanInertiaIsActive || this.pinchZoomInertia.active;
    if (wasGliding) {
      this.cancelGlobeCameraPanInertia();
      this.cancelPinchZoomInertia();
    }
    return wasGliding;
  }

  /** Cancels the app's own camera motion, a flight or a path follow, and leaves the gestures' easing and inertia running. */
  cancelCameraMovements(): void {
    this.flightController.cancel(true);
    this.pathFollowController.cancel(true);
  }

  cancelAnimations(): void {
    this.cancelGlobeCameraPanInertia();
    this.cancelPinchZoomInertia();
    this.cancelCameraPitchFollow();
    this.cancelCameraBearingFollow();
    // The follow goes last: its completion runs synchronously, and a camera
    // command the app issues from there must not be undone by the rest of
    // this sequence.
    this.flightController.cancel(true);
    this.pathFollowController.cancel(true);
  }

  /** One frame of every camera animation, at `currentTime` seconds. The map calls it before it resolves the frame's camera. */
  advanceAnimationsIfNeeded(currentTime: number): void {
    this.advanceCameraPitchFollowIfNeeded(currentTime);
    this.advanceCameraBearingFollowIfNeeded(currentTime);
    this.advanceGlobeCameraPanInertiaIfNeeded(currentTime);
    this.advancePinchZoomInertiaIfNeeded(currentTime);
    this.pathFollowController.advanceIfNeeded(currentTime);
    this.flightController.advanceIfNeeded(currentTime);
    // Last, so the pulls act on the camera every other animation left this
    // frame, and a flight that ended hands over in the same frame.
    this.advanceBoundsPullIfNeeded(currentTime);
    this.advanceGlobeUprightPullIfNeeded(currentTime);
  }

  reset(): void {
    this.globeCameraPanInertia.cancel();
    this.globeCameraPanInertiaIsActive = false;
    this.pinchZoomInertia.cancel();
    this.pinchZoomInertiaAnchorPoint = null;
    this.cameraPitchFollow.cancel();
    this.cameraPitchFollowIsActive = false;
    this.cameraBearingFollow.cancel();
    this.cameraBearingFollowIsActive = false;
    this.pathFollowController.reset();
    this.flightController.reset();
    this.boundsPullIsActive = false;
    this.boundsPullLastTickTime = null;
    this.globeUprightPullIsActive = false;
    this.globeUprightPullLastTickTime = null;
    this.refreshRenderingState();
  }

  refreshRenderingState(): void {
    this.render.setCameraAnimationRenderingActive(
      this.globeCameraPanInertiaIsActive ||
        this.pinchZoomInertia.active ||
        this.flightController.isActive ||
        this.pathFollowController.isActive ||
        this.cameraPitchFollowIsActive ||
        this.cameraBearingFollowIsActive ||
        this.boundsPullIsActive ||
        this.globeUprightPullIsActive,
    );
  }

  private makeGlobeCameraPanInertiaConfiguration(): GlobeCameraPanInertiaConfiguration {
    const settings = this.cameraRuntime.currentSettings.camera;
    return new GlobeCameraPanInertiaConfiguration(
      settings.globePanInertiaEnabled,
      settings.globePanInertiaHalfLife,
      settings.globePanInertiaActivationVelocity,
      settings.globePanInertiaStopVelocity,
      settings.globePanInertiaMaxInitialVelocity,
    );
  }

  private makeCameraPitchFollowConfiguration(): CameraPitchFollowConfiguration {
    const settings = this.cameraRuntime.currentSettings.camera;
    return new CameraPitchFollowConfiguration(settings.pitchFollowEnabled, settings.pitchFollowHalfLife);
  }

  private makeCameraBearingFollowConfiguration(): CameraBearingFollowConfiguration {
    const settings = this.cameraRuntime.currentSettings.camera;
    return new CameraBearingFollowConfiguration(settings.bearingFollowEnabled, settings.bearingFollowHalfLife);
  }

  private advanceCameraPitchFollowIfNeeded(currentTime: number): void {
    if (!this.cameraPitchFollowIsActive) {
      return;
    }
    // A camera flight owns the entire camera pose (including pitch), so the follow yields to it.
    const currentPitch = this.cameraRuntime.currentPitch;
    if (this.flightController.isActive || currentPitch === null) {
      this.cancelCameraPitchFollow();
      return;
    }
    const step = this.cameraPitchFollow.advance(currentPitch, currentTime);
    if (step.pitch !== currentPitch) {
      this.cameraRuntime.setCameraPitch(step.pitch);
    }
    this.cameraPitchFollowIsActive = step.isActive;
    if (!step.isActive) {
      this.refreshRenderingState();
    }
  }

  private advanceCameraBearingFollowIfNeeded(currentTime: number): void {
    if (!this.cameraBearingFollowIsActive) {
      return;
    }
    // A camera flight owns the entire camera pose (including bearing), so the follow yields to it.
    const currentBearing = this.cameraRuntime.currentBearing;
    if (this.flightController.isActive || currentBearing === null) {
      this.cancelCameraBearingFollow();
      return;
    }
    const step = this.cameraBearingFollow.advance(currentBearing, currentTime, this.cameraRuntime.currentMaximumAbsoluteBearing());
    if (step.bearing !== currentBearing) {
      this.cameraRuntime.setCameraBearing(step.bearing);
    }
    this.cameraBearingFollowIsActive = step.isActive;
    if (!step.isActive) {
      this.refreshRenderingState();
    }
  }

  private advanceGlobeCameraPanInertiaIfNeeded(currentTime: number): void {
    if (!this.globeCameraPanInertiaIsActive) {
      this.refreshRenderingState();
      return;
    }
    if (this.interactionRuntime.hasActiveUserInteraction) {
      this.cancelGlobeCameraPanInertia();
      return;
    }
    const step = this.globeCameraPanInertia.advance(currentTime);
    this.globeCameraPanInertiaIsActive = step.isActive;
    if (step.translation[0] !== 0 || step.translation[1] !== 0) {
      const scale = this.cameraRuntime.currentSettings.camera.gesturePanTranslationScale;
      this.cameraRuntime.panCamera(step.translation[0] * scale, step.translation[1] * scale);
    }
    if (!step.isActive) {
      this.refreshRenderingState();
    }
  }

  private advancePinchZoomInertiaIfNeeded(currentTime: number): void {
    if (!this.pinchZoomInertia.active) {
      return;
    }
    if (this.interactionRuntime.hasActiveUserInteraction) {
      this.cancelPinchZoomInertia();
      return;
    }
    const step = this.pinchZoomInertia.advance(currentTime);
    if (step.zoomDelta !== 0) {
      this.cameraRuntime.zoomCameraByDelta(step.zoomDelta, this.pinchZoomInertiaAnchorPoint);
    }
    if (!step.isActive) {
      this.cancelPinchZoomInertia();
    }
  }

  /**
   * The elastic bounds pull on every frame, gestures and the pan inertia
   * included, so the pull reads as a constant force a drag works against.
   * Only a flight or a path follow owns the center outright, and the pull
   * waits for it to finish. A center inside the area costs one clamp and
   * starts nothing.
   */
  private advanceBoundsPullIfNeeded(currentTime: number): void {
    if (this.flightController.isActive || this.pathFollowController.isActive) {
      this.boundsPullLastTickTime = null;
      this.setBoundsPullActive(false);
      return;
    }
    // The same frame-gap cap as the pan inertia, so a hitch does not snap the
    // camera back in one step.
    const last = this.boundsPullLastTickTime;
    const deltaTime = last === null ? 0 : GlobeCameraPanInertiaMath.clampedDeltaTime(currentTime - last);
    const isPulling = this.cameraRuntime.advanceBoundsPull(deltaTime);
    this.boundsPullLastTickTime = isPulling ? currentTime : null;
    this.setBoundsPullActive(isPulling);
  }

  private setBoundsPullActive(isActive: boolean): void {
    if (this.boundsPullIsActive === isActive) {
      return;
    }
    this.boundsPullIsActive = isActive;
    this.refreshRenderingState();
  }

  /**
   * The globe's upright pull on every frame, gestures included, the way the
   * bounds pull runs: zooming out straightens the globe while the pinch is
   * still under way, and a rotation or a tilt works against the pull and
   * springs back when it ends. A flight or a path follow owns the angles outright, and the
   * pull waits for it to finish.
   */
  private advanceGlobeUprightPullIfNeeded(currentTime: number): void {
    const window = this.cameraRuntime.currentGlobeUprightWindow();
    const bearing = this.cameraRuntime.currentBearing;
    const pitch = this.cameraRuntime.currentPitch;
    if (this.flightController.isActive || this.pathFollowController.isActive || window === null || bearing === null || pitch === null) {
      this.globeUprightPullLastTickTime = null;
      this.setGlobeUprightPullActive(false);
      return;
    }
    const last = this.globeUprightPullLastTickTime;
    const deltaTime = last === null ? 0 : GlobeCameraPanInertiaMath.clampedDeltaTime(currentTime - last);
    const halfLife = this.cameraRuntime.currentSettings.camera.globeUprightPull?.halfLife ?? 0;
    // A turn or a tilt under way is pulled by its target, and the camera eases
    // to where the pull has drawn it: the drag's steps add up on the target.
    const bearingTarget = this.cameraBearingFollow.pendingTarget;
    const pulledBearing = bearingTarget ?? bearing;
    const pitchTarget = this.cameraPitchFollow.pendingTarget;
    const pulledPitch = pitchTarget ?? pitch;
    const step = GlobeUprightPull.step(pulledBearing, pulledPitch, window, deltaTime, halfLife);
    if (step.bearing !== pulledBearing) {
      if (bearingTarget !== null) {
        this.cameraBearingFollow.retarget(step.bearing, currentTime);
      } else {
        this.cameraRuntime.setCameraBearing(step.bearing);
      }
    }
    if (step.pitch !== pulledPitch) {
      if (pitchTarget !== null) {
        this.cameraPitchFollow.retarget(step.pitch, currentTime);
      } else {
        this.cameraRuntime.setCameraPitch(step.pitch);
      }
    }
    this.globeUprightPullLastTickTime = step.isPulling ? currentTime : null;
    this.setGlobeUprightPullActive(step.isPulling);
  }

  private setGlobeUprightPullActive(isActive: boolean): void {
    if (this.globeUprightPullIsActive === isActive) {
      return;
    }
    this.globeUprightPullIsActive = isActive;
    this.refreshRenderingState();
  }
}
