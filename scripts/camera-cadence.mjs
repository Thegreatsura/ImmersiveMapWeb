// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// Run against apps/dev with the test window visible.
// node scripts/camera-cadence.mjs http://localhost:5190 [moscow|chengdu]
// --hz=120 sets the gap threshold for a 120 Hz test (default 60). It does not change the display.
// Chrome's display feedback is for the window, not individual canvas pixels.
// --sample reads frame IDs from the test window via ScreenCaptureKit (macOS, 2x).
// --ca switches only the temporary Chrome process to CADisplayLinkInGpu.
// --aligned defers presentation to the next display callback in that process.
// --direct draws inside requestAnimationFrame for a comparison with the old loop.
// --compare alternates direct draw and the engine default in one window, with the same tile cache.
// Set CHROME to test a specific executable instead of the installed Google Chrome.
// --mouse drives the right button through Chrome instead of dispatching DOM events.
// --manual opens the selected view for a hand test until its window closes.
// --sample runs without Chrome tracing. Neither mode measures physical scanout.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const scenes = {
  moscow: { center: [37.6228, 55.7268], zoom: 14.98, pitch: 77, bearing: -114 },
  chengdu: { center: [104.0713, 30.6622], zoom: 13.45, pitch: 78, bearing: -67 },
};
const args = process.argv.slice(2);
const sample = args.includes("--sample");
const manual = args.includes("--manual");
const mouse = args.includes("--mouse");
const direct = args.includes("--direct");
const compare = args.includes("--compare");
const hzArg = args.find((arg) => arg.startsWith("--hz="));
const hz = hzArg ? Number(hzArg.slice(5)) : 60;
if (!Number.isFinite(hz) || hz <= 0) throw new Error("Expected a positive refresh rate, e.g. --hz=120");
if (sample && hz > 120) throw new Error("The ScreenCaptureKit sampler supports up to 120 Hz");
if (compare && (direct || manual)) throw new Error("Use --compare without --direct or --manual");
if (manual && mouse) throw new Error("Choose --mouse or --manual");
if (manual && sample) throw new Error("Choose --sample or --manual");
if (sample && process.platform !== "darwin") throw new Error("--sample requires macOS. Omit it to use Chrome tracing.");
for (const arg of args) {
  if (arg.startsWith("--") && arg !== hzArg && !["--ca", "--aligned", "--sample", "--manual", "--mouse", "--direct", "--compare"].includes(arg)) throw new Error("Unknown option " + arg);
}
const ca = args.includes("--ca");
const aligned = args.includes("--aligned");
if (ca && aligned) throw new Error("Use one display experiment at a time");
const feature = ca ? "CADisplayLinkInGpu" : aligned ? "VSyncAlignedPresentation" : undefined;
const description = [feature ? feature + " requested" : "Chrome default", compare ? "same-window comparison" : direct ? "direct draw" : "engine default"].join(", ");
const [url, scene = "moscow"] = args.filter((arg) => !arg.startsWith("--"));
if (!url || !Object.hasOwn(scenes, scene)) throw new Error("Expected a dev URL and optionally moscow or chengdu");

function intervals(times) {
  return times.slice(1).map((t, i) => t - times[i]);
}
function percentile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length ? Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(2)) : null;
}
const gapMs = 1.5 * 1000 / hz;
const gaps = (times) => intervals(times).filter((ms) => ms > gapMs).length;

// Draw into the existing WebGPU overlay pass. A DOM-only marker could advance
// without the canvas. The 16-bit counter cannot wrap during the measured runs.
async function installMarker(title) {
  document.title = title;
  const engine = window.map.renderer.engine;
  const device = engine.gpu.device;
  const module = device.createShaderModule({ code: `
    struct Output { @builtin(position) p: vec4f, @location(0) @interpolate(flat) id: u32 }
    @vertex fn vs(@builtin(vertex_index) i: u32, @builtin(instance_index) id: u32) -> Output {
      let points = array(vec2f(-1, 1), vec2f(3, 1), vec2f(-1, -3));
      return Output(vec4f(points[i], 0, 1), id);
    }
    @fragment fn fs(r: Output) -> @location(0) vec4f {
      let cell = u32(r.p.x) / 32u;
      if cell == 0u { return vec4f(1, 0, 1, 1); }
      if cell == 17u { return vec4f(0, 1, 1, 1); }
      let value = f32((r.id >> (cell - 1u)) & 1u);
      return vec4f(value, value, value, 1);
    }
  ` });
  const pipeline = await device.createRenderPipelineAsync({
    layout: "auto",
    vertex: { module, entryPoint: "vs" },
    fragment: { module, entryPoint: "fs", targets: [{ format: engine.gpu.colorFormat }] },
    depthStencil: { format: engine.overlayDepthTexture.format, depthCompare: "always", depthWriteEnabled: false },
  });
  window.cadenceID = 0;
  const begin = GPUCommandEncoder.prototype.beginRenderPass;
  GPUCommandEncoder.prototype.beginRenderPass = function (desc) {
    const pass = begin.call(this, desc);
    if (desc.label === "overlay") {
      const end = pass.end.bind(pass);
      pass.end = () => {
        pass.setPipeline(pipeline);
        pass.setViewport(0, 0, 576, 32, 0, 1);
        pass.setScissorRect(0, 0, 576, 32);
        pass.draw(3, 1, 0, ++window.cadenceID);
        end();
      };
    }
    return pass;
  };
}

