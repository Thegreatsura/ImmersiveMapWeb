// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import type { Tile } from "../../tile.ts";
import { type VersionedTileContents, type VersionedTileLoad, VersionedTileLoadFailure, VersionedTileStore, type VersionedTileStoreOptions } from "./versioned-tile-store.ts";

/**
 * Swift `VersionedTileStoreTests`: a wanted tile loads and is
 * answered on a later frame, an empty tile is asked for once, a failed one
 * again after a pause, and the tiles the camera has left go when the budget
 * is passed. The loads are promises the test settles, and every check waits
 * for the store's own `invalidate`, never for time.
 */

const tileA: Tile = { x: 9904, y: 5121, z: 14 };
const tileB: Tile = { x: 9905, y: 5121, z: 14 };

class FakeTile implements VersionedTileContents {
  destroyed = false;
  constructor(
    readonly tile: Tile,
    readonly costInBytes = 100,
  ) {}
  destroy(): void {
    this.destroyed = true;
  }
}

/** A store whose invalidations a test can wait for, one by one. */
function makeStore(load: VersionedTileLoad<FakeTile>, options: Partial<VersionedTileStoreOptions<FakeTile>> = {}) {
  let count = 0;
  const waiters: { target: number; resolve: () => void }[] = [];
  const scheduled: { seconds: number; body: () => void }[] = [];
  const warnings: string[] = [];
  const store = new VersionedTileStore<FakeTile>({
    costLimitBytes: 1 << 20,
    load,
    ...options,
    invalidate: () => {
      count++;
      for (const waiter of waiters.filter((w) => w.target <= count)) waiter.resolve();
    },
    schedule: (seconds, body) => scheduled.push({ seconds, body }),
    warn: (message) => warnings.push(message),
  });
  const invalidations = (target: number) =>
    target <= count ? Promise.resolve() : new Promise<void>((resolve) => waiters.push({ target, resolve }));
  return { store, invalidations, scheduled, warnings };
}

const tileLoad: VersionedTileLoad<FakeTile> = (tile) => Promise.resolve({ kind: "contents", contents: new FakeTile(tile) });

