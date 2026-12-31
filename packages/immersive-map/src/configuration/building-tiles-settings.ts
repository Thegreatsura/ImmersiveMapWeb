// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { deepFreeze, mergeOptions } from "./deep.ts";
import type { Options } from "./deep.ts";

/**
 * Where the tiles of the map's closer buildings come from: each at an
 * address of its own, or all of them in one PMTiles archive
 * (`ImmersiveMapSettings.buildingTiles`). The map takes zoom 16 of it, one
 * past its own deepest tiles.
 *
 * The buildings are of one format in these tiles and in the map's own: MVT
 * with a layer `buildings` of polygons, from zoom 11 on. At zooms 11 and 12 a tile holds whole blocks stacked by height, already
 * resolved by the server. At zooms 13 and 14 the buildings of a block may be
 * one shape, and one with a model is always a shape of its own. From zoom 15
 * on each building is. A shape's id is its OSM element. Its tags:
 *
 * - `kind`: `building`, or `building_part` for a part of one.
 * - `height`, `min_height`: where it ends and starts, metres over the
 *   ground. Either may be absent.
 * - `model`: the id of the model that stands in for it, letter for letter as
 *   the tile's models have it. Absent for a building with none.
 *
 * Beside the layer a tile may carry the models of its place: a model tile
 * of version 7 of the format, whole, as the field 16 of the tile's message
 * (the core's `model_tile::building_tile`), from zoom 12 on. Beside the
 * models it may carry, as the field 17, the parts its generated houses
 * repeat (a window's surround, a rail, a fire escape), each shape once with
 * the places it stands at (the core's `model_tile::instances`). A reader of
 * vector tiles passes both fields over. A tile with models and no building is
 * a tile like any other.
 */
export type ImmersiveMapBuildingTileSource =
  | {
      /**
       * A tile by its address: a URL over HTTP(S) with `{z}`, `{x}` and
       * `{y}` in it, in the XYZ scheme. HTTP 204 is a tile with no
       * buildings. A query string is sent as written, so a key can live
       * there.
       */
      readonly tileURLTemplate: string;
    }
  | {
      /**
       * One PMTiles v3 archive, read over HTTP(S) range requests. A query
       * string is sent as written, so a key can live there.
       */
      readonly archiveURL: string;
    };

/**
 * How much of the modelled parts the engine takes. A tile may carry
 * the parts its generated houses repeat (a window's surround, a rail, a fire
 * escape), each shape once with the places it stands at, and a house without
 * its parts is drawn by its painted walls.
 *
 * The limits of a tile are checked when the tile loads, and a tile over one
 * of them draws every house of its own painted. The limits of a frame are
 * counted over the tiles drawn with parts, the nearest in view first, and the
 * tiles past one of them keep their houses as the buildings' boxes for that
 * frame. A caster of shadows counts twice, once more for the shadow pass.
 *
 * The hosted tiles keep a tile's triangles and placements under limits of
 * their maker's own (122,880 triangles at the most), so a tile limit under
 * those turns published tiles to their painted walls. Lower the frame's
 * limits for a device that drops frames over a dense street, and raise them
 * where far houses stay boxes on a device with room to spare.
 */
export interface ModelPartLimits {
  /** The triangles the parts of one tile may draw, every placement of a shape counted. A change loads the tiles again. */
  readonly tileTriangles: number;
  /** The placements one tile may hold. A change loads the tiles again. */
  readonly tilePlacements: number;
  /** The distinct shapes one tile may hold. A change loads the tiles again. */
  readonly tileShapes: number;
  /** The bytes the shapes and the placements of one tile may take. A change loads the tiles again. */
  readonly tileBytes: number;
  /** The triangles the parts may draw in one frame. Applies live. */
  readonly frameTriangles: number;
  /** The placements the parts may draw in one frame. Applies live. */
  readonly framePlacements: number;
  /** The draw calls the parts may take in one frame. Applies live. */
  readonly frameDrawCalls: number;
}

