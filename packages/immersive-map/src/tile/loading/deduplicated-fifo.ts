// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * A bounded FIFO of tiles without duplicates, the Swift `PendingTileQueue`.
 * A request's tiles come most needed first, so a full queue takes no more:
 * what it refuses is needed less than everything that waits.
 */

import { type Tile, tileKey } from "../tile.ts";

export class DeduplicatedTilesFIFO {
  private readonly elements: (Tile | undefined)[];
  private head = 0;
  private tail = 0;
  private size = 0;
  private readonly enqueued = new Set<string>();
  private readonly capacity: number;

  constructor(capacity: number) {
    this.capacity = Math.max(1, capacity);
    this.elements = new Array<Tile | undefined>(this.capacity).fill(undefined);
  }

  get count(): number {
    return this.size;
  }

  /** Puts the tile at the end and says whether it did: false for a tile that already waits, and on a full queue. */
  enqueue(tile: Tile): boolean {
    const key = tileKey(tile);
    if (this.size === this.capacity || this.enqueued.has(key)) return false;
    this.enqueued.add(key);
    this.elements[this.tail] = tile;
    this.tail = (this.tail + 1) % this.capacity;
    this.size++;
    return true;
  }

  dequeue(): Tile | undefined {
    if (this.size === 0) return undefined;
    const tile = this.elements[this.head];
    this.elements[this.head] = undefined;
    this.head = (this.head + 1) % this.capacity;
    this.size--;
    if (tile) this.enqueued.delete(tileKey(tile));
    return tile;
  }

  clear(): void {
    this.elements.fill(undefined);
    this.head = 0;
    this.tail = 0;
    this.size = 0;
    this.enqueued.clear();
  }
}
