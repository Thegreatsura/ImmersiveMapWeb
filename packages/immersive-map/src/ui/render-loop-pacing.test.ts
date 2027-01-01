// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { describe, expect, test, vi } from "vitest";
import { PowerConstraintState, RenderLoopDriver, RenderLoopPacing, renderLoopActivities, usesInteractionFrameRate } from "./render-loop-pacing.ts";
import { daySettings, renderLoopSettings } from "../testing/day-settings.ts";

/**
 * Swift `RenderLoopPacingParkedTests`. A parked map has nothing to present
 * into: pacing must gate off every rendering reason (pending one-shot
 * requests, activities, even forceContinuousRendering) and hand them back
 * when the map is shown again.
 */
describe("RenderLoopPacing parked", () => {
  test("parked pacing pauses despite pending work", () => {
    const pacing = new RenderLoopPacing(daySettings.data.renderLoop);
    pacing.requestOneFrame("tileAvailable");
    pacing.setRenderingActivity("labelFade", true);
    expect(pacing.needsFrameRendering).toBe(true);
    pacing.setParked(true);
    expect(pacing.needsFrameRendering).toBe(false);
    expect(pacing.shouldPauseDisplayLink).toBe(true);
  });

  test("parked pacing overrides forced continuous rendering", () => {
    const pacing = new RenderLoopPacing(renderLoopSettings({ forceContinuousRendering: true }));
    expect(pacing.needsFrameRendering).toBe(true);
    pacing.setParked(true);
    expect(pacing.needsFrameRendering).toBe(false);
  });

  test("accumulated work resumes when shown again", () => {
    const pacing = new RenderLoopPacing(daySettings.data.renderLoop);
    pacing.setParked(true);
    pacing.requestOneFrame("tileAvailable");
    pacing.setRenderingActivity("labelFade", true);
    expect(pacing.needsFrameRendering).toBe(false);
    pacing.setParked(false);
    expect(pacing.needsFrameRendering).toBe(true);
  });
});

/**
 * Swift `RenderLoopPacingExternalCameraDriveTests`. A camera position set
 * from outside keeps the loop awake for a grace period at the interaction
 * rate, so an app driving the camera once per frame never stops and starts
 * the loop between two frames, while a lone jump still lets it stop once the
 * grace has passed.
 */
describe("RenderLoopPacing pointer approach", () => {
  const grace = RenderLoopPacing.pointerApproachGraceSeconds;

  test("a pointer event keeps the loop drawing every refresh until its grace has passed", () => {
    const pacing = new RenderLoopPacing(daySettings.data.renderLoop);
    pacing.notePointerApproach(10);
    expect(pacing.needsFrameRendering).toBe(true);
    expect(pacing.allowsFrameRateHeadroom).toBe(true);
    pacing.expireGracePeriods(10 + grace / 2);
    expect(pacing.needsFrameRendering, "still inside the grace").toBe(true);
    pacing.notePointerApproach(10 + grace / 2);
    pacing.expireGracePeriods(10 + grace);
    expect(pacing.needsFrameRendering, "the second event extended the grace").toBe(true);
    pacing.expireGracePeriods(10 + grace * 1.6);
    expect(pacing.needsFrameRendering).toBe(false);
  });

  test("its expiry leaves an external camera drive alone, and the other way round", () => {
    const pacing = new RenderLoopPacing(daySettings.data.renderLoop);
    pacing.notePointerApproach(10);
    pacing.noteExternalCameraDrive(10 + grace);
    pacing.expireGracePeriods(10 + grace);
    expect(pacing.renderingReasonDescription).toBe("external camera drive");
    pacing.notePointerApproach(20);
    pacing.expireGracePeriods(20 + RenderLoopPacing.externalCameraDriveGraceSeconds);
    expect(pacing.renderingReasonDescription).toBe("pointer approach");
  });
});