/**
 * The map's buildings from zoom 11 on. They come in the map's own tiles,
 * with the models that stand in for some of them, and are drawn with the
 * ground of their tile. The source here adds the closer ones: tiles of zoom
 * 16, of buildings and models alone, that take the place of the map tile's
 * where the view falls, the nearest to the camera, each once it is in.
 * Without a source the map stands no building at all. Under zoom 11 the
 * buildings are painted flat into the ground either way. Whether the models
 * draw is `BuildingModelsSettings`'.
 *
 * A building may name the model that stands in for it. While that model is
 * drawn the building is not, and in every other case it is drawn as any
 * other.
 */
export interface BuildingTilesSettings {
  /**
   * The closer tiles by their address, a URL with `{z}`, `{x}` and `{y}` in it
   * (`ImmersiveMapBuildingTileSource`). Null with no `archiveURL` is a map
   * without buildings from zoom 11 on.
   */
  readonly tileURLTemplate: string | null;
  /** The closer tiles in one PMTiles archive, read in place of the addresses. Null reads the addresses. */
  readonly archiveURL: string | null;
  /**
   * HTTP header fields added to every request, for credentials that travel
   * as headers. Other headers apply live: the tiles are asked for again by
   * them, the ones drawn staying until their new contents are in
   * (`ImmersiveMap.refreshModelTiles`).
   */
  readonly requestHeaders: Readonly<Record<string, string>>;
  /**
   * The GPU memory the loaded closer tiles may hold, their models with
   * them. The tiles in view
   * stay whatever they cost. The ones left behind stay too, for a quick
   * return, until the total passes this budget, and then the longest unused
   * go first.
   */
  readonly memoryBudgetInBytes: number;
  /** The byte quota of the closer tiles kept on disk, where a tile seen before comes back from without the network. */
  readonly diskCacheSizeInBytes: number;
  /** How much of the modelled parts of a tile's houses the engine takes. */
  readonly partLimits: ModelPartLimits;
}

/** The source the settings name, the archive before the addresses, null for none. */
export function buildingTileSource(settings: BuildingTilesSettings): ImmersiveMapBuildingTileSource | null {
  if (settings.archiveURL !== null) return { archiveURL: settings.archiveURL };
  return settings.tileURLTemplate === null ? null : { tileURLTemplate: settings.tileURLTemplate };
}

/** `base` pointed at `source`, with the headers its requests carry. */
export function withBuildingTileSource(
  base: BuildingTilesSettings,
  source: ImmersiveMapBuildingTileSource | null,
  requestHeaders: Readonly<Record<string, string>>,
): BuildingTilesSettings {
  return deepFreeze({
    ...base,
    tileURLTemplate: source !== null && "tileURLTemplate" in source ? source.tileURLTemplate : null,
    archiveURL: source !== null && "archiveURL" in source ? source.archiveURL : null,
    requestHeaders,
  });
}

/** `base` with the limits given set in place, one below zero taken as zero and one that is no number left as it is. */
export function withModelPartLimits(base: BuildingTilesSettings, options: Options<ModelPartLimits>): BuildingTilesSettings {
  const limit = (value: number) => Math.max(value, 0);
  const given = Object.fromEntries(Object.entries(options).filter(([, value]) => typeof value === "number" && !Number.isNaN(value)));
  const partLimits = mergeOptions(base.partLimits, given, {
    tileTriangles: limit,
    tilePlacements: limit,
    tileShapes: limit,
    tileBytes: limit,
    frameTriangles: limit,
    framePlacements: limit,
    frameDrawCalls: limit,
  });
  return deepFreeze({ ...base, partLimits });
}

/** `base` with the fields given set in place. */
export function withBuildingTilesOptions(base: BuildingTilesSettings, options: Options<BuildingTilesSettings>): BuildingTilesSettings {
  return deepFreeze(mergeOptions(base, options));
}
