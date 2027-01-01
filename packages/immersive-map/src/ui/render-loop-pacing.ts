// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import type { RenderLoopSettings } from "../configuration/view-settings.ts";

/**
 * Why a one-shot frame was asked for (Swift `RenderInvalidationReason`):
 * something changed that the next frame must show, with nothing that keeps
 * the loop running after it.
 */
export type RenderInvalidationReason = "tileAvailable" | "tileRetryDue" | "sceneModelAssetLoaded" | "layerDataLoaded" | "externalStateChanged";

const invalidationReasonDescriptions: Readonly<Record<RenderInvalidationReason, string>> = {
  tileAvailable: "tile available",
  tileRetryDue: "tile retry due",
  sceneModelAssetLoaded: "scene model asset loaded",
  layerDataLoaded: "layer data loaded",
  externalStateChanged: "external state changed",
};

/**
 * What a frame has to draw (Swift `RenderSceneDemand`): only a tick asked
 * for by the post-processing alone can draw the scene of the last frame
 * again under its moving effects.
 *
 * - `updating`: a gesture, an animation of the scene or continuous
 *   rendering needs the whole frame, and the next one will too.
 * - `invalidated`: something changed. A new scene is drawn, and kept if an
 *   effect moves over it.
 * - `unchanged`: the scene of the last frame is drawn again where it was
 *   kept, and made anew where it was not.
 */
export type RenderSceneDemand = "updating" | "invalidated" | "unchanged";

/**
 * A reason the render loop keeps running from frame to frame, as long as it
 * is set.
 *
 * - `interaction`: a gesture on the map or a control zone.
 * - `labelFade`: the labels fading in and out.
 * - `postProcessing`: an effect over the finished world that moves while the
 *   world stands still (the clouds drifting over the globe), at the label
 *   fades' frame rate.
 * - `cameraAnimation`: a flight, a path follow, the pan inertia, an angle
 *   follow, the bounds or upright pull.
 * - `pinAnimation`, `sceneModelAnimation`: the pins and the models moving.
 * - `extrusionRise`: the buildings or the models rising out of the ground.
 * - `animatedZoom`: the animated zoom settling on the camera's (`AnimatedZoom`).
 * - `externalCameraDrive`: a camera position set from outside through
 *   `ImmersiveMapCameraController.jump`, by an app driving the camera once
 *   per frame (its own animation, a follow camera fed by a location stream).
 *   Held for a short grace period after every jump so a series of jumps
 *   keeps the loop running the way a gesture does, instead of stopping it
 *   after each one-shot frame and starting it again on the next jump, which
 *   loses refreshes.
 * - `touchDown`: a pointer lies pressed on the map (Swift's `touchDown`).
 *   The frames come while it does, however long it lies still, so the loop
 *   is already running when a gesture moves the camera.
 * - `pointerApproach`: a pointer moving over the map, pressed on it or
 *   turning the wheel, held for a short grace period after each of them.
 *   Not in Swift. A GPU left without work for a second or two lowers its
 *   clock, and the first frames after it are several times slower until it
 *   is back up: the gesture's first frames then miss their refresh, most
 *   visibly where the frame is heavy. A pointer is on the map a moment
 *   before it moves it, so the frames drawn meanwhile, the same picture
 *   again, take that slowness instead of the gesture.
 */
export type RenderLoopActivity =
  | "interaction"
  | "labelFade"
  | "postProcessing"
  | "cameraAnimation"
  | "pinAnimation"
  | "sceneModelAnimation"
  | "extrusionRise"
  | "animatedZoom"
  | "externalCameraDrive"
  | "pointerApproach"
  | "touchDown";

/** Every activity, in the order the reason description lists them. */
export const renderLoopActivities: readonly RenderLoopActivity[] = Object.freeze([
  "interaction",
  "labelFade",
  "postProcessing",
  "cameraAnimation",
  "pinAnimation",
  "sceneModelAnimation",
  "extrusionRise",
  "animatedZoom",
  "externalCameraDrive",
  "pointerApproach",
  "touchDown",
]);