describe("RenderLoopPacing external camera drive", () => {
  const grace = RenderLoopPacing.externalCameraDriveGraceSeconds;

  test("a jump keeps the loop awake at the interaction rate", () => {
    const pacing = new RenderLoopPacing(daySettings.data.renderLoop);
    expect(pacing.shouldPauseDisplayLink).toBe(true);
    pacing.noteExternalCameraDrive(10);
    expect(pacing.needsFrameRendering).toBe(true);
    expect(pacing.shouldPauseDisplayLink).toBe(false);
    expect(pacing.targetFramesPerSecond).toBe(daySettings.data.renderLoop.interactionFramesPerSecond);
    expect(pacing.allowsFrameRateHeadroom).toBe(true);
  });

  test("the drive expires once its grace has passed", () => {
    const pacing = new RenderLoopPacing(daySettings.data.renderLoop);
    pacing.noteExternalCameraDrive(10);
    pacing.expireGracePeriods(10 + grace / 2);
    expect(pacing.needsFrameRendering, "still inside the grace").toBe(true);
    pacing.expireGracePeriods(10 + grace);
    expect(pacing.needsFrameRendering).toBe(false);
    expect(pacing.shouldPauseDisplayLink).toBe(true);
  });

  test("consecutive jumps push the deadline", () => {
    const pacing = new RenderLoopPacing(daySettings.data.renderLoop);
    pacing.noteExternalCameraDrive(10);
    pacing.expireGracePeriods(10 + grace * 0.8);
    pacing.noteExternalCameraDrive(10 + grace * 0.8);
    pacing.expireGracePeriods(10 + grace * 1.6);
    expect(pacing.needsFrameRendering, "the second jump extended the grace").toBe(true);
    pacing.expireGracePeriods(10 + grace * 1.8);
    expect(pacing.needsFrameRendering).toBe(false);
  });

  test("the expiry leaves other activities alone", () => {
    const pacing = new RenderLoopPacing(daySettings.data.renderLoop);
    pacing.setRenderingActivity("labelFade", true);
    pacing.noteExternalCameraDrive(10);
    pacing.expireGracePeriods(10 + grace);
    expect(pacing.needsFrameRendering).toBe(true);
    expect(pacing.targetFramesPerSecond).toBe(daySettings.data.renderLoop.labelFadeFramesPerSecond);
  });
});

/** The clouds drifting over a still globe, the Swift `postProcessing` activity. */
describe("RenderLoopPacing animated post-processing", () => {
  test("it keeps the frames coming at the label fades' rate, with no headroom", () => {
    const pacing = new RenderLoopPacing({ forceContinuousRendering: false, interactionFramesPerSecond: 120, labelFadeFramesPerSecond: 30 });
    expect(pacing.needsFrameRendering).toBe(false);
    pacing.setRenderingActivity("postProcessing", true);
    expect(pacing.needsFrameRendering).toBe(true);
    expect(pacing.targetFramesPerSecond).toBe(30);
    expect(pacing.allowsFrameRateHeadroom).toBe(false);
    expect(pacing.renderingReasonDescription).toContain("post-processing");
    expect(usesInteractionFrameRate("postProcessing")).toBe(false);
    expect(renderLoopActivities).toContain("postProcessing");
  });

  test("an interaction over it runs at its own rate, and the loop stops when the clouds go", () => {
    const pacing = new RenderLoopPacing({ forceContinuousRendering: false, interactionFramesPerSecond: 120, labelFadeFramesPerSecond: 30 });
    pacing.setRenderingActivity("postProcessing", true);
    pacing.setRenderingActivity("interaction", true);
    expect(pacing.targetFramesPerSecond).toBe(120);
    pacing.setRenderingActivity("interaction", false);
    expect(pacing.targetFramesPerSecond).toBe(30);
    pacing.setRenderingActivity("postProcessing", false);
    expect(pacing.needsFrameRendering).toBe(false);
    expect(pacing.targetFramesPerSecond).toBe(0);
  });
});

/** What a frame owes the scene, the Swift `RenderLoopPacing.sceneDemand`. */
/**
 * Swift `RenderLoopPacingGestureEndTests`. A gesture that ends over fading
 * labels: its last camera position is drawn at the interaction rate, and the
 * fades go on at their own.
 */
