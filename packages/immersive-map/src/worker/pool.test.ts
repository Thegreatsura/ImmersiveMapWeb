// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, test, vi } from "vitest";
import { WorkerTilePipeline } from "./pool.ts";
import type { ToWorker, WorkerArchives, WorkerSetup } from "./protocol.ts";

/** A worker whose script `behaviour` says: loads and answers `init`, does not load, or throws as it starts. */
class FakeWorker extends EventTarget {
  static behaviour: "ready" | "notLoaded" | "throws" = "ready";
  static made: FakeWorker[] = [];
  readonly posted: ToWorker[] = [];
  constructor() {
    super();
    FakeWorker.made.push(this);
    const behaviour = FakeWorker.behaviour;
    // A script that does not load sends an `error` event with no message; one that throws, with its message.
    if (behaviour === "notLoaded") queueMicrotask(() => this.dispatchEvent(new Event("error", { cancelable: true })));
    if (behaviour === "throws") queueMicrotask(() => this.dispatchEvent(Object.assign(new Event("error", { cancelable: true }), { message: "Uncaught SyntaxError" })));
  }
  postMessage(message: ToWorker): void {
    this.posted.push(message);
    if (message.type === "init" && FakeWorker.behaviour === "ready") queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: { type: "ready" } })));
  }
  terminate(): void {}
}

const archives: WorkerArchives = { archive: new Blob([]), requestHeaders: {}, overviewEnabled: false, overviewURL: "", cacheEnabled: false };
const setup: WorkerSetup = { cache: undefined, parse: {}, glyphs: "baked" };
const tile = { x: 0, y: 0, z: 0 };
/** The smallest module there is: the magic and the version. */
const wasmModule = new WebAssembly.Module(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));