const activityDescriptions: Readonly<Record<RenderLoopActivity, string>> = {
  interaction: "interaction",
  labelFade: "label fade",
  postProcessing: "post-processing",
  cameraAnimation: "camera animation",
  pinAnimation: "pin animation",
  sceneModelAnimation: "scene model animation",
  extrusionRise: "extrusion rise",
  animatedZoom: "animated zoom",
  externalCameraDrive: "external camera drive",
  pointerApproach: "pointer approach",
  touchDown: "touch down",
};

/** Whether an activity runs at the interaction frame rate (all but the label fade and the animated post-processing). */
export function usesInteractionFrameRate(activity: RenderLoopActivity): boolean {
  return activity !== "labelFade" && activity !== "postProcessing";
}

/** How hot the device runs, as Swift's `ProcessInfo.ThermalState` names it. */
export type ThermalState = "nominal" | "fair" | "serious" | "critical";

/**
 * Ceilings imposed by the device's power situation, applied on top of the
 * configured rates regardless of which activities are running.
 */
export interface PowerConstraintState {
  /** Hard frame-rate ceiling. Null leaves the configured rates untouched. */
  readonly maximumFramesPerSecond: number | null;
  /**
   * Whether interaction-class activities may still ride above the configured
   * floor to the display's high refresh rates.
   */
  readonly allowsProMotionHeadroom: boolean;
}

export const PowerConstraintState = {
  unconstrained: Object.freeze({ maximumFramesPerSecond: null, allowsProMotionHeadroom: true }) as PowerConstraintState,

  /**
   * Serious thermal pressure caps rendering at 60, critical at 30, and both
   * revoke the high-refresh headroom. A power saver only revokes the
   * headroom: the configured floor stays, so interactions remain smooth while
   * the display stops being driven above what was asked for.
   *
   * The browser exposes no thermal state today. The map can feed what it
   * knows (a battery saver, a measured slow frame) through this.
   */
  resolve(thermalState: ThermalState, isLowPowerModeEnabled: boolean): PowerConstraintState {
    let maximumFramesPerSecond: number | null = null;
    if (thermalState === "serious") {
      maximumFramesPerSecond = 60;
    } else if (thermalState === "critical") {
      maximumFramesPerSecond = 30;
    }
    return {
      maximumFramesPerSecond,
      allowsProMotionHeadroom: !(isLowPowerModeEnabled || maximumFramesPerSecond !== null),
    };
  },
} as const;

/** A one-shot request taken for a frame: why it was asked for, and whether the frame is to show a state changed from outside. */
export interface SpentFrameRequest {
  readonly reason: RenderInvalidationReason;
  readonly showsExternalState: boolean;
}

/**
 * Keeps the reasons why the render loop must keep running, and picks the
 * frame rate and the pause state of the loop from them. Rendering is on
 * demand: with no one-shot request pending and no activity set, the loop
 * stops.
 */
export class RenderLoopPacing {
  /**
   * How long the loop stays awake after a camera position set from outside,
   * in seconds. Long enough that a driver at 30 Hz with jitter never lets
   * the loop pause between two sets, short enough that a lone jump costs
   * about a dozen identical frames at 120 Hz before the loop sleeps again.
   */
  static readonly externalCameraDriveGraceSeconds = 0.1;

  private configuration: RenderLoopSettings;
  private powerConstraints: PowerConstraintState = PowerConstraintState.unconstrained;
  private requestedFrameReason: RenderInvalidationReason | null = null;
  /**
   * Whether the pending frame is to show a state changed from outside, a
   * camera a gesture moved among them. Kept apart from the reason, which a
   * tile arriving before the frame would replace.
   */
  private pendingFrameShowsExternalState = false;
  private readonly activeRenderingActivities = new Set<RenderLoopActivity>();
  /**
   * How long the loop keeps drawing after a pointer event on the map, in
   * seconds. The GPU is back at its full clock within about 0.2 s of frames,
   * and a pointer that stopped for longer than this is as likely to leave.
   */
  static readonly pointerApproachGraceSeconds = 0.3;

