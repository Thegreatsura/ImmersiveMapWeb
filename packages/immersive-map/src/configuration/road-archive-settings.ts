// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { deepFreeze, mergeOptions } from "./deep.ts";
import type { Options } from "./deep.ts";

/** A colour, RGB in 0...1. */
type Rgb = readonly [number, number, number];

/**
 * What the surfaces of a road tile are made of, each by the code a tile
 * names it by, and its colour by day: the night darkens them with the
 * models' walls.
 */
export interface RoadMaterialColors {
  /** Code 0: the deck of a road. */
  readonly asphalt: Rgb;
  /** Code 1: a deck of bare concrete. */
  readonly concreteDeck: Rgb;
  /** Code 2: a deck of boards, a promenade's. */
  readonly boards: Rgb;
  /** Code 3: a cycle lane. */
  readonly cycleLane: Rgb;
  /** Code 4: the body of a bridge, its underside and its sides. */
  readonly body: Rgb;
  /** Code 5: a rail or a barrier. */
  readonly rail: Rgb;
  /** Code 6: a pier. */
  readonly pier: Rgb;
  /** Code 7: steel, a truss or a girder. */
  readonly steel: Rgb;
  /** Code 8: stone, a tower or an abutment. */
  readonly stone: Rgb;
  /** Code 9: a cable. */
  readonly cable: Rgb;
  /** Code 10: a road under the ground, drawn as a pale deck on it. */
  readonly tunnel: Rgb;
}

/** The paints of the markings, each by the code a line, a mark or a hatch names it by. */
export interface RoadPaintColors {
  /** Code 0. */
  readonly white: Rgb;
  /** Code 1. */
  readonly yellow: Rgb;
}

/** The materials in the order of their codes. */
export const roadMaterialCodes: readonly (keyof RoadMaterialColors)[] = Object.freeze(["asphalt", "concreteDeck", "boards", "cycleLane", "body", "rail", "pier", "steel", "stone", "cable", "tunnel"]);

/** The paints in the order of their codes. */
export const roadPaintCodes: readonly (keyof RoadPaintColors)[] = Object.freeze(["white", "yellow"]);

/**
 * The roads as meshes: the decks of the streets and the bridges with what
 * holds them up, lit and shadowed with the buildings and the models, and
 * the markings painted on the decks. They come from tiles of their own
 * (road tiles), asked for apart from the map's.
 *
 * There are road tiles at zooms 13 to 16, lighter in the coarser ones, and
 * they follow the map's rings as the models do. A road tile of zooms 14 to
 * 16 holds every road of its square, so while one is drawn the map draws no
 * flat road of its own inside that square, and draws them again in the
 * frame the tile is gone. A road tile of zoom 13 holds the bridges of its
 * square alone, so the map's own flat roads draw under it. Where there is
 * no road tile, and with no source named, the map's own flat roads draw as
 * ever. The roads draw on the flat map only.
 */
export interface RoadArchiveSettings {
  /**
   * The tiles as one PMTiles v3 archive, over HTTP(S) range requests. A
   * query string is sent as written, so a key can live there. Null, for
   * none, as in the day's file.
   */
  readonly archiveURL: string | null;
  /**
   * The tiles by address: a URL over HTTP(S) with `{z}`, `{x}` and `{y}` in
   * it, in the XYZ scheme, asked for at zooms 13 to 16. Null, for none. Read
   * unless `archiveURL` names an archive. HTTP 204 is a tile with no roads.
   */
  readonly tileURLTemplate: string | null;
  /** HTTP header fields added to every request, for credentials that travel as headers. */
  readonly requestHeaders: Readonly<Record<string, string>>;
  /**
   * The GPU memory the loaded road tiles may hold. The tiles in view stay
   * whatever they cost, and the ones left behind go, the longest unused
   * first, once the total passes this budget.
   */
  readonly memoryBudgetInBytes: number;
  /** The byte quota of the road tiles kept on disk, where a tile seen before comes back from without the network. */
  readonly diskCacheSizeInBytes: number;
  /**
   * Whether the roads draw. Off, no road tile is asked for or drawn and the
   * map's own flat roads draw, the source staying named. Applies live.
   */
  readonly isEnabled: boolean;
  /** The camera zoom the roads draw from. There are no road tiles under zoom 13. Applies live. */
  readonly minimumZoom: number;
  /**
   * How many zooms coarser the roads' tiles are for each doubling of their
   * distance from the camera's eye, as the models'
   * (`ModelArchiveSettings.distanceZoomDrop`). The coarsest is zoom 13.
   * Applies live.
   */
  readonly distanceZoomDrop: number;
  /** The colour of each material a road tile names. Applies live. */
  readonly materials: RoadMaterialColors;
  /** The colour of each paint a marking names. Applies live. */
  readonly paints: RoadPaintColors;
}

/** Whether the settings name a source of road tiles and the roads are on. */
export function hasRoadTiles(settings: RoadArchiveSettings): boolean {
  return settings.isEnabled && (settings.archiveURL !== null || settings.tileURLTemplate !== null);
}

/** `base` with the fields given set in place. */
export function withRoadArchiveOptions(base: RoadArchiveSettings, options: Options<RoadArchiveSettings>): RoadArchiveSettings {
  return deepFreeze(mergeOptions(base, options));
}
