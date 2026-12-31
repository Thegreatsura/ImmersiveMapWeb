// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * Writes large GPU objects a share at a time: up to `bytesPerFrame` a frame
 * (`pump`, once a frame before anything draws), so a city tile whose models
 * are megabytes spreads over a few frames instead of stalling one. The
 * buffers are made when the job is, and the job is handed over once every
 * byte is written. While one is being written the frames keep coming
 * (`requestFrame`), and where none does, a page in the background, a timer
 * writes on.
 */

/** Bytes to write from a buffer's start. */
export interface GpuWrite {
  readonly buffer: GPUBuffer;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

/** GPU objects made, their contents still to be written. */
export interface GpuUploadJob<T> {
  readonly writes: readonly GpuWrite[];
  /** Hands the objects over, everything written. */
  finish(): T;
  /** Lets go of them instead: the job was called off. */
  discard(): void;
}

interface QueuedJob {
  readonly job: GpuUploadJob<unknown>;
  /** The write under way, and how much of it is done. */
  index: number;
  written: number;
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
  readonly stopListening: () => void;
}

/** How long the queue waits for a frame before it writes without one. */
const frameTimeoutMilliseconds = 250;

export class GpuUploadQueue {
  /** A frame writes this much at most: some 2 ms of copying on a laptop. */
  static readonly defaultBytesPerFrame = 12 * 1024 * 1024;
  private readonly queue: QueuedJob[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private isDestroyed = false;

  constructor(
    private readonly device: GPUDevice,
    private readonly requestFrame: () => void,
    private readonly bytesPerFrame = GpuUploadQueue.defaultBytesPerFrame,
  ) {}

  /** Whether a job is still being written. */
  get isUploading(): boolean {
    return this.queue.length > 0;
  }

  /** The job's objects once the coming frames have written them. Rejects when `signal` aborts or the queue is destroyed first, the objects let go of. */
  run<T>(job: GpuUploadJob<T>, signal?: AbortSignal): Promise<T> {
    if (this.isDestroyed || signal?.aborted === true) {
      job.discard();
      return Promise.reject(signal?.aborted === true ? signal.reason : new Error("the upload queue was destroyed"));
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const at = this.queue.indexOf(queued);
        if (at < 0) return;
        this.queue.splice(at, 1);
        job.discard();
        reject(signal!.reason);
      };
      const queued: QueuedJob = { job, index: 0, written: 0, resolve: resolve as (value: unknown) => void, reject, stopListening: () => signal?.removeEventListener("abort", onAbort) };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.queue.push(queued);
      this.awaitFrame();
    });
  }

  /** Writes up to the frame's share, oldest job first, and hands over every job done. */
  pump(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    let budget = this.bytesPerFrame;
    while (this.queue.length > 0) {
      const queued = this.queue[0]!;
      const write = queued.job.writes[queued.index];
      if (write === undefined) {
        this.queue.shift();
        queued.stopListening();
        queued.resolve(queued.job.finish());
        continue;
      }
      if (budget <= 0) break;
      const remaining = write.bytes.byteLength - queued.written;
      // The GPU is written in whole words.
      const chunk = Math.min(remaining, Math.max(4, Math.floor(budget / 4) * 4));
      this.write(write, queued.written, chunk);
      budget -= chunk;
      queued.written += chunk;
      if (queued.written === write.bytes.byteLength) {
        queued.index++;
        queued.written = 0;
      }
    }
    if (this.queue.length > 0) this.awaitFrame();
  }

  /** Lets go of every job not yet written. */
  destroy(): void {
    this.isDestroyed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const queued of this.queue.splice(0)) {
      queued.stopListening();
      queued.job.discard();
      queued.reject(new Error("the upload queue was destroyed"));
    }
  }

  private awaitFrame(): void {
    this.requestFrame();
    this.timer ??= setTimeout(() => this.pump(), frameTimeoutMilliseconds);
  }

  private write({ buffer, bytes }: GpuWrite, from: number, count: number): void {
    const whole = Math.floor(count / 4) * 4;
    if (whole > 0) this.device.queue.writeBuffer(buffer, from, bytes.buffer, bytes.byteOffset + from, whole);
    if (whole === count) return;
    // The last bytes of a block that is no whole number of words.
    const tail = new Uint8Array(4);
    tail.set(bytes.subarray(from + whole, from + count));
    this.device.queue.writeBuffer(buffer, from + whole, tail);
  }
}