  private externalCameraDriveDeadline: number | null = null;
  private pointerApproachDeadline: number | null = null;
  /**
   * A parked map has nothing to present into: rendering is fully gated off
   * regardless of pending requests or activities, which stops the loop.
   * Requests and activities keep accumulating and take effect again when the
   * map is shown.
   */
  private isParked = false;

  constructor(configuration: RenderLoopSettings) {
    this.configuration = configuration;
  }

  applyConfiguration(configuration: RenderLoopSettings): void {
    this.configuration = configuration;
  }

  applyPowerConstraintState(constraints: PowerConstraintState): void {
    this.powerConstraints = constraints;
  }

  get needsFrameRendering(): boolean {
    if (this.isParked) {
      return false;
    }
    return this.configuration.forceContinuousRendering || this.requestedFrameReason !== null || this.activeRenderingActivities.size > 0;
  }

  setParked(parked: boolean): void {
    this.isParked = parked;
  }

  get isCameraAnimationRenderingActive(): boolean {
    return this.activeRenderingActivities.has("cameraAnimation");
  }

  get shouldPauseDisplayLink(): boolean {
    return !this.needsFrameRendering;
  }

  /**
   * What the frame about to be drawn owes the scene. Only a tick asked for
   * by an animated effect alone can replay the last scene: every one-shot
   * request (a tile arriving too) and every other activity wins. Read
   * before the frame's request is spent.
   */
  get sceneDemand(): RenderSceneDemand {
    if (this.configuration.forceContinuousRendering) return "updating";
    for (const activity of this.activeRenderingActivities) {
      if (activity !== "postProcessing") return "updating";
    }
    return this.requestedFrameReason === null && this.activeRenderingActivities.has("postProcessing") ? "unchanged" : "invalidated";
  }

  /** The frame rate the loop runs at now, 0 when only one-shot frames are due. */
  get targetFramesPerSecond(): number {
    if (this.runsAtInteractionRate) {
      return this.powerConstrained(this.configuration.interactionFramesPerSecond);
    }
    if (this.activeRenderingActivities.has("labelFade") || this.activeRenderingActivities.has("postProcessing")) {
      return this.powerConstrained(this.configuration.labelFadeFramesPerSecond);
    }
    return 0;
  }

  /**
   * Whether the loop runs at the interaction rate. A gesture that ends over
   * fading labels leaves its last camera position to a frame not drawn yet:
   * the rate drops to the fades' only once that frame is, or the last step
   * of the gesture would reach the screen a slow frame late.
   */
  private get runsAtInteractionRate(): boolean {
    return (
      this.configuration.forceContinuousRendering ||
      this.hasInteractionClassActivity() ||
      (this.pendingFrameShowsExternalState && this.activeRenderingActivities.size > 0)
    );
  }

  /**
   * True when the current target rate is the interaction rate
   * (`runsAtInteractionRate`): the configured rate is a floor there and the loop may ride up to the display's maximum on a
   * high-refresh display. The label fade and the animated post-processing
   * keep their deliberately low cadence and get no headroom, and power constraints revoke it globally.
   */
  get allowsFrameRateHeadroom(): boolean {
    if (!this.powerConstraints.allowsProMotionHeadroom) {
      return false;
    }
    return this.runsAtInteractionRate;
  }

  requestOneFrame(reason: RenderInvalidationReason): void {
    this.requestedFrameReason = reason;
    if (reason === "externalStateChanged") this.pendingFrameShowsExternalState = true;
  }