async function sampleWindow(title, directory) {
  const binary = join(directory, "sample");
  const swift = fileURLToPath(new URL("./camera-sample.swift", import.meta.url));
  execFileSync("swiftc", ["-O", "-parse-as-library", swift, "-o", binary]);
  const child = spawn(binary, [title], { stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout });
  const observations = [];
  const closed = new Promise((resolve) => child.once("close", resolve));
  await new Promise((resolve, reject) => {
    child.once("error", reject);
    closed.then(() => reject(new Error("ScreenCaptureKit failed to start")));
    lines.on("line", (line) => {
      if (line === "ready") return resolve();
      const [time, id] = line.split(" ").map(Number);
      observations.push({ time: time * 1000, id });
    });
  });
  return async () => {
    child.stdin.end();
    if (await closed !== 0) throw new Error("ScreenCaptureKit stopped unexpectedly");
    return observations;
  };
}

function summarizeStream(frames, observations) {
  const ids = new Set(frames.map((f) => f.id));
  if (ids.size !== frames.length) throw new Error("Expected an overlay marker for every submitted frame");
  const seen = observations.filter((o) => ids.has(o.id));
  if (seen.length < 2) {
    throw new Error("Could not read frame IDs. Keep the test window visible on the 2x display.");
  }
  if (seen.some((o, i) => i && o.id <= seen[i - 1].id)) throw new Error("Out-of-order IDs from ScreenCaptureKit");
  return { missingIDs: frames.length - seen.length, streamGaps: gaps(seen.map((o) => o.time)) };
}

async function rotate({ view, useMouse }) {
  const rad = Math.PI / 180;
  const canvas = document.querySelector("#map canvas");
  window.map.view = { ...view, pitch: view.pitch * rad, bearing: view.bearing * rad };
  const frames = [];
  const stop = window.map.onFrame((e) => {
    frames.push({
      id: window.cadenceID, time: performance.now(), bearing: window.map.view.bearing, deferred: window.cadenceInTask,
      cpu: e.cpuMilliseconds, gpu: e.gpuMilliseconds, tiles: e.renderedTiles,
      buildings: window.map.renderer.buildings.standing.length,
    });
  });
  function pointer(type, x) {
    canvas.dispatchEvent(new PointerEvent(type, {
      pointerId: 42, pointerType: "mouse", button: 2, buttons: type === "pointerup" ? 0 : 2,
      clientX: x, clientY: 430, bubbles: true, cancelable: true,
    }));
  }
  // The same trajectory at every refresh rate, through the actual drag handler.
  if (!useMouse) pointer("pointerdown", 760);
  let start;
  for (;;) {
    const t = await new Promise(requestAnimationFrame);
    if (start === undefined) {
      start = t;
      performance.mark("cadence-start", { startTime: t });
    }
    const elapsed = t - start;
    if (!useMouse) pointer("pointermove", 760 + 320 * Math.sin(elapsed * Math.PI / 2000));
    if (elapsed >= 8000) break;
  }
  if (!useMouse) pointer("pointerup", 760);
  stop();
  return frames.map((f) => ({ ...f, time: f.time - start }));
}

async function runRotation(page) {
  const options = { view: scenes[scene], useMouse: mouse };
  if (!mouse) return page.evaluate(rotate, options);
  await page.mouse.move(760, 420);
  await page.mouse.down({ button: "right" });
  try {
    const samples = page.evaluate(rotate, options);
    const drive = async () => {
      const start = performance.now();
      // Use elapsed time rather than accumulating distance. Chrome may
      // coalesce moves. Never send a burst of catch-up events after a pause.
      for (;;) {
        const elapsed = performance.now() - start;
        if (elapsed >= 8000) break;
        await page.mouse.move(760 + 320 * Math.sin(elapsed * Math.PI / 2000), 420);
        const next = (Math.floor(elapsed / 8) + 1) * 8;
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, start + next - performance.now())));
      }
    };
    const [frames] = await Promise.all([samples, drive()]);
    return frames;
  } finally {
    await page.mouse.up({ button: "right" });
  }
}

const browser = await chromium.launch({
  ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" }),
  headless: false,
  args: ["--window-position=10,40", "--window-size=1843,1035", "--enable-gpu", ...(feature ? ["--enable-features=" + feature] : [])],
});
try {
  const page = await browser.newPage({ viewport: { width: 1843, height: 961 }, deviceScaleFactor: 2 });
  await page.goto(url);
  await page.waitForFunction(() => typeof window.map?.onFrame === "function");
  if (direct) await page.evaluate(() => { delete window.map.renderer.loop.scheduler.postFrameTask; });
  if (manual) {
    await page.evaluate((view) => {
      window.map.view = { ...view, pitch: view.pitch * Math.PI / 180, bearing: view.bearing * Math.PI / 180 };
    }, scenes[scene]);
    console.log(scene, browser.version(), description);
    await new Promise((resolve) => page.once("close", resolve));
  } else {
    await measure(page);
  }
} finally {
  await browser.close();
}

