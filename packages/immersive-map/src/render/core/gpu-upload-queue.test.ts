// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { makeFakeDevice } from "../../testing/fake-gpu.ts";
import { type GpuUploadJob, GpuUploadQueue } from "./gpu-upload-queue.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function makeScene(bytesPerFrame = 8) {
  const { device, writes } = makeFakeDevice();
  const requestFrame = vi.fn();
  const queue = new GpuUploadQueue(device, requestFrame, bytesPerFrame);
  const discarded: string[] = [];
  const job = (name: string, ...sizes: number[]): GpuUploadJob<string> => ({
    writes: sizes.map((size) => ({ buffer: device.createBuffer({ label: name, size: Math.ceil(size / 4) * 4, usage: 0 }), bytes: Uint8Array.from({ length: size }, (_, i) => i + 1) })),
    finish: () => name,
    discard: () => void discarded.push(name),
  });
  return { queue, writes, requestFrame, discarded, job };
}

describe("GpuUploadQueue", () => {
  test("writes a share a frame, the oldest job first, and hands each over whole", async () => {
    const { queue, writes, requestFrame, job } = makeScene();
    const done: string[] = [];
    const first = queue.run(job("first", 12, 4));
    void first.then((name) => done.push(name));
    const second = queue.run(job("second", 4));
    expect(requestFrame).toHaveBeenCalled();
    queue.pump();
    await Promise.resolve();
    expect(done).toEqual([]);
    expect(writes.map((w) => w.data.byteLength)).toEqual([8]);
    queue.pump();
    queue.pump();
    expect([await first, await second]).toEqual(["first", "second"]);
    expect(queue.isUploading).toBe(false);
  });

  test("the last bytes of a block that is no whole number of words are written too", async () => {
    const { queue, writes, job } = makeScene(64);
    const done = queue.run(job("odd", 6));
    queue.pump();
    await done;
    expect(writes.flatMap((w) => [...new Uint8Array(w.data)])).toEqual([1, 2, 3, 4, 5, 6, 0, 0]);
  });

  test("a job called off lets go of its objects, and one after it goes on", async () => {
    const { queue, discarded, job } = makeScene(64);
    const abort = new AbortController();
    const called = queue.run(job("off", 8), abort.signal);
    const next = queue.run(job("next", 8));
    abort.abort();
    await expect(called).rejects.toMatchObject({ name: "AbortError" });
    queue.pump();
    expect(await next).toBe("next");
    expect(discarded).toEqual(["off"]);
  });

  test("a page that draws no frames is written on by the timer", async () => {
    const { queue, job } = makeScene(64);
    const done = queue.run(job("hidden", 8));
    vi.runAllTimers();
    expect(await done).toBe("hidden");
  });

  test("destroyed, it lets go of every job", async () => {
    const { queue, discarded, job } = makeScene();
    const waiting = queue.run(job("waiting", 8));
    queue.destroy();
    await expect(waiting).rejects.toThrow("destroyed");
    expect(discarded).toEqual(["waiting"]);
    await expect(queue.run(job("late", 8))).rejects.toThrow("destroyed");
  });
});