  setRenderingActivity(activity: RenderLoopActivity, isActive: boolean): void {
    if (isActive) {
      this.activeRenderingActivities.add(activity);
    } else {
      this.activeRenderingActivities.delete(activity);
    }
  }

  /** Spends the pending one-shot request and returns it, null when none was pending. */
  consumeOneFrameRequest(): SpentFrameRequest | null {
    const reason = this.requestedFrameReason;
    const showsExternalState = this.pendingFrameShowsExternalState;
    this.requestedFrameReason = null;
    this.pendingFrameShowsExternalState = false;
    return reason === null ? null : { reason, showsExternalState };
  }

  /** Hands back a request whose frame was not drawn. A request made since keeps its own reason. */
  returnOneFrameRequest(request: SpentFrameRequest): void {
    this.requestedFrameReason ??= request.reason;
    this.pendingFrameShowsExternalState ||= request.showsExternalState;
  }

  /**
   * A camera position was set from outside at `now` (seconds): holds the
   * `externalCameraDrive` activity for the grace period from `now`. Every
   * further set restarts the period.
   */
  noteExternalCameraDrive(now: number): void {
    this.externalCameraDriveDeadline = now + RenderLoopPacing.externalCameraDriveGraceSeconds;
    this.activeRenderingActivities.add("externalCameraDrive");
  }

  /**
   * A pointer moved over the map, was pressed on it or turned the wheel at
   * `now` (seconds): holds the `pointerApproach` activity for its grace
   * period from `now`. Every further event restarts the period.
   */
  notePointerApproach(now: number): void {
    this.pointerApproachDeadline = now + RenderLoopPacing.pointerApproachGraceSeconds;
    this.activeRenderingActivities.add("pointerApproach");
  }

  /**
   * Called once per loop tick: drops the external camera drive and the
   * pointer approach once their grace periods have passed, so the loop can
   * stop again.
   */
  expireGracePeriods(now: number): void {
    if (this.externalCameraDriveDeadline !== null && now >= this.externalCameraDriveDeadline) {
      this.externalCameraDriveDeadline = null;
      this.activeRenderingActivities.delete("externalCameraDrive");
    }
    if (this.pointerApproachDeadline !== null && now >= this.pointerApproachDeadline) {
      this.pointerApproachDeadline = null;
      this.activeRenderingActivities.delete("pointerApproach");
    }
  }

  /** What keeps the loop running, for the debug panel. Null when nothing does. */
  get renderingReasonDescription(): string | null {
    const reasons: string[] = [];
    if (this.configuration.forceContinuousRendering) {
      reasons.push("force continuous rendering");
    }
    if (this.requestedFrameReason !== null) {
      reasons.push(`pending frame: ${invalidationReasonDescriptions[this.requestedFrameReason]}`);
    }
    for (const activity of renderLoopActivities) {
      if (this.activeRenderingActivities.has(activity)) {
        reasons.push(activityDescriptions[activity]);
      }
    }
    return reasons.length === 0 ? null : reasons.join(", ");
  }

  private hasInteractionClassActivity(): boolean {
    for (const activity of this.activeRenderingActivities) {
      if (usesInteractionFrameRate(activity)) {
        return true;
      }
    }
    return false;
  }

  private powerConstrained(framesPerSecond: number): number {
    const ceiling = this.powerConstraints.maximumFramesPerSecond;
    return ceiling === null ? framesPerSecond : Math.min(framesPerSecond, ceiling);
  }
}

/**
 * The render requests the camera and the gestures make (Swift
 * `ImmersiveMapRenderRuntime`, the part of it they reach): a one-shot frame,
 * and the activities that keep the loop running.
 */
