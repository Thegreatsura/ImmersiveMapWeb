// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// Run against apps/dev on a 60 Hz display, with the test window visible.
// node scripts/camera-cadence.mjs http://localhost:5190 [moscow|chengdu]
// Chrome's display feedback is for the window, not individual canvas pixels.
import { chromium } from "playwright-core";

const scenes = {
  moscow: { center: [37.6228, 55.7268], zoom: 14.98, pitch: 77, bearing: -114 },
  chengdu: { center: [104.0713, 30.6622], zoom: 13.45, pitch: 78, bearing: -67 },
};
const [, , url, scene = "moscow"] = process.argv;
if (!url || !Object.hasOwn(scenes, scene)) throw new Error("Expected a dev URL and optionally moscow or chengdu");

function intervals(times) {
  return times.slice(1).map((t, i) => t - times[i]);
}
function percentile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length ? Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(2)) : null;
}
const gaps = (times) => intervals(times).filter((ms) => ms > 25).length;

async function rotate(view) {
  const rad = Math.PI / 180;
  const canvas = document.querySelector("#map canvas");
  window.map.view = { ...view, pitch: view.pitch * rad, bearing: view.bearing * rad };
  const frames = [];
  const stop = window.map.onFrame((e) => {
    frames.push({ time: performance.now(), bearing: window.map.view.bearing, cpu: e.cpuMilliseconds, gpu: e.gpuMilliseconds });
  });
  function pointer(type, x) {
    canvas.dispatchEvent(new PointerEvent(type, {
      pointerId: 42, pointerType: "mouse", button: 2, buttons: type === "pointerup" ? 0 : 2,
      clientX: x, clientY: 430, bubbles: true, cancelable: true,
    }));
  }
  // The same trajectory at every refresh rate, through the actual drag handler.
  pointer("pointerdown", 760);
  let start;
  for (;;) {
    const t = await new Promise(requestAnimationFrame);
    if (start === undefined) {
      start = t;
      performance.mark("cadence-start", { startTime: t });
    }
    const elapsed = t - start;
    pointer("pointermove", 760 + 320 * Math.sin(elapsed * Math.PI / 2000));
    if (elapsed >= 8000) break;
  }
  pointer("pointerup", 760);
  stop();
  return frames.map((f) => ({ ...f, time: f.time - start }));
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: false,
  args: ["--window-size=1843,1040", "--enable-gpu"],
});
try {
  const page = await browser.newPage({ viewport: { width: 1843, height: 961 }, deviceScaleFactor: 2 });
  await page.goto(url);
  await page.waitForFunction(() => typeof window.map?.onFrame === "function");
  // Warm the tile cache and pipelines before tracing.
  await page.evaluate(rotate, scenes[scene]);
  await page.waitForTimeout(1500);
  const cdp = await page.context().newCDPSession(page);
  const marks = [];
  const displayed = [];
  cdp.on("Tracing.dataCollected", ({ value }) => {
    for (const event of value) {
      if (event.name === "Display::FrameDisplayed") displayed.push(event.ts / 1000);
      if (event.name === "cadence-start") marks.push(event.ts / 1000);
    }
  });
  await cdp.send("Tracing.start", { categories: "benchmark,blink.user_timing" });
  const results = [];
  for (const grid of [true, false, true]) {
    await page.locator("#shown").setChecked(grid);
    await page.waitForTimeout(1000);
    const samples = await page.evaluate(rotate, scenes[scene]);
    const frames = samples.filter((f) => f.time >= 500 && f.time < 7900);
    if (new Set(frames.map((f) => f.bearing)).size < 100) throw new Error("The camera did not rotate");
    const times = frames.map((f) => f.time);
    results.push({
      grid, frames: frames.length, sameBearing: frames.slice(1).filter((f, i) => f.bearing === frames[i].bearing).length, submitGaps: gaps(times), maxSubmitMs: percentile(intervals(times), 1),
      cpuP95: percentile(frames.map((f) => f.cpu), 0.95), gpuP95: percentile(frames.map((f) => f.gpu), 0.95),
    });
  }
  const complete = new Promise((resolve) => cdp.once("Tracing.tracingComplete", resolve));
  await cdp.send("Tracing.end");
  await complete;
  if (marks.length !== results.length) throw new Error("Incomplete Chrome trace");
  marks.sort((a, b) => a - b);
  displayed.sort((a, b) => a - b);
  console.log(scene, browser.version(), "Intervals over 25 ms in each 7.4 s sample");
  console.table(results.map((row, i) => {
    const times = displayed.filter((t) => t >= marks[i] + 500 && t < marks[i] + 7900);
    return { ...row, displayGaps: times.length > 1 ? gaps(times) : null, maxDisplayMs: percentile(intervals(times), 1) };
  }));
} finally {
  await browser.close();
}