describe("RenderLoopPacing gesture end", () => {
  const configuration = daySettings.data.renderLoop;
  const afterAGesture = (): RenderLoopPacing => {
    const pacing = new RenderLoopPacing(configuration);
    pacing.setRenderingActivity("interaction", true);
    pacing.setRenderingActivity("labelFade", true);
    pacing.requestOneFrame("externalStateChanged");
    pacing.setRenderingActivity("interaction", false);
    return pacing;
  };

  test("the last step is drawn at the interaction rate", () => {
    const pacing = afterAGesture();
    expect(pacing.targetFramesPerSecond).toBe(configuration.interactionFramesPerSecond);
    expect(pacing.allowsFrameRateHeadroom).toBe(true);
    pacing.consumeOneFrameRequest();
    expect(pacing.targetFramesPerSecond).toBe(configuration.labelFadeFramesPerSecond);
    expect(pacing.allowsFrameRateHeadroom).toBe(false);
  });

  test("a tile arriving before the last step keeps the rate", () => {
    const pacing = afterAGesture();
    pacing.requestOneFrame("tileAvailable");
    expect(pacing.targetFramesPerSecond).toBe(configuration.interactionFramesPerSecond);
  });

  test("a tile alone does not speed up a fade", () => {
    const pacing = new RenderLoopPacing(configuration);
    pacing.setRenderingActivity("labelFade", true);
    pacing.requestOneFrame("tileAvailable");
    expect(pacing.targetFramesPerSecond).toBe(configuration.labelFadeFramesPerSecond);
  });

  test("a last step that was not drawn keeps the rate, whatever was asked for since", () => {
    const pacing = afterAGesture();
    const spent = pacing.consumeOneFrameRequest()!;
    pacing.requestOneFrame("tileAvailable");
    pacing.returnOneFrameRequest(spent);
    expect(pacing.targetFramesPerSecond).toBe(configuration.interactionFramesPerSecond);
    expect(pacing.consumeOneFrameRequest()?.reason).toBe("tileAvailable");
  });
});

describe("RenderLoopPacing scene demand", () => {
  const make = (forceContinuousRendering = false) => new RenderLoopPacing({ forceContinuousRendering, interactionFramesPerSecond: 120, labelFadeFramesPerSecond: 30 });

  test("a tick asked for by the post-processing alone leaves the scene unchanged", () => {
    const pacing = make();
    pacing.setRenderingActivity("postProcessing", true);
    expect(pacing.sceneDemand).toBe("unchanged");
  });

  test("a one-shot request invalidates the scene, with the post-processing moving or not", () => {
    const pacing = make();
    pacing.requestOneFrame("externalStateChanged");
    expect(pacing.sceneDemand).toBe("invalidated");
    pacing.setRenderingActivity("postProcessing", true);
    expect(pacing.sceneDemand).toBe("invalidated");
    pacing.consumeOneFrameRequest();
    expect(pacing.sceneDemand).toBe("unchanged");
  });

  test("any other activity means the scene is updating, and so does continuous rendering", () => {
    for (const activity of renderLoopActivities) {
      if (activity === "postProcessing") continue;
      const pacing = make();
      pacing.setRenderingActivity("postProcessing", true);
      pacing.setRenderingActivity(activity, true);
      expect(pacing.sceneDemand).toBe("updating");
      pacing.setRenderingActivity(activity, false);
      expect(pacing.sceneDemand).toBe("unchanged");
    }
    const continuous = make(true);
    continuous.setRenderingActivity("postProcessing", true);
    expect(continuous.sceneDemand).toBe("updating");
  });

  test("an idle loop has nothing kept to draw again", () => {
    expect(make().sceneDemand).toBe("invalidated");
  });
});