export interface CameraRenderRequests {
  requestFrame(reason?: RenderInvalidationReason): void;
  setCameraAnimationRenderingActive(isActive: boolean): void;
  setInteractionRenderingActive(isActive: boolean): void;
  /** A camera position set from outside: keeps the loop awake for the grace period. */
  noteExternalCameraDrive(): void;
  /** A pointer event on the map: keeps the loop drawing for the grace period, so the GPU is at its full clock when the gesture moves the map. */
  notePointerApproach(): void;
  /** Whether a pointer lies pressed on the map: the loop draws while one does. */
  setTouchDownRenderingActive(isActive: boolean): void;
}

/** The browser's frame callback, injectable for tests. */
export interface AnimationFrameScheduler {
  requestAnimationFrame(callback: (time: number) => void): number;
  cancelAnimationFrame(handle: number): void;
  /** If supplied, start an interactive draw in a task following the refresh callback. */
  postFrameTask?(draw: () => void): void;
}

function browserFrameScheduler(): AnimationFrameScheduler {
  const frames: AnimationFrameScheduler = {
    requestAnimationFrame: (callback) => globalThis.requestAnimationFrame(callback),
    cancelAnimationFrame: (handle) => globalThis.cancelAnimationFrame(handle),
  };
  // Give the browser a chance to composite the previous frame before we
  // submit the next one. This can cost a refresh of latency and reduce
  // uneven presentation when GPU work finishes near the compositor deadline.
  // Browsers without postTask draw in the refresh callback.
  if (typeof globalThis.scheduler?.postTask === "function") {
    frames.postFrameTask = (draw) => {
      void globalThis.scheduler.postTask(draw, { priority: "user-blocking" });
    };
  }
  return frames;
}

export interface RenderLoopDriverOptions {
  readonly configuration: RenderLoopSettings;
  /**
   * Draws one frame at `now` seconds (the map advances its camera animations,
   * resolves the frame's camera and records the GPU work). Returns whether a
   * frame was actually submitted: the pending one-shot request is spent
   * before the frame draws (so a request made from inside the frame
   * survives), and handed back when nothing was submitted, as the Swift
   * driver consumes it once the renderer scheduled the drawable.
   */
  readonly renderFrame: (now: number, sceneDemand: RenderSceneDemand) => boolean;
  /** `requestAnimationFrame` by default. */
  readonly scheduler?: AnimationFrameScheduler;
  /** Seconds on a monotonic clock, `performance.now() / 1000` by default. */
  readonly now?: () => number;
  /**
   * Told of every frame request (a tile, the terrain, a layer or a picture
   * landed), for a driver that draws the frames itself, as an export does
   * with a scheduler that never fires (the Swift export's event sink).
   */
  readonly onFrameRequested?: (reason: RenderInvalidationReason) => void;
}

/** Below this share of a frame's interval a callback counts as the frame being due (refresh jitter). */
const frameIntervalTolerance = 0.9;

/**
 * An extra task can leave too little time before the next refresh. Repeated
 * gaps in rAF timestamps signal pressure on the loop. They cannot tell us
 * which images the compositor actually presented.
 *
 * 12.5 ms is halfway between the intervals at 120 and 60 Hz. Require six
 * consecutive fast intervals, then count only gaps directly following a fast
 * interval. A switch down to steady 60 Hz therefore counts at most once.
 * Three gaps within a quarter second keep us drawing directly until the
 * fast stream ends.
 */
class FrameTaskPacing {
  private static readonly fastIntervalMs = 12.5;
  private static readonly windowMs = 250;
  private static readonly minimumFastIntervals = 6;
  private static readonly gapLimit = 3;
  private previous = -Infinity;
  private lastFast = -Infinity;
  private fastIntervals = 0;
  /** Once full, keep the decision for this stream to avoid oscillating between paths. */
  private readonly gaps: number[] = [];

  reset(): void {
    this.previous = -Infinity;
    this.lastFast = -Infinity;
    this.fastIntervals = 0;
    this.gaps.length = 0;
  }