describe("VersionedTileStore", () => {
  it("loads a wanted tile and answers it on a later frame", async () => {
    const { store, invalidations } = makeStore(tileLoad);
    const first = store.contents([tileA]);
    expect(first.ready).toEqual([]);
    expect(first.pending).toEqual([tileA]);
    await invalidations(1);
    const second = store.contents([tileA]);
    expect(second.ready.map((m) => m.tile)).toEqual([tileA]);
    expect(second.pending).toEqual([]);
  });

  it("asks for a tile the source does not hold once", async () => {
    let loads = 0;
    const { store, invalidations } = makeStore(() => {
      loads++;
      return Promise.resolve({ kind: "missing" });
    });
    store.contents([tileA]);
    await invalidations(1);
    for (let i = 0; i < 3; i++) expect(store.contents([tileA])).toEqual({ ready: [], pending: [] });
    expect(loads).toBe(1);
  });

  it("asks for a tile of a zoom the source lacks once", async () => {
    const coarse: Tile = { x: 2476, y: 1280, z: 12 };
    const { store, invalidations } = makeStore((tile) => Promise.resolve(tile.z === 14 ? { kind: "missing" } : { kind: "zoomMissing" }));
    store.contents([tileA, coarse]);
    await invalidations(2);
    expect(store.contents([coarse]).pending).toEqual([]);
  });

  it("answers a tile of another zoom only if it is loaded, and holds it for the frame that draws it", async () => {
    const { store, invalidations } = makeStore(tileLoad, { costLimitBytes: 1 });
    expect(store.heldContents(tileA)).toBeUndefined();
    // Nothing was loaded for the asking.
    expect(store.contents([tileB]).pending).toEqual([tileB]);

    store.contents([tileA, tileB]);
    await invalidations(2);
    store.contents([tileB]);
    expect(store.heldContents(tileA)?.tile).toEqual(tileA);
    store.evict();
    // Held past the budget for the frame.
    expect(store.residentTiles).toEqual(new Set(["14/9904/5121", "14/9905/5121"]));

    store.contents([tileB]);
    store.evict();
    // Released once no frame holds it.
    expect([...store.residentTiles]).toEqual(["14/9905/5121"]);
  });

  it("releases a tile left behind past the budget, never a wanted one", async () => {
    const { store, invalidations } = makeStore(tileLoad, { costLimitBytes: 1 });
    store.contents([tileA, tileB]);
    await invalidations(2);
    // Both are wanted, so both stay over the budget.
    const both = store.contents([tileA, tileB]).ready;
    expect(both.length).toBe(2);
    store.contents([tileB]);
    store.evict();
    expect([...store.residentTiles]).toEqual(["14/9905/5121"]);
    expect(both[0]!.destroyed).toBe(true);
    expect(both[1]!.destroyed).toBe(false);
    expect(store.contents([tileB]).ready.length).toBe(1);
  });

  it("releases what the last frame did not want on a memory warning", async () => {
    const { store, invalidations } = makeStore(tileLoad, { costLimitBytes: 1 << 30 });
    store.contents([tileA, tileB]);
    await invalidations(2);
    store.contents([tileA]);
    store.evict();
    // Inside the budget nothing goes.
    expect(store.residentTiles.size).toBe(2);
    store.handleMemoryWarning();
    expect([...store.residentTiles]).toEqual(["14/9904/5121"]);
  });

  it("asks for a failed tile again after a pause", async () => {
    let loads = 0;
    let clock = 1000;
    const { store, invalidations, scheduled } = makeStore(
      (tile) => {
        loads++;
        if (loads === 1) return Promise.reject(new VersionedTileLoadFailure("unavailable", "offline"));
        return Promise.resolve({ kind: "contents", contents: new FakeTile(tile) });
      },
      { now: () => clock },
    );
    store.contents([tileA]);
    await invalidations(1);
    const duringPause = store.contents([tileA]);
    expect(duringPause.ready).toEqual([]);
    // A tile waiting out its pause is not on its way.
    expect(duringPause.pending).toEqual([]);
    expect(loads).toBe(1);
    // The end of the pause asks for a frame.
    expect(scheduled.map((s) => s.seconds)).toEqual([VersionedTileStore.retryBaseDelay]);
    clock += VersionedTileStore.retryBaseDelay + 1;
    expect(store.contents([tileA]).pending).toEqual([tileA]);
    await invalidations(2);
    expect(store.contents([tileA]).ready.length).toBe(1);
    expect(loads).toBe(2);
  });

  it("lengthens the pause with every failure, up to the maximum", async () => {
    let clock = 0;
    const { store, invalidations, scheduled } = makeStore(() => Promise.reject(new VersionedTileLoadFailure("unavailable", "offline")), { now: () => clock });
    for (let attempt = 1; attempt <= 6; attempt++) {
      store.contents([tileA]);
      await invalidations(attempt);
      clock += VersionedTileStore.retryMaximumDelay + 1;
    }
    expect(scheduled.map((s) => s.seconds)).toEqual([5, 10, 20, 40, 60, 60]);
  });

  it("does not ask again for a tile that cannot be read, and reports it", async () => {
    let loads = 0;
    const { store, invalidations, warnings } = makeStore(() => {
      loads++;
      return Promise.reject(new VersionedTileLoadFailure("unreadable", "badMagic"));
    }, { notice: ({ z, x, y }, { kind, reason }) => `${z}/${x}/${y} ${kind}: ${reason}` });
    store.contents([tileA]);
    await invalidations(1);
    expect(store.contents([tileA])).toEqual({ ready: [], pending: [] });
    expect(loads).toBe(1);
    expect(warnings).toEqual(["14/9904/5121 unreadable: badMagic"]);
  });

  it("loads no more than the limit at once, in the order the frame names them", async () => {
    const started: Tile[] = [];
    const gates: (() => void)[] = [];
    const { store, invalidations } = makeStore((tile) => {
      started.push(tile);
      return new Promise((resolve) => gates.push(() => resolve({ kind: "missing" })));
    });
    const wanted = Array.from({ length: 6 }, (_, i) => ({ x: 9900 + i, y: 5121, z: 14 }));
    expect(store.contents(wanted).pending.length).toBe(6);
    // Asking again starts nothing more.
    expect(store.contents(wanted).pending.length).toBe(6);
    expect(started).toEqual(wanted.slice(0, VersionedTileStore.maximumConcurrentLoads));
    for (const open of gates.splice(0)) open();
    await invalidations(VersionedTileStore.maximumConcurrentLoads);
    // The two that waited start now.
    expect(store.contents(wanted).pending.length).toBe(2);
    for (const open of gates.splice(0)) open();
    await invalidations(6);
    expect(store.contents(wanted).pending.length).toBe(0);
    expect(started).toEqual(wanted);
  });

  it("destroys a tile that arrives after the store was destroyed", async () => {
    let open: (() => void) | undefined;
    const arrived = new FakeTile(tileA);
    const { store } = makeStore(() => new Promise((resolve) => (open = () => resolve({ kind: "contents", contents: arrived }))));
    store.contents([tileA]);
    store.destroy();
    open!();
    await Promise.resolve();
    await Promise.resolve();
    expect(arrived.destroyed).toBe(true);
  });

  it("comes back to a host that names its time no sooner (HTTP 429)", async () => {
    let loads = 0;
    let clock = 0;
    const { store, invalidations, scheduled } = makeStore(
      () => {
        loads++;
        return Promise.reject(new VersionedTileLoadFailure("unavailable", "HTTP 429", 90));
      },
      { now: () => clock },
    );
    store.contents([tileA]);
    await invalidations(1);
    expect(scheduled.map((s) => s.seconds)).toEqual([90]);
    clock = 89;
    store.contents([tileA]);
    expect(loads).toBe(1);
    clock = 90;
    store.contents([tileA]);
    expect(loads).toBe(2);
  });

  it("asks at once for what failed when the network is back", async () => {
    let loads = 0;
    const { store, invalidations } = makeStore(() => {
      loads++;
      return Promise.reject(new VersionedTileLoadFailure("unavailable", "offline"));
    });
    store.contents([tileA]);
    await invalidations(1);
    store.networkDidReturn();
    await invalidations(2);
    expect(store.contents([tileA]).pending).toEqual([tileA]);
    expect(loads).toBe(2);
  });

  it("runs as many loads at once as it is told", () => {
    let loads = 0;
    const { store } = makeStore(
      () => {
        loads++;
        return new Promise(() => undefined);
      },
      { concurrentLoads: 2 },
    );
    store.contents([tileA, tileB, { x: 9906, y: 5121, z: 14 }]);
    expect(loads).toBe(2);
  });

  it("draws the tiles of the store before it until its own are in", async () => {
    const first = makeStore(tileLoad);
    first.store.contents([tileA, tileB]);
    await first.invalidations(2);
    const old = first.store.contents([tileA, tileB]).ready;

    const { store, invalidations } = makeStore(tileLoad, { predecessor: first.store });
    first.store.destroy();
    expect(store.drawableTiles()).toEqual([tileA, tileB]);
    const taken = store.contents([tileA]);
    expect(taken.ready).toEqual([old[0]]);
    expect(taken.pending, "its own is still asked for").toEqual([tileA]);
    expect(old.map((t) => t.destroyed)).toEqual([false, false]);
    await invalidations(1);
    const own = store.contents([tileA]).ready;
    expect(own[0]).not.toBe(old[0]);
    expect(old.map((t) => t.destroyed), "every wanted tile is its own").toEqual([true, true]);
    expect(store.drawableTiles()).toEqual([tileA]);
  });

  it("tells an empty tile from one on its way", async () => {
    const { store, invalidations } = makeStore(() => Promise.resolve({ kind: "missing" }));
    store.contents([tileA]);
    expect(store.isKnownEmpty(tileA)).toBe(false);
    await invalidations(1);
    expect(store.isKnownEmpty(tileA)).toBe(true);
    expect(store.isKnownEmpty(tileB)).toBe(false);
  });
});