function pipeline(behaviour: typeof FakeWorker.behaviour, workerSetup: WorkerSetup | Promise<WorkerSetup> = setup, module: Promise<WebAssembly.Module> = Promise.resolve(wasmModule)): WorkerTilePipeline {
  FakeWorker.behaviour = behaviour;
  FakeWorker.made = [];
  vi.stubGlobal("Worker", FakeWorker);
  return new WorkerTilePipeline(archives, workerSetup, 2, module);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("WorkerTilePipeline", () => {
  test("is ready once every worker answers its init", async () => {
    await expect(pipeline("ready").ready).resolves.toBeUndefined();
  });

  test("the workers start on the archives at once and take their setup when it comes", async () => {
    let arrive!: (value: WorkerSetup) => void;
    const workers = pipeline("ready", new Promise<WorkerSetup>((resolve) => (arrive = resolve)));
    await Promise.resolve();
    expect(FakeWorker.made.map((made) => made.posted.map((message) => message.type))).toEqual([["start"], ["start"]]);
    arrive(setup);
    await expect(workers.ready).resolves.toBeUndefined();
    expect(FakeWorker.made.map((made) => made.posted.map((message) => message.type))).toEqual([["start", "init"], ["start", "init"]]);
  });

  test("a setup that fails rejects ready", async () => {
    await expect(pipeline("ready", Promise.reject(new Error("no glyphs"))).ready).rejects.toThrow("no glyphs");
  });

  test("a prepared tile lands once what draws it is ready", async () => {
    const workers = pipeline("ready");
    await workers.ready;
    let open!: () => void;
    workers.landing = new Promise<void>((resolve) => (open = resolve));
    const landed: string[] = [];
    workers.materialize = () => {
      landed.push("tile");
      return "materialized";
    };
    const read = workers.readDisk(tile, new AbortController().signal);
    const worker = FakeWorker.made.find((made) => made.posted.some((message) => message.type === "disk"))!;
    const asked = worker.posted.find((message) => message.type === "disk")!;
    worker.dispatchEvent(new MessageEvent("message", { data: { type: "disk", id: asked.id, prepared: { arena: new ArrayBuffer(0), meta: {} } } }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(landed).toEqual([]);
    open();
    await expect(read).resolves.toBe("materialized");
  });

  test.each(["disk", "prepare"])("a cancelled %s tile cannot land in the replacement store", async (stage) => {
    const workers = pipeline("ready");
    await workers.ready;
    let open!: () => void;
    workers.landing = new Promise<void>((resolve) => (open = resolve));
    const materialize = vi.fn(() => "materialized" as const);
    workers.materialize = materialize;
    const controller = new AbortController();
    const pending = stage === "disk"
      ? workers.readDisk(tile, controller.signal)
      : workers.prepare(tile, { handle: { worker: 0, handle: 1 }, etag: undefined }, controller.signal);
    const worker = FakeWorker.made.find((made) => made.posted.some((message) => message.type === stage))!;
    const asked = worker.posted.find((message) => message.type === "disk" || message.type === "prepare")!;
    worker.dispatchEvent(new MessageEvent("message", { data: {
      type: stage, id: asked.id, prepared: { arena: new ArrayBuffer(0), meta: {} }, timings: { parse: 1 },
    } }));
    await Promise.resolve();
    controller.abort();
    open();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(materialize).not.toHaveBeenCalled();
  });

  test("a worker whose script does not load rejects ready, saying why, in place of never settling", async () => {
    await expect(pipeline("notLoaded").ready).rejects.toThrow(/tile worker's script did not load.*build\.lib.*base/);
  });

  test("a worker whose script throws rejects ready with the script's error", async () => {
    await expect(pipeline("throws").ready).rejects.toThrow("ImmersiveMap: the tile worker failed: Uncaught SyntaxError");
  });

  test("a worker that fails after it is ready rejects its calls on their way and the later ones", async () => {
    const workers = pipeline("ready");
    await workers.ready;
    const signal = new AbortController().signal;
    const onTheWay = workers.download(tile, signal);
    const worker = FakeWorker.made.find((made) => made.posted.some((message) => message.type === "download"))!;
    worker.dispatchEvent(Object.assign(new Event("error", { cancelable: true }), { message: "out of memory" }));
    await expect(onTheWay).rejects.toThrow("out of memory");
    await expect(workers.download(tile, signal)).rejects.toThrow("out of memory");
  });

  test("the building source goes to every worker, and a tile's loads to one of them", async () => {
    const workers = pipeline("ready");
    await workers.ready;
    const source = { source: { tileURLTemplate: "https://tiles.example.com/{z}/{x}/{y}.mvt" }, base: "https://example.com/", requestHeaders: {}, identity: "b1", diskCacheSizeInBytes: 0 };
    workers.setBuildingSource(source);
    expect(FakeWorker.made.map((made) => made.posted.at(-1))).toEqual([{ type: "buildingSource", source }, { type: "buildingSource", source }]);
    const loads = [workers.loadBuilding(tile), workers.loadBuilding(tile)];
    const asked = FakeWorker.made.map((made) => made.posted.filter((message) => message.type === "building"));
    expect(asked.map((messages) => messages.length).sort()).toEqual([0, 2]);
    const worker = FakeWorker.made[asked[0]!.length === 2 ? 0 : 1]!;
    for (const message of asked.flat()) worker.dispatchEvent(new MessageEvent("message", { data: { type: "building", id: (message as { id: number }).id, answer: { kind: "missing" } } }));
    await expect(Promise.all(loads)).resolves.toEqual([{ kind: "missing" }, { kind: "missing" }]);
    // After a refresh: the source is asked past what it answered before, by the ETag of the tile held.
    workers.setBuildingSource(source, true);
    expect(FakeWorker.made.map((made) => made.posted.at(-1))).toEqual([{ type: "buildingSource", source, revalidates: true }, { type: "buildingSource", source, revalidates: true }]);
    void workers.loadBuilding(tile, { sourceETag: '"t1"' });
    expect(worker.posted.at(-1)).toMatchObject({ type: "building", tile, held: { sourceETag: '"t1"' } });
  });

  test("every worker starts on the one module, once it is compiled", async () => {
    let compiled!: (module: WebAssembly.Module) => void;
    const workers = pipeline("ready", setup, new Promise((resolve) => (compiled = resolve)));
    await Promise.resolve();
    expect(FakeWorker.made.map((made) => made.posted)).toEqual([[], []]);
    compiled(wasmModule);
    await workers.ready;
    for (const made of FakeWorker.made) {
      expect(made.posted.map((message) => message.type)).toEqual(["start", "init"]);
      expect((made.posted[0] as Extract<ToWorker, { type: "start" }>).wasmModule).toBe(wasmModule);
    }
  });

  test("a module that does not load rejects ready and every tile, the ones on their way too", async () => {
    let fail!: (error: Error) => void;
    const workers = pipeline("ready", setup, new Promise((_, reject) => (fail = reject)));
    const signal = new AbortController().signal;
    const onTheWay = workers.download(tile, signal);
    fail(new Error("HTTP 404"));
    await expect(workers.ready).rejects.toThrow("HTTP 404");
    await expect(onTheWay).rejects.toThrow("HTTP 404");
    await expect(workers.download(tile, signal)).rejects.toThrow("HTTP 404");
  });
});