async function measure(page) {
  await page.evaluate((compare) => {
    const scheduler = window.map.renderer.loop.scheduler;
    const post = scheduler.postFrameTask;
    if (compare && !post) throw new Error("--compare requires scheduler.postTask");
    // Count the path actually taken, including any switch under load.
    if (post) {
      scheduler.postFrameTask = (draw) => post(() => {
        window.cadenceInTask = true;
        try { draw(); } finally { window.cadenceInTask = false; }
      });
      window.cadenceTask = scheduler.postFrameTask;
    }
  }, compare);
  const title = "Cadence-" + randomUUID();
  if (sample) {
    await page.waitForFunction(() => window.map.renderer.engine.overlayDepthTexture !== undefined);
    await page.evaluate(installMarker, title);
  }
  // Warm the tile cache and pipelines before tracing.
  await runRotation(page);
  await page.waitForTimeout(1500);
  const cdp = await page.context().newCDPSession(page);
  // onFrame fires after queue.submit. The GPU sample can belong to an earlier frame.
  // Two presentation events can share a timestamp, so counting events alone hides gaps.
  const marks = [];
  const displayed = [];
  cdp.on("Tracing.dataCollected", ({ value }) => {
    for (const event of value) {
      if (event.name === "Display::FrameDisplayed") displayed.push(event.ts / 1000);
      if (event.name === "cadence-start") marks.push(event.ts / 1000);
    }
  });
  const directory = sample ? mkdtempSync(join(tmpdir(), "camera-cadence-")) : undefined;
  let stopSampling;
  try {
    if (sample) {
      stopSampling = await sampleWindow(title, directory);
    } else {
      await cdp.send("Tracing.start", { categories: "benchmark,blink.user_timing" });
    }
    const runs = [];
    const results = [];
    const from = 500;
    const until = 7900;
    const passes = compare
      ? [true, false, true].flatMap((grid) => [grid, !grid].map((useDirect) => ({ grid, useDirect })))
      : [true, false, true].map((grid) => ({ grid, useDirect: direct }));
    for (const { grid, useDirect } of passes) {
      await page.locator("#shown").setChecked(grid);
      await page.waitForTimeout(1000);
      if (compare) await page.evaluate((useDirect) => {
        window.map.renderer.loop.scheduler.postFrameTask = useDirect ? undefined : window.cadenceTask;
      }, useDirect);
      const samples = await runRotation(page);
      const frames = samples.filter((f) => f.time >= from && f.time < until);
      if (new Set(frames.map((f) => f.bearing)).size < 100) throw new Error("The camera did not rotate");
      runs.push(frames);
      const times = frames.map((f) => f.time);
      const taskFrames = frames.filter((f) => f.deferred).length;
      results.push({
        requested: useDirect ? "direct" : "default",
        schedule: taskFrames === frames.length ? "postTask" : taskFrames ? "mixed" : "direct",
        taskFrames,
        grid,
        tilesP50: percentile(frames.map((f) => f.tiles), 0.5),
        buildingTilesP50: percentile(frames.map((f) => f.buildings), 0.5),
        frames: frames.length,
        sameBearing: frames.slice(1).filter((f, i) => f.bearing === frames[i].bearing).length,
        submitP50Ms: percentile(intervals(times), 0.5),
        submitGaps: gaps(times),
        maxSubmitMs: percentile(intervals(times), 1),
        cpuP95: percentile(frames.map((f) => f.cpu), 0.95),
        gpuP95: percentile(frames.map((f) => f.gpu), 0.95),
      });
    }
    console.log(scene, browser.version(), description, `Intervals over ${Number(gapMs.toFixed(2))} ms per 7.4 s at ${hz} Hz`);
    if (sample) {
      await page.waitForTimeout(250);
      const finish = stopSampling;
      stopSampling = undefined;
      const observations = await finish();
      console.table(results.map((row, i) => ({ ...row, ...summarizeStream(runs[i], observations) })));
    } else {
      const complete = new Promise((resolve) => cdp.once("Tracing.tracingComplete", resolve));
      await cdp.send("Tracing.end");
      await complete;
      if (marks.length !== results.length) throw new Error("Incomplete Chrome trace");
      marks.sort((a, b) => a - b);
      displayed.sort((a, b) => a - b);
      console.table(results.map((row, i) => {
        const times = displayed.filter((t) => t >= marks[i] + from && t < marks[i] + until);
        return {
          ...row,
          feedbackGaps: times.length > 1 ? gaps(times) : null,
          maxFeedbackMs: percentile(intervals(times), 1),
        };
      }));
    }
  } finally {
    try {
      await stopSampling?.();
    } finally {
      if (directory) rmSync(directory, { recursive: true });
    }
  }
}