  shouldDefer(timestamp: number): boolean {
    if (!Number.isFinite(timestamp) || timestamp <= this.previous) return this.gaps.length < FrameTaskPacing.gapLimit;
    const cutoff = timestamp - FrameTaskPacing.windowMs;
    if (this.fastIntervals > 0 && this.lastFast < cutoff) this.reset();
    if (timestamp - this.previous < FrameTaskPacing.fastIntervalMs) {
      this.fastIntervals++;
      this.lastFast = timestamp;
    } else if (this.fastIntervals < FrameTaskPacing.minimumFastIntervals) {
      this.fastIntervals = 0;
    } else if (this.previous === this.lastFast && this.gaps.length < FrameTaskPacing.gapLimit) {
      while (this.gaps.length && this.gaps[0]! < cutoff) this.gaps.shift();
      this.gaps.push(timestamp);
    }
    this.previous = timestamp;
    return this.gaps.length < FrameTaskPacing.gapLimit;
  }
}

/**
 * The on-demand render loop on `requestAnimationFrame` (Swift
 * `ImmersiveMapRenderDriver` with its display link): it runs while
 * `RenderLoopPacing.needsFrameRendering` says so and stops otherwise, and
 * any request or activity wakes it.
 *
 * Each callback: the grace periods expire, the loop stops if
 * nothing needs a frame, and otherwise the frame is drawn when it is due. A
 * browser cannot be asked for a refresh rate, so the rate is met by skipping
 * callbacks: with the headroom allowed (interaction-class activities) every
 * refresh draws, and without it (the label fade at its low cadence, a power
 * ceiling) a callback earlier than `1 / targetFramesPerSecond` after the
 * last frame waits for the next refresh.
 */
export class RenderLoopDriver implements CameraRenderRequests {
  readonly pacing: RenderLoopPacing;
  private readonly renderFrame: (now: number, sceneDemand: RenderSceneDemand) => boolean;
  private readonly scheduler: AnimationFrameScheduler;
  private readonly clock: () => number;
  /** With the default clock, a frame's time is the browser's frame timestamp (see `tick`). */
  private readonly usesFrameTimestamps: boolean;
  private readonly onFrameRequested: ((reason: RenderInvalidationReason) => void) | undefined;
  private readonly frameTasks = new FrameTaskPacing();
  private scheduledHandle: number | null = null;
  private pendingDraw: (() => void) | null = null;
  private lastFrameTime: number | null = null;
  private isStopped = false;

  constructor(options: RenderLoopDriverOptions) {
    this.pacing = new RenderLoopPacing(options.configuration);
    this.renderFrame = options.renderFrame;
    this.scheduler = options.scheduler ?? browserFrameScheduler();
    this.clock = options.now ?? ((): number => performance.now() / 1000);
    this.usesFrameTimestamps = options.now === undefined;
    this.onFrameRequested = options.onFrameRequested;
  }

  /** Whether a frame callback is scheduled: the loop is running. */
  get isRunning(): boolean {
    return this.scheduledHandle !== null || this.pendingDraw !== null;
  }

  requestFrame(reason: RenderInvalidationReason = "externalStateChanged"): void {
    this.pacing.requestOneFrame(reason);
    this.onFrameRequested?.(reason);
    this.wake();
  }

  setRenderingActivity(activity: RenderLoopActivity, isActive: boolean): void {
    this.pacing.setRenderingActivity(activity, isActive);
    this.wake();
  }

  setCameraAnimationRenderingActive(isActive: boolean): void {
    this.setRenderingActivity("cameraAnimation", isActive);
  }

  setInteractionRenderingActive(isActive: boolean): void {
    this.setRenderingActivity("interaction", isActive);
  }

  setTouchDownRenderingActive(isActive: boolean): void {
    this.setRenderingActivity("touchDown", isActive);
  }

  noteExternalCameraDrive(): void {
    this.pacing.noteExternalCameraDrive(this.clock());
    this.wake();
  }

  notePointerApproach(): void {
    this.pacing.notePointerApproach(this.clock());
    this.wake();
  }

