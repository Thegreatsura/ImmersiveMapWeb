// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/** The coarsest zoom whose tiles have buildings and models: a map tile carries them from it on (the Swift `BuildingTile.coarsestZoom`, the core's `COARSEST_ZOOM`). */
export const coarsestBuildingZoom = 11;

/**
 * The zoom of the closer buildings, tiles with buildings and models alone,
 * drawn near the eye over the map's deepest tiles (the Swift
 * `BuildingTile.closerZoom`, the core's `CLOSER_ZOOM`). The hosted map's
 * tiles end a zoom before it.
 */
export const closerBuildingZoom = 16;

/**
 * The deepest zoom whose tiles hold whole blocks stacked by height, already
 * resolved by the server (the Swift `BuildingTile.deepestLayeredZoom`, the
 * core's `DEEPEST_LAYERED_ZOOM`). A building marked with a model may stand
 * beside the blocks at this zoom, and the parts of its house are never drawn
 * from a tile this coarse.
 */
export const deepestLayeredBuildingZoom = 12;

/** The zooms whose tiles beside the view are loaded for their models, which reach over their tile's edge into it (the core's `ZOOMS_BESIDE_THE_VIEW`). */
export const buildingZoomsBesideTheView = Object.freeze({ coarsest: 13, deepest: 15 });