describe("a refresh of the store", () => {
  type Outcome = Awaited<ReturnType<VersionedTileLoad<FakeTile>>>;

  /** A store whose every load waits for the test to answer it. */
  function makeRefreshing(options: Partial<VersionedTileStoreOptions<FakeTile>> = {}) {
    const loads: { tile: Tile; held: FakeTile | undefined; answer: (outcome: Outcome | Error) => Promise<void> }[] = [];
    const made = makeStore(
      (tile, held) =>
        new Promise((resolve, reject) => {
          const answer = async (outcome: Outcome | Error): Promise<void> => {
            if (outcome instanceof Error) reject(outcome);
            else resolve(outcome);
            await settled();
          };
          loads.push({ tile, held, answer });
        }),
      options,
    );
    return { ...made, loads };
  }

  /** Every promise already answered has run what waits for it. */
  const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  /** What the promise resolved with by now, `undefined` while it waits. */
  function watch<T>(promise: Promise<T>): () => T | undefined {
    let value: T | undefined;
    void promise.then((v) => (value = v));
    return () => value;
  }

  const contentsOf = (contents: FakeTile): Outcome => ({ kind: "contents", contents });

  /** A store holding `tiles`, each loaded once. */
  async function makeHolding(tiles: readonly Tile[], options: Partial<VersionedTileStoreOptions<FakeTile>> = {}) {
    const made = makeRefreshing(options);
    made.store.contents(tiles);
    const old = tiles.map((tile) => new FakeTile(tile));
    for (const [i, load] of made.loads.splice(0).entries()) await load.answer(contentsOf(old[i]!));
    return { ...made, old };
  }

  it("draws the old contents until the new are in, and ends on the frame that draws them", async () => {
    const { store, loads, old } = await makeHolding([tileA]);
    const outcome = watch(store.refresh());
    expect(loads, "a frame asks").toEqual([]);
    expect(store.contents([tileA])).toEqual({ ready: old, pending: [] });
    expect(loads[0]!.held).toBe(old[0]);
    expect(store.contents([tileA]).ready).toEqual(old);
    expect(loads.length).toBe(1);
    expect(old[0]!.destroyed).toBe(false);

    const next = new FakeTile(tileA);
    await loads[0]!.answer(contentsOf(next));
    expect(old[0]!.destroyed).toBe(true);
    expect(outcome(), "no frame has drawn them yet").toBeUndefined();
    expect(store.contents([tileA]).ready).toEqual([next]);
    await settled();
    expect(outcome()).toBe("current");
    expect(store.residentCostInBytes).toBe(100);
    store.contents([tileA]);
    expect(loads.length, "asked once").toBe(1);
  });

  it("asks again for the tiles named alone", async () => {
    const { store, loads, old } = await makeHolding([tileA, tileB]);
    const refreshed = store.refreshTiles([tileB]);
    store.contents([tileA, tileB]);
    expect(loads.map((load) => load.tile)).toEqual([tileB]);
    const next = new FakeTile(tileB);
    await loads[0]!.answer(contentsOf(next));
    expect(store.contents([tileA, tileB]).ready).toEqual([old[0], next]);
    expect(await refreshed).toBe("current");
    expect(old[0]!.destroyed).toBe(false);
  });

  it("keeps what has not changed", async () => {
    const { store, loads, old } = await makeHolding([tileA]);
    const refreshed = store.refresh();
    store.contents([tileA]);
    await loads[0]!.answer({ kind: "unchanged" });
    expect(store.contents([tileA]).ready).toEqual(old);
    expect(await refreshed).toBe("current");
    expect(old[0]!.destroyed).toBe(false);
  });

  it("lets go of a tile the source has no more", async () => {
    const { store, loads, old } = await makeHolding([tileA]);
    const refreshed = store.refresh();
    store.contents([tileA]);
    await loads[0]!.answer({ kind: "missing" });
    expect(old[0]!.destroyed).toBe(true);
    expect(store.contents([tileA])).toEqual({ ready: [], pending: [] });
    expect(store.isKnownEmpty(tileA)).toBe(true);
    expect(await refreshed).toBe("current");
  });

  it("keeps a tile that could not be asked for, says so, and asks again after the pause", async () => {
    let clock = 0;
    const { store, loads, old, scheduled } = await makeHolding([tileA, tileB], { now: () => clock });
    const refreshed = store.refresh();
    store.contents([tileA, tileB]);
    await loads[0]!.answer(new VersionedTileLoadFailure("unavailable", "offline"));
    await loads[1]!.answer({ kind: "unchanged" });
    expect(store.contents([tileA, tileB]).ready).toEqual(old);
    expect(await refreshed).toBe("incomplete");
    expect(scheduled.map((s) => s.seconds)).toEqual([VersionedTileStore.retryBaseDelay]);
    expect(loads.length).toBe(2);
    clock += VersionedTileStore.retryBaseDelay;
    store.contents([tileA, tileB]);
    expect(loads.length).toBe(3);
    // Another refresh does not wait for a pause.
    await loads[2]!.answer(new VersionedTileLoadFailure("unavailable", "offline"));
    void store.refresh();
    store.contents([tileA, tileB]);
    expect(loads.length).toBe(5);
  });

  it("keeps a tile whose new bytes cannot be read, not asked for again until the next refresh", async () => {
    let clock = 0;
    const { store, loads, old, scheduled } = await makeHolding([tileA], { now: () => clock });
    const refreshed = store.refresh();
    store.contents([tileA]);
    await loads[0]!.answer(new VersionedTileLoadFailure("unreadable", "badMagic"));
    expect(store.contents([tileA]).ready).toEqual(old);
    expect(await refreshed).toBe("incomplete");
    clock = 1e6;
    store.contents([tileA]);
    expect(loads.length).toBe(1);
    expect(scheduled).toEqual([]);
    void store.refresh();
    store.contents([tileA]);
    expect(loads.length).toBe(2);
  });

  it("draws a copy the source could not be asked about, and does not call it current", async () => {
    const { store, loads } = makeRefreshing();
    const refreshed = store.refresh();
    expect(store.contents([tileA]).pending).toEqual([tileA]);
    const copy = new FakeTile(tileA);
    await loads[0]!.answer({ kind: "contents", contents: copy, isConfirmed: false });
    expect(store.contents([tileA]).ready).toEqual([copy]);
    expect(await refreshed).toBe("incomplete");
  });

  it("asks for the empty tiles too, empty until they have something", async () => {
    const { store, loads } = makeRefreshing();
    store.contents([tileA]);
    await loads[0]!.answer({ kind: "missing" });
    const refreshed = store.refresh();
    expect(store.contents([tileA]), "not on its way: nothing stands in for it").toEqual({ ready: [], pending: [] });
    const filled = new FakeTile(tileA);
    await loads[1]!.answer(contentsOf(filled));
    expect(store.contents([tileA]).ready).toEqual([filled]);
    expect(store.isKnownEmpty(tileA)).toBe(false);
    expect(store.isNewlyFilled(tileA)).toBe(true);
    expect(await refreshed).toBe("current");
    store.contents([tileA]);
    expect(store.isNewlyFilled(tileA)).toBe(false);
  });

  it("asks again when another refresh comes during it, and both end together", async () => {
    const { store, loads, old } = await makeHolding([tileA]);
    const first = watch(store.refresh());
    store.contents([tileA]);
    const second = watch(store.refresh());
    // Of a time before the second: drawn, being newer than what was, and asked for again.
    const middle = new FakeTile(tileA);
    await loads[0]!.answer(contentsOf(middle));
    expect(store.contents([tileA]).ready).toEqual([middle]);
    expect(old[0]!.destroyed).toBe(true);
    await settled();
    expect([first(), second()]).toEqual([undefined, undefined]);
    expect(loads[1]!.held).toBe(middle);
    const last = new FakeTile(tileA);
    await loads[1]!.answer(contentsOf(last));
    expect(store.contents([tileA]).ready).toEqual([last]);
    await settled();
    expect([first(), second()]).toEqual(["current", "current"]);
    expect(middle.destroyed).toBe(true);
  });

  it("does not count the failure of a load from before it", async () => {
    const { store, loads } = await makeHolding([tileA]);
    void store.refresh();
    store.contents([tileA]);
    const outcome = watch(store.refresh());
    await loads[0]!.answer(new VersionedTileLoadFailure("unavailable", "offline"));
    store.contents([tileA]);
    expect(loads.length).toBe(2);
    await loads[1]!.answer({ kind: "unchanged" });
    store.contents([tileA]);
    await settled();
    expect(outcome()).toBe("current");
  });

  it("does not take a first load that began before it for the source's", async () => {
    const { store, loads } = makeRefreshing();
    store.contents([tileA]);
    const outcome = watch(store.refresh());
    const early = new FakeTile(tileA);
    await loads[0]!.answer(contentsOf(early));
    expect(store.contents([tileA]).ready).toEqual([early]);
    await settled();
    expect(outcome()).toBeUndefined();
    await loads[1]!.answer({ kind: "unchanged" });
    store.contents([tileA]);
    await settled();
    expect(outcome()).toBe("current");
  });

  it("lets go of the tiles the camera has left, so none comes back as it was", async () => {
    const { store, loads, old } = await makeHolding([tileA, tileB]);
    store.contents([tileA]);
    const refreshed = store.refresh();
    store.contents([tileA]);
    expect(old.map((t) => t.destroyed)).toEqual([false, true]);
    expect(store.heldContents(tileB)).toBeUndefined();
    await loads[0]!.answer({ kind: "unchanged" });
    store.contents([tileA]);
    expect(await refreshed).toBe("current");
    expect(store.contents([tileB]).pending, "loaded anew").toEqual([tileB]);
    expect(loads[1]!.held).toBeUndefined();
  });

  it("ends at once with nothing in view", async () => {
    const { store } = await makeHolding([tileA]);
    const refreshed = store.refresh();
    store.contents([]);
    expect(await refreshed).toBe("current");
  });

  it("asks no more tiles at once than the store loads", async () => {
    const { store, loads } = await makeHolding([tileA, tileB], { concurrentLoads: 2 });
    void store.refresh();
    store.contents([tileA, tileB, { x: 9906, y: 5121, z: 14 }]);
    expect(loads.length).toBe(2);
  });

  it("is released with the store, and what lands after goes", async () => {
    const { store, loads, old } = await makeHolding([tileA]);
    const refreshed = store.refresh();
    store.contents([tileA]);
    store.destroy();
    expect(await refreshed).toBe("released");
    const late = new FakeTile(tileA);
    await loads[0]!.answer(contentsOf(late));
    expect([old[0]!.destroyed, late.destroyed]).toEqual([true, true]);
    expect(await store.refresh()).toBe("released");
  });
});
