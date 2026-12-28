// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { ImmersiveMapAttribution } from "./attribution.ts";

/**
 * The hosted ImmersiveMap tiles: vector tiles built from OpenStreetMap data,
 * under ODbL, the tiles of the buildings from zoom 13 on, and the tiles of
 * building models, each at an address of its own. A map of the style files
 * the engine ships renders with all three, `.modelArchive(null)` leaves the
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
   * engine ships reads. The
   * planet's date is in it, so a tile never changes under its address, and
   * the CDN and the browser keep it for good: a new planet is a new
   * template, which starts new cache namespaces.
   */
  tileURLTemplate: "https://tiles.immersivemap.dev/20260922/{z}/{x}/{y}.mvt",

  /**
   * The same planet as one PMTiles archive, for a map that reads it by byte
   * ranges (`.tileArchive(ImmersiveMapTilesService.tileArchiveURL)`). The file name carries the planet's date:
   * a new planet is a new URL, which starts new cache namespaces. An
   * archive may also be overwritten under one fixed name: the engine
   * tells the uploads apart by the ETag the host gives the file, and
   * parses again the tiles it kept from the older one.
   */
  tileArchiveURL: "https://tiles.immersivemap.dev/20260922.pmtiles",

  /**
   * The deepest zoom the hosted tiles ship: the depth a map plans by
   * before it has read any archive's header
   * (`TileSettings.CoverageSettings`, `provisionalMaximumZoomLevel`).
   */
  maximumTileZoomLevel: 15,

  /**
   * The tiles of the hosted building models by address, at zooms 13 to 16,
   * what the style files the engine ships name
   * (`ModelArchiveSettings.tileURLTemplate`). No map reads them: the models
   * come in the building tiles (`buildingTileURLTemplate`), and naming this
   * address turns them on.
   */
  modelTileURLTemplate: "https://tiles.immersivemap.dev/models/{z}/{x}/{y}.tile",

  /**
   * The hosted buildings by address, zooms 13 to 16, each tile with the
   * models of its place in it and the ones that stand in for some of its
   * buildings named (`ImmersiveMapBuildingTileSource`). The `2` is the
   * format's version. HTTP 204 is a tile with neither buildings nor models,
   * and each tile carries an ETag that a later request sends back.
   */
  buildingTileURLTemplate: "https://tiles.immersivemap.dev/buildings/2/{z}/{x}/{y}.mvt",

  /**
   * Manual "invalidate every cached tile" lever: bump to force all clients
   * to re-fetch and re-parse. A new planet at a new URL does not need a
   * bump, the URL is in the cache identity already.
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