  applyConfiguration(configuration: RenderLoopSettings): void {
    this.pacing.applyConfiguration(configuration);
    this.wake();
  }

  applyPowerConstraintState(constraints: PowerConstraintState): void {
    this.pacing.applyPowerConstraintState(constraints);
  }

  /** A hidden map (a background tab, a detached canvas) parks the loop. Showing it again resumes what accumulated. */
  setParked(parked: boolean): void {
    this.pacing.setParked(parked);
    if (parked) this.cancelPendingFrame();
    else this.wake();
  }

  /** Starts the loop again after `stop`. */
  start(): void {
    this.isStopped = false;
    this.wake();
  }

  /** Stops the loop for good until `start`: the map is being destroyed. */
  stop(): void {
    this.isStopped = true;
    this.cancelPendingFrame();
  }

  private cancelPendingFrame(): void {
    this.frameTasks.reset();
    this.pendingDraw = null;
    if (this.scheduledHandle !== null) {
      this.scheduler.cancelAnimationFrame(this.scheduledHandle);
      this.scheduledHandle = null;
    }
  }

  private wake(): void {
    if (this.isStopped || this.isRunning) return;
    if (!this.pacing.needsFrameRendering) {
      this.frameTasks.reset();
      return;
    }
    this.scheduledHandle = this.scheduler.requestAnimationFrame((timestamp) => {
      this.scheduledHandle = null;
      if (!this.scheduler.postFrameTask || !this.pacing.allowsFrameRateHeadroom) {
        this.frameTasks.reset();
        this.tick(timestamp);
        return;
      }
      if (!this.frameTasks.shouldDefer(timestamp)) {
        this.tick(timestamp);
        return;
      }
      // Hold the slot until the task runs. New input joins this draw. A
      // cancelled task cannot consume a new request after a stop/start.
      const draw = (): void => {
        if (this.pendingDraw !== draw) return;
        this.pendingDraw = null;
        this.tick(timestamp);
      };
      this.pendingDraw = draw;
      this.scheduler.postFrameTask(draw);
    });
  }

  /**
   * `timestamp` is the browser's time of the frame in milliseconds, the same
   * for every callback of one refresh and on the timeline of
   * `performance.now()`. It is the frame's time, as the display link's
   * timestamp is in the Swift engine: the moment the callback happens to run
   * wanders by a millisecond or two inside the frame, and animations stepped
   * by it (the pitch and bearing follows, the flights) move unevenly from
   * frame to frame although every frame is on time.
   */
  private tick(timestamp?: number): void {
    const now = this.usesFrameTimestamps && timestamp !== undefined && Number.isFinite(timestamp) ? timestamp / 1000 : this.clock();
    this.pacing.expireGracePeriods(now);
    if (!this.pacing.needsFrameRendering) {
      this.frameTasks.reset();
      this.lastFrameTime = null;
      return;
    }
    if (this.isFrameDue(now)) {
      this.lastFrameTime = now;
      // Spend the pending request before drawing: a listener that asks for
      // a frame from inside this frame (a layer source finishing its load
      // synchronously, say) must survive into the next one instead of
      // being spent here. When nothing was actually drawn, hand the
      // request back unless the frame asked for one of its own.
      // What the frame owes the scene is read first: the request is part of it.
      const sceneDemand = this.pacing.sceneDemand;
      const consumed = this.pacing.consumeOneFrameRequest();
      if (!this.renderFrame(now, sceneDemand) && consumed !== null) this.pacing.returnOneFrameRequest(consumed);
    }
    this.wake();
  }

  private isFrameDue(now: number): boolean {
    const target = this.pacing.targetFramesPerSecond;
    if (this.lastFrameTime === null || target <= 0 || this.pacing.allowsFrameRateHeadroom) {
      return true;
    }
    return now - this.lastFrameTime >= frameIntervalTolerance / target;
  }
}