/** Swift `RenderLoopPacingPowerConstraintStateTests`. */
describe("RenderLoopPacing power constraints", () => {
  const makePacing = (): RenderLoopPacing =>
    new RenderLoopPacing({ forceContinuousRendering: false, interactionFramesPerSecond: 120, labelFadeFramesPerSecond: 30 });

  test("resolve maps thermal states to ceilings", () => {
    expect(PowerConstraintState.resolve("nominal", false)).toEqual(PowerConstraintState.unconstrained);
    expect(PowerConstraintState.resolve("fair", false)).toEqual(PowerConstraintState.unconstrained);
    expect(PowerConstraintState.resolve("serious", false)).toEqual({ maximumFramesPerSecond: 60, allowsProMotionHeadroom: false });
    expect(PowerConstraintState.resolve("critical", false)).toEqual({ maximumFramesPerSecond: 30, allowsProMotionHeadroom: false });
  });

  test("resolve with low power mode only revokes the headroom", () => {
    expect(PowerConstraintState.resolve("nominal", true)).toEqual({ maximumFramesPerSecond: null, allowsProMotionHeadroom: false });
  });

  test("a ceiling caps the interaction and label fade rates", () => {
    const pacing = makePacing();
    pacing.setRenderingActivity("interaction", true);
    expect(pacing.targetFramesPerSecond).toBe(120);
    pacing.applyPowerConstraintState({ maximumFramesPerSecond: 60, allowsProMotionHeadroom: false });
    expect(pacing.targetFramesPerSecond).toBe(60);
    pacing.setRenderingActivity("interaction", false);
    pacing.setRenderingActivity("labelFade", true);
    pacing.applyPowerConstraintState({ maximumFramesPerSecond: 15, allowsProMotionHeadroom: false });
    expect(pacing.targetFramesPerSecond).toBe(15);
  });

  test("constraints revoke the headroom and unconstrained restores it", () => {
    const pacing = makePacing();
    pacing.setRenderingActivity("interaction", true);
    expect(pacing.allowsFrameRateHeadroom).toBe(true);
    pacing.applyPowerConstraintState({ maximumFramesPerSecond: null, allowsProMotionHeadroom: false });
    expect(pacing.allowsFrameRateHeadroom).toBe(false);
    pacing.applyPowerConstraintState(PowerConstraintState.unconstrained);
    expect(pacing.allowsFrameRateHeadroom).toBe(true);
  });

  test("a ceiling leaves the idle target at zero", () => {
    const pacing = makePacing();
    pacing.applyPowerConstraintState({ maximumFramesPerSecond: 30, allowsProMotionHeadroom: false });
    expect(pacing.targetFramesPerSecond).toBe(0);
  });

  test("the reason description lists what keeps the loop running", () => {
    const pacing = makePacing();
    expect(pacing.renderingReasonDescription).toBeNull();
    pacing.requestOneFrame("tileAvailable");
    pacing.setRenderingActivity("cameraAnimation", true);
    pacing.setRenderingActivity("interaction", true);
    expect(pacing.renderingReasonDescription).toBe("pending frame: tile available, interaction, camera animation");
  });
});

