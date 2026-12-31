// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { ImmersiveMapAttribution } from "./attribution.ts";

/**
 * The hosted ImmersiveMap tiles: vector tiles built from OpenStreetMap data,
 * under ODbL, each with the ground, the names, the buildings and the models
 * of its place. A map of the style files
 * the engine ships renders with them, `.modelArchive(null)` leaves the
 * models out and `.buildingTiles(null)` the buildings. The ground
 * relief on Mapterhorn's open terrain is off until a map asks for it
 * (`.groundRelief({ isEnabled: true })`, `ImmersiveMapTerrainSource.mapterhorn`).
 * Pointing the map elsewhere is one
 * `.tileURLTemplate(template, maximumZoom, headers)`,
 * `.tileArchive(url, headers)`, `.buildingTiles(source, headers)`,
 * `.modelTileURLTemplate(template, headers)` or `.modelArchive(url, headers)`
 * call.
 */
export const ImmersiveMapTilesService = Object.freeze({
  /**
   * The hosted vector tiles by address, what a map of the style files the
   * engine ships reads: zooms 0 to 15 are the map, and zoom 16 holds
   * buildings and models alone (`buildingTileURLTemplate`). The address is
   * one for good: a new planet comes under it, and an engine already out
   * reads it. A map tile the engine keeps on disk is not asked about again,
   * so it stays as it was until the cache lets it go (`contentRevision`
   * drops them all). The closer buildings are asked about once a session.
   */
  tileURLTemplate: "https://tiles.immersivemap.dev/map/{z}/{x}/{y}.mvt",

  /**
   * A planet as one PMTiles archive, for a map that reads it by byte
   * ranges (`.tileArchive(ImmersiveMapTilesService.tileArchiveURL)`). The file name carries the planet's date:
   * a new planet is a new URL, which starts new cache namespaces. An
   * archive may also be overwritten under one fixed name: the engine
   * tells the uploads apart by the ETag the host gives the file, and
   * parses again the tiles it kept from the older one.
   *
   * Its deepest zoom, 16, has no ground. The engine knows that of this
   * address, and of an archive given as the map's and as the buildings'
   * both. A copy given as the map's alone needs `tileMaximumZoomLevel(15)`.
   */
  tileArchiveURL: "https://tiles.immersivemap.dev/20261231.pmtiles",

  /**
   * The deepest zoom the hosted tiles ship: the depth a map plans by
   * before it has read any archive's header
   * (`TileSettings.CoverageSettings`, `provisionalMaximumZoomLevel`).
   */
  maximumTileZoomLevel: 15,

  /**
   * The tiles of the hosted building models by address, at zooms 12 to 17,
   * what the style files the engine ships name
   * (`ModelArchiveSettings.tileURLTemplate`). No map reads them: the models
   * come in the map's tiles, and naming this address turns them on.
   */
  modelTileURLTemplate: "https://tiles.immersivemap.dev/models/{z}/{x}/{y}.tile",

  /**
   * The hosted closer buildings by address, zoom 16, with their models
   * (`ImmersiveMapBuildingTileSource`): the same tiles as
   * `tileURLTemplate`, one zoom past the map's. HTTP 204 is a tile with
   * neither, and each tile carries an ETag that a later request sends back.
   */
  buildingTileURLTemplate: "https://tiles.immersivemap.dev/map/{z}/{x}/{y}.mvt",

  /**
   * Manual "invalidate every cached tile" lever: bump to force all clients
   * to re-fetch and re-parse. A new planet under `tileURLTemplate` reaches
   * the tiles kept on disk by it alone. An archive at a new URL does not
   * need a bump, the URL is in the cache identity already
   * (`preparedTileCacheNamespace`).
   */
  contentRevision: 4,

  /**
   * The credit the data requires: OpenStreetMap, per ODbL, for the
   * hosted archive, with the link carrying the full story. The overview
   * the engine ships and the relief's terrain add their own credits to
   * the line (`ImmersiveMapSettings.resolvedAttribution`).
   */
  attribution: ImmersiveMapAttribution.single("© OpenStreetMap", "https://www.openstreetmap.org/copyright"),
});