/** The loop on `requestAnimationFrame`, driven by a fake scheduler and clock. */
describe("RenderLoopDriver", () => {
  function makeDriver(
    rendered: number[],
    configuration = daySettings.data.renderLoop,
    onRender?: (driver: RenderLoopDriver) => boolean,
  ) {
    const callbacks: ((time: number) => void)[] = [];
    let time = 0;
    const driver = new RenderLoopDriver({
      configuration,
      renderFrame: (now) => {
        rendered.push(now);
        return onRender?.(driver) ?? true;
      },
      scheduler: {
        requestAnimationFrame: (callback) => callbacks.push(callback),
        cancelAnimationFrame: () => undefined,
      },
      now: () => time,
    });
    const refresh = (seconds: number): void => {
      time += seconds;
      const due = callbacks.splice(0);
      for (const callback of due) {
        callback(time * 1000);
      }
    };
    return { driver, refresh, pending: () => callbacks.length };
  }

  test("each frame is told what it owes the scene, read before its request is spent", () => {
    const callbacks: ((time: number) => void)[] = [];
    let time = 0;
    const demands: string[] = [];
    const driver = new RenderLoopDriver({
      configuration: renderLoopSettings({ forceContinuousRendering: false, labelFadeFramesPerSecond: 30 }),
      renderFrame: (_now, sceneDemand) => {
        demands.push(sceneDemand);
        return true;
      },
      scheduler: { requestAnimationFrame: (callback) => callbacks.push(callback), cancelAnimationFrame: () => undefined },
      now: () => time,
    });
    const refresh = (): void => {
      time += 0.1;
      for (const callback of callbacks.splice(0)) callback(time * 1000);
    };
    driver.requestFrame();
    refresh();
    expect(demands).toEqual(["invalidated"]);
    // The frame found a moving effect: the ticks that follow are its own.
    driver.setRenderingActivity("postProcessing", true);
    refresh();
    refresh();
    expect(demands).toEqual(["invalidated", "unchanged", "unchanged"]);
    // A tile lands, then the camera moves, then all is still again.
    driver.requestFrame();
    refresh();
    driver.setRenderingActivity("interaction", true);
    refresh();
    driver.setRenderingActivity("interaction", false);
    refresh();
    expect(demands.slice(3)).toEqual(["invalidated", "updating", "unchanged"]);
  });

  test("a one-shot request draws one frame and the loop stops", () => {
    const rendered: number[] = [];
    const { driver, refresh, pending } = makeDriver(rendered);
    expect(pending()).toBe(0);
    driver.requestFrame();
    driver.requestFrame();
    expect(pending(), "one callback for any number of requests").toBe(1);
    refresh(1 / 60);
    expect(rendered.length).toBe(1);
    refresh(1 / 60);
    expect(rendered.length).toBe(1);
    expect(driver.isRunning).toBe(false);
  });

  test("a frame requested from inside a frame draws the next one", () => {
    const rendered: number[] = [];
    let requested = false;
    const { driver, refresh } = makeDriver(rendered, daySettings.data.renderLoop, (loop) => {
      if (!requested) {
        requested = true;
        loop.requestFrame();
      }
      return true;
    });
    driver.requestFrame();
    refresh(1 / 60);
    expect(rendered.length).toBe(1);
    refresh(1 / 60);
    expect(rendered.length, "the in-frame request is not spent by its own frame").toBe(2);
    refresh(1 / 60);
    expect(rendered.length).toBe(2);
    expect(driver.isRunning).toBe(false);
  });

  test("a frame that submits nothing keeps its one-shot request", () => {
    const rendered: number[] = [];
    let submits = false;
    const { driver, refresh } = makeDriver(rendered, daySettings.data.renderLoop, () => submits);
    driver.requestFrame();
    refresh(1 / 60);
    expect(rendered.length).toBe(1);
    submits = true;
    refresh(1 / 60);
    expect(rendered.length, "the unsubmitted frame is retried").toBe(2);
    refresh(1 / 60);
    expect(rendered.length).toBe(2);
    expect(driver.isRunning).toBe(false);
  });

  test("an activity keeps the loop running until it ends", () => {
    const rendered: number[] = [];
    const { driver, refresh } = makeDriver(rendered);
    driver.setInteractionRenderingActive(true);
    for (let frame = 0; frame < 5; frame++) {
      refresh(1 / 60);
    }
    expect(rendered.length).toBe(5);
    driver.setInteractionRenderingActive(false);
    refresh(1 / 60);
    expect(driver.isRunning).toBe(false);
  });

  test("the label fade runs at its own cadence on a faster display", () => {
    const rendered: number[] = [];
    const { driver, refresh } = makeDriver(rendered);
    driver.setRenderingActivity("labelFade", true);
    for (let frame = 0; frame < 120; frame++) {
      refresh(1 / 120);
    }
    expect(rendered.length).toBeGreaterThanOrEqual(29);
    expect(rendered.length).toBeLessThanOrEqual(31);
  });

  test("an external camera drive expires after its grace", () => {
    const rendered: number[] = [];
    const { driver, refresh } = makeDriver(rendered);
    driver.noteExternalCameraDrive();
    for (let frame = 0; frame < 20; frame++) {
      refresh(1 / 60);
    }
    expect(driver.isRunning).toBe(false);
    expect(rendered.length).toBeGreaterThan(3);
    expect(rendered.length).toBeLessThan(10);
  });

  test("parking stops the loop and showing resumes it", () => {
    const rendered: number[] = [];
    const { driver, refresh, pending } = makeDriver(rendered);
    driver.setParked(true);
    driver.requestFrame();
    expect(pending()).toBe(0);
    driver.setParked(false);
    refresh(1 / 60);
    expect(rendered.length).toBe(1);
  });
});

describe("interactive frames scheduled after the refresh callback", () => {
  test.each(["postTask", "no postTask", "no scheduler"])("the browser scheduler uses available APIs (%s)", (support) => {
    const callbacks: ((time: number) => void)[] = [];
    const postTask = vi.fn((_draw: () => void, _options: SchedulerPostTaskOptions) => Promise.resolve());
    const renderFrame = vi.fn(() => true);
    try {
      const scheduler = support === "postTask" ? { postTask } : {};
      vi.stubGlobal("scheduler", support === "no scheduler" ? undefined : scheduler);
      vi.stubGlobal("requestAnimationFrame", (callback: (time: number) => void) => callbacks.push(callback));
      const driver = new RenderLoopDriver({ configuration: daySettings.data.renderLoop, renderFrame });
      driver.setInteractionRenderingActive(true);
      callbacks.shift()!(500);
      if (support === "postTask") {
        expect(renderFrame).not.toHaveBeenCalled();
        expect(postTask).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { priority: "user-blocking" });
        postTask.mock.calls[0]![0]();
      } else {
        expect(postTask).not.toHaveBeenCalled();
      }
      expect(renderFrame).toHaveBeenCalledExactlyOnceWith(0.5, "updating");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  function harness() {
    const frames: number[] = [];
    const tasks: (() => void)[] = [];
    const refreshes = new Map<number, (time: number) => void>();
    let next = 0;
    const driver = new RenderLoopDriver({
      configuration: daySettings.data.renderLoop,
      scheduler: {
        requestAnimationFrame(callback) {
          refreshes.set(++next, callback);
          return next;
        },
        cancelAnimationFrame: (handle) => refreshes.delete(handle),
        postFrameTask: (draw) => tasks.push(draw),
      },
      renderFrame(time) {
        frames.push(time);
        return true;
      },
    });
    function refresh(timestamp: number) {
      const due = [...refreshes.values()];
      refreshes.clear();
      for (const callback of due) callback(timestamp);
    }
    return { driver, frames, tasks, refreshes, refresh };
  }

  test("one pending draw absorbs subsequent requests and retains the refresh time", () => {
    const { driver, frames, tasks, refreshes, refresh } = harness();
    driver.setInteractionRenderingActive(true);
    refresh(1000);
    expect(driver.isRunning).toBe(true);
    driver.requestFrame("tileAvailable");
    driver.requestFrame();
    expect(refreshes.size).toBe(0);
    expect(tasks).toHaveLength(1);
    expect(frames).toEqual([]);
    tasks.shift()!();
    expect(frames).toEqual([1]);
    expect(refreshes.size).toBe(1);
    refresh(1017);
    tasks.shift()!();
    expect(frames).toEqual([1, 1.017]);
    driver.setInteractionRenderingActive(false);
    refresh(1034);
    expect(driver.isRunning).toBe(false);
  });

  test.each(["stop", "park"])("a stale task after %s cannot consume the new frame", (action) => {
    const { driver, frames, tasks, refresh } = harness();
    driver.setCameraAnimationRenderingActive(true);
    refresh(500);
    if (action === "stop") driver.stop();
    else driver.setParked(true);
    driver.requestFrame();
    expect(driver.isRunning).toBe(false);
    if (action === "stop") driver.start();
    else driver.setParked(false);
    refresh(2000);
    expect(tasks).toHaveLength(2);
    tasks.shift()!();
    expect(frames).toEqual([]);
    expect(driver.isRunning).toBe(true);
    tasks.shift()!();
    expect(frames).toEqual([2]);
  });

  test("a pending draw ends with its activity unless a final frame was requested", () => {
    const { driver, frames, tasks, refresh } = harness();
    driver.setInteractionRenderingActive(true);
    refresh(200);
    driver.setInteractionRenderingActive(false);
    tasks.shift()!();
    expect(frames).toEqual([]);
    driver.setInteractionRenderingActive(true);
    refresh(400);
    driver.requestFrame();
    driver.setInteractionRenderingActive(false);
    tasks.shift()!();
    expect(frames).toEqual([0.4]);
    expect(driver.isRunning).toBe(false);
  });

  test("one-shot frames and label fades draw directly, parking cancels a scheduled refresh", () => {
    const { driver, frames, tasks, refreshes, refresh } = harness();
    driver.requestFrame();
    driver.setParked(true);
    expect(refreshes.size).toBe(0);
    driver.setParked(false);
    refresh(1000);
    driver.setRenderingActivity("labelFade", true);
    refresh(1017);
    refresh(1034);
    expect(frames).toEqual([1, 1.034]);
    expect(tasks).toEqual([]);
  });

  test("a 120 Hz gesture uses every refresh and respects a 60 Hz power ceiling", () => {
    const { driver, frames, tasks, refresh } = harness();
    driver.setInteractionRenderingActive(true);
    for (let i = 0; i < 12; i++) {
      refresh(i * 1000 / 120);
      expect(tasks).toHaveLength(1);
      tasks.shift()!();
    }
    expect(frames).toHaveLength(12);
    driver.applyPowerConstraintState(PowerConstraintState.resolve("serious", false));
    for (let i = 12; i < 24; i++) refresh(i * 1000 / 120);
    expect(tasks).toEqual([]);
    expect(frames).toHaveLength(18);
  });

  function interactiveLoop() {
    const { driver, frames, tasks, refresh } = harness();
    driver.setInteractionRenderingActive(true);
    let time = 0;
    function step(intervalMs: number) {
      time += intervalMs;
      refresh(time);
      const task = tasks.shift();
      task?.();
      return task ? "task" : "direct";
    }
    return { driver, frames, step };
  }

  test("the task path survives steady refresh rate changes", () => {
    const { step } = interactiveLoop();
    for (const hz of [60, 120, 60, 120, 90, 60, 144, 75]) {
      for (let i = 0; i < 40; i++) expect(step(1000 / hz)).toBe("task");
    }
  });

  test("jitter around 60 Hz does not establish a high refresh rate", () => {
    const { step } = interactiveLoop();
    for (let i = 0; i < 20; i++) {
      for (const dt of [16, 12, 21, 17]) expect(step(dt)).toBe("task");
    }
  });

  test("isolated gaps in a fast stream do not build up across the gesture", () => {
    const { step } = interactiveLoop();
    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 20; j++) expect(step(8)).toBe("task");
      expect(step(16)).toBe("task");
    }
  });

  test("repeated gaps at high refresh switch to direct draw without losing a frame or changing its time", () => {
    const { step, frames } = interactiveLoop();
    for (let i = 0; i < 8; i++) expect(step(8)).toBe("task");
    for (const dt of [25, 8, 16, 8]) expect(step(dt)).toBe("task");
    expect(step(16)).toBe("direct");
    expect(frames).toHaveLength(13);
    expect(frames.at(-1)).toBe(0.137);
    for (let i = 0; i < 60; i++) expect(step(8)).toBe("direct");
    for (let i = 0; i < 20; i++) step(16);
    expect(step(16)).toBe("task");
  });

  test.each(["idle", "stop", "park", "power limit"])("after %s the next interaction starts fresh", (pause) => {
    const { driver, step } = interactiveLoop();
    for (const dt of [8, 8, 8, 8, 8, 8, 8, 16, 8, 16, 8]) step(dt);
    expect(step(16)).toBe("direct");
    if (pause === "idle") {
      driver.setInteractionRenderingActive(false);
      step(8);
      driver.setInteractionRenderingActive(true);
    } else if (pause === "stop") {
      driver.stop();
      driver.start();
    } else if (pause === "park") {
      driver.setParked(true);
      driver.setParked(false);
    } else {
      driver.applyPowerConstraintState(PowerConstraintState.resolve("serious", false));
      step(16);
      driver.applyPowerConstraintState(PowerConstraintState.unconstrained);
    }
    expect(step(8)).toBe("task");
  });
});
