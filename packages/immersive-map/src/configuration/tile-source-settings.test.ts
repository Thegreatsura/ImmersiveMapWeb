// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// Ported from `TileSourceAndStyleSettingsTests`,
// `TileMaximumZoomLevelSettingsTests` and `ImmersiveMapTileSourceSettingsTests`.

import { describe, expect, test } from "vitest";
import type { ImmersiveMapSettings } from "./immersive-map-settings.ts";
import { TileArchiveDepths } from "../tile/loading/archive-depths.ts";
import { tileSourceDepth, tileSourceRevision, workerTileSource } from "../tile/loading/tile-source.ts";
import { applyTheme, protomapsBasemapMapStyle } from "../style/theme.ts";
import { ImmersiveMapByteCount } from "./byte-count.ts";
import { globeBearingLimit } from "./camera-settings.ts";
import { ImmersiveMapAttribution } from "./attribution.ts";
import { pinSizes } from "./pin-settings.ts";
import { planSettingsApplication } from "./settings-application-planner.ts";
import { resolvedMaximumZoomLevel } from "./tile-settings.ts";
import { ImmersiveMapTilesService } from "./tiles-service.ts";
import { attributionSettings, cameraSettings, coverageSettings, daySettings, debugSettings, postProcessingSettings, presentationSettings, renderLoopSettings } from "../testing/day-settings.ts";

const settings = daySettings;
const page = "https://app.example.com/map/index.html";

describe("the tile source and the style", () => {
  test("the archive and the map style configure the source and the style separately", () => {
    const theme = applyTheme(daySettings.data.mapStyle.theme, (draft) => {
      draft.labels.town.haloEm = 0.125;
    });
    const value = settings.tileArchive("https://tiles.example.com/planet.pmtiles").mapStyle(protomapsBasemapMapStyle(theme));
    expect(value.tiles.network.tileArchiveURL).toBe("https://tiles.example.com/planet.pmtiles");
    expect(value.data.mapStyle).toEqual(protomapsBasemapMapStyle(theme));
    expect(value.tiles.coverage.maximumZoomLevel).toBeNull();
  });

  test("the day's settings point at the hosted service", () => {
    const network = settings.tiles.network;
    expect(network.tileURLTemplate).toBe(ImmersiveMapTilesService.tileURLTemplate);
    expect(network.tileURLMaximumZoom).toBe(ImmersiveMapTilesService.maximumTileZoomLevel);
    expect(network.tileArchiveURL).toBeNull();
    expect(network.tileRequestHeaders).toEqual({});
  });

  test("the last of the archive and the tiles by address is the source", () => {
    const template = "https://tiles.example.com/{z}/{x}/{y}.mvt?key=xxx";
    const archive = settings.tileArchive("https://tiles.example.com/planet.pmtiles", { "X-Client": "demo" });
    expect(workerTileSource(archive.tiles.network, page)).toBe("https://tiles.example.com/planet.pmtiles");
    const addressed = archive.tileURLTemplate(template, 14);
    expect(workerTileSource(addressed.tiles.network, page)).toEqual({ template, base: page, maximumZoom: 14 });
    expect(addressed.tiles.network.tileRequestHeaders).toEqual({});
    expect(workerTileSource(addressed.tileArchive("planet.pmtiles").tiles.network, page)).toBe("https://app.example.com/map/planet.pmtiles");
  });

  test("the hosted archive is still read as an archive where it is asked for", () => {
    const value = settings.tileArchive(ImmersiveMapTilesService.tileArchiveURL);
    expect(workerTileSource(value.tiles.network, page)).toBe("https://tiles.immersivemap.dev/20261231.pmtiles");
  });

  test("an archive's depth is the one kept for it, and tiles by address come with theirs", () => {
    const depths = new TileArchiveDepths(undefined);
    const archive = settings.tileArchive("planet.pmtiles").tiles.network;
    expect(tileSourceDepth(archive, page, depths)).toBeNull();
    depths.observe(12, tileSourceRevision(archive, page));
    expect(tileSourceDepth(archive, page, depths)).toBe(12);
    expect(tileSourceDepth(settings.tileURLTemplate("/{z}/{x}/{y}.mvt", 11).tiles.network, page, depths)).toBe(11);
  });

  test("a map style change rebuilds the prepared data", () => {
    const previous = settings.mapStyle(protomapsBasemapMapStyle(daySettings.data.mapStyle.theme));
    const next = settings.mapStyle(
      protomapsBasemapMapStyle(
        applyTheme(daySettings.data.mapStyle.theme, (draft) => {
          draft.labels.town.haloEm += 0.05;
        }),
      ),
    );
    const plan = planSettingsApplication(previous, next);
    expect(plan.changedDomains).toEqual(new Set(["style"]));
    expect(plan.actions).toEqual(new Set(["invalidateCaches", "rebuildPreparedData"]));
    expect(plan.requiresRendererRecreation).toBe(false);
  });

  /** The colours of the fills, the lines and the buildings are the frame's palette's: a recolour draws from the tiles there are. */
  test("a recolour applies live, a change of an alpha prepares the tiles again", () => {
    const previous = settings.mapStyle(protomapsBasemapMapStyle(daySettings.data.mapStyle.theme));
    const recoloured = settings.mapStyle(
      protomapsBasemapMapStyle(
        applyTheme(daySettings.data.mapStyle.theme, (draft) => {
          draft.layers.water = [0.12, 0.34, 0.56, 1.0];
          draft.features.buildingFillColor = [0.5, 0.5, 0.5, 1.0];
        }),
      ),
    );
    expect(planSettingsApplication(previous, recoloured).actions).toEqual(new Set(["liveApply"]));
    const translucent = settings.mapStyle(
      protomapsBasemapMapStyle(
        applyTheme(daySettings.data.mapStyle.theme, (draft) => {
          draft.layers.water = [0.12, 0.34, 0.56, 0.5];
        }),
      ),
    );
    expect(planSettingsApplication(previous, translucent).actions).toContain("rebuildPreparedData");
  });

  /** The overview is laid into the tiles by the load pipeline and baked into the prepared tiles: switching it prepares them again behind the tiles on screen. */
  test("an overview switch rebuilds the prepared data", () => {
    expect(settings.tiles.overview.isEnabled).toBe(true);
    const plan = planSettingsApplication(settings, settings.overviewTiles({ isEnabled: false }));
    expect(plan.changedDomains).toEqual(new Set(["tiles", "attribution"]));
    expect(plan.actions).toEqual(new Set(["invalidateCaches", "rebuildPreparedData", "liveApply"]));
    expect(plan.requiresRendererRecreation).toBe(false);
    // Another archive prepares the tiles again, and an archive of an overview that is off is nothing.
    const archive = settings.overviewTiles({ source: { kind: "url", url: "https://example.com/overview.pmtiles" } });
    expect(planSettingsApplication(settings, archive).actions.has("rebuildPreparedData")).toBe(true);
    const off = settings.overviewTiles({ isEnabled: false });
    expect(planSettingsApplication(off, off.overviewTiles({ source: { kind: "url", url: "https://example.com/overview.pmtiles" } })).actions.has("rebuildPreparedData")).toBe(false);
  });
});

describe("the tile maximum zoom level", () => {
  /** The day's file states no cap: until an archive's header was read, the depth is the one its tiles by address go to. */
  test("without a cap or an archive the depth is the tiles' by address", () => {
    const coverage = settings.tiles.coverage;
    expect(coverage.maximumZoomLevel).toBeNull();
    expect(coverage.archiveMaximumZoomLevel).toBeNull();
    expect(resolvedMaximumZoomLevel(settings.tiles)).toBe(settings.tiles.network.tileURLMaximumZoom);
    expect(settings.tiles.network.tileURLMaximumZoom).toBe(ImmersiveMapTilesService.maximumTileZoomLevel);
  });

  /** The archive's depth, under the cap when there is one, and the cap alone while the depth is unknown. */
  test("the depth is the archive's under the cap", () => {
    const resolved = (cap: number | null, archive: number | null) =>
      resolvedMaximumZoomLevel({ ...settings.tiles, coverage: coverageSettings({ maximumZoomLevel: cap, archiveMaximumZoomLevel: archive }) });
    expect(resolved(null, 14)).toBe(14);
    expect(resolved(null, 16)).toBe(16);
    expect(resolved(13, 16)).toBe(13);
    expect(resolved(18, 14)).toBe(14);
    expect(resolved(13, null)).toBe(13);
  });

  test("the modifier sets and clears the cap", () => {
    const capped = settings.tileMaximumZoomLevel(14);
    expect(capped.tiles.coverage.maximumZoomLevel).toBe(14);
    expect(capped.tileMaximumZoomLevel(null).tiles.coverage.maximumZoomLevel).toBeNull();
  });

  /** The settings a map is built from carry the depth kept for their archive, and a change of it prepares the tiles again. */
  test("the settings carry the kept depth and a change rebuilds", () => {
    const value = settings.tileArchive("https://tiles.example.com/planet.pmtiles");
    expect(value.resolvingArchiveDepth(null).tiles.coverage.archiveMaximumZoomLevel).toBeNull();
    const resolved = value.resolvingArchiveDepth(14);
    expect(resolvedMaximumZoomLevel(resolved.tiles)).toBe(14);
    expect(planSettingsApplication(value, resolved).actions.has("rebuildPreparedData")).toBe(true);
    // An archive with the closer buildings in it has no ground in its last zoom.
    const depthOf = (of: ImmersiveMapSettings) => of.resolvingArchiveDepth(16).tiles.coverage.archiveMaximumZoomLevel;
    expect(depthOf(value)).toBe(16);
    expect(depthOf(settings.tileArchive(ImmersiveMapTilesService.tileArchiveURL))).toBe(15);
    expect(depthOf(value.buildingTiles({ archiveURL: "https://tiles.example.com/planet.pmtiles" }))).toBe(15);
    const margin = planSettingsApplication(resolved, resolved.tileCoverage({ rasterBandMarginShare: 0.5 }));
    expect(margin.actions).toEqual(new Set(["liveApply"]));
  });
});

describe("the tile source settings", () => {
  test("the debug panel enables the debug overlay", () => {
    expect(settings.debugPanel(true).debug.enableDebugPanel).toBe(true);
    expect(settings.debugPanel(true, { zoomBadge: false }).debug.showsZoomBadge).toBe(false);
  });

  test("the map style modifier stores the built-in configuration", () => {
    const style = protomapsBasemapMapStyle(
      applyTheme(daySettings.data.mapStyle.theme, (draft) => {
        draft.labels.town.haloEm = 0.125;
      }),
    );
    const value = settings.mapStyle(style);
    expect(value.data.mapStyle).toEqual(style);
    expect(value.equals(settings)).toBe(false);
  });

  test("the tile archive modifier stores the archive URL and the headers", () => {
    const value = settings.tileArchive("https://tiles.com/planet.pmtiles?apiKey=xxx", { "X-Client": "demo" });
    expect(value.tiles.network.tileArchiveURL).toBe("https://tiles.com/planet.pmtiles?apiKey=xxx");
    expect(value.tiles.network.tileRequestHeaders).toEqual({ "X-Client": "demo" });
  });

  test("the cache modifier updates only the provided cache values", () => {
    const baseTiles = settings.edit((draft) => {
      draft.tiles.network.maxConcurrentFetches = 11;
      draft.tiles.network.pendingRequestQueueCapacity = 27;
      draft.tiles.parsing.addTestBorders = true;
      draft.tiles.cache.clearDiskCachesOnLaunch = false;
      draft.tiles.cache.preparedDiskTimeToLive = 34;
      draft.tiles.cache.preparedDiskCacheSizeInBytes = 45;
    }).tiles;
    const value = settings.tileSettings(baseTiles).tileSettings({
      clearDiskCachesOnLaunch: true,
      preparedDiskTimeToLive: 78,
      preparedDiskCacheSizeInBytes: 89,
    });
    expect(value.tiles.network).toEqual(baseTiles.network);
    expect(value.tiles.parsing).toEqual(baseTiles.parsing);
    expect(value.tiles.coverage).toEqual(baseTiles.coverage);
    expect(value.tiles.cache.clearDiskCachesOnLaunch).toBe(true);
    expect(value.tiles.cache.preparedDiskTimeToLive).toBe(78);
    expect(value.tiles.cache.preparedDiskCacheSizeInBytes).toBe(89);
    expect(settings.tileSettings({ clearDiskCachesOnLaunch: true, preparedDiskCacheSizeInBytes: 64 }).tiles.cache).toMatchObject({
      clearDiskCachesOnLaunch: true,
      preparedDiskCacheSizeInBytes: 64,
      preparedDiskTimeToLive: settings.tiles.cache.preparedDiskTimeToLive,
    });
  });

  /** The number itself is the contract: the prepared disk cache is the layer revisits come back from. */
  test("the day's prepared disk cache is two gibibytes", () => {
    expect(settings.tiles.cache.preparedDiskCacheSizeInBytes).toBe(2_147_483_648);
  });

  test("the prepared tile disk cache size modifier writes the cache field", () => {
    const value = settings.preparedTileDiskCacheSize(ImmersiveMapByteCount.gigabytes(4));
    expect(value.tiles.cache.preparedDiskCacheSizeInBytes).toBe(4_294_967_296);
    expect(value.tiles.cache.preparedDiskTimeToLive).toBe(settings.tiles.cache.preparedDiskTimeToLive);
    expect(settings.preparedTileDiskCacheSize(ImmersiveMapByteCount.megabytes(512)).tiles.cache.preparedDiskCacheSizeInBytes).toBe(
      536_870_912,
    );
  });

  /** A size is written in the unit that reads best, a gigabyte 1024 megabytes, and a negative one is zero. */
  test("a byte count reads in its unit", () => {
    expect(ImmersiveMapByteCount.gigabytes(2).bytes).toBe(2_147_483_648);
    expect(ImmersiveMapByteCount.megabytes(1.5).bytes).toBe(1_572_864);
    expect(ImmersiveMapByteCount.kilobytes(1).bytes).toBe(1024);
    expect(ImmersiveMapByteCount.bytes(-5).bytes).toBe(0);
    expect(ImmersiveMapByteCount.megabytes(-1).bytes).toBe(0);
    expect(ImmersiveMapByteCount.compare(ImmersiveMapByteCount.megabytes(1023), ImmersiveMapByteCount.gigabytes(1))).toBeLessThan(0);
  });

  test("the pin settings modifier updates only the provided pin values", () => {
    const pins = settings.pinSettings({ size: 128, sizeScale: 2, borderWidthPx: 4 }).pins;
    expect(pins.size).toBe(128);
    expect(pins.sizeScale).toBe(2);
    expect(pins.borderWidthPx).toBe(4);
    expect(pins.compressedScale).toBe(settings.pins.compressedScale);
    expect(pins.groupingThreshold).toBe(settings.pins.groupingThreshold);
    expect(pins.collisionPaddingPx).toBe(settings.pins.collisionPaddingPx);
  });

  test("the pin sizes support a large texture grid", () => {
    expect(pinSizes).toEqual([64, 128, 256, 512, 1024, 2048]);
  });

  test("the group modifiers replace every settings domain", () => {
    const renderLoop = renderLoopSettings({ forceContinuousRendering: true, interactionFramesPerSecond: 30, labelFadeFramesPerSecond: 15 });
    const camera = cameraSettings({
      maximumPitch: 1,
      maximumZoom: 17,
      globeBearingLimit: globeBearingLimit(0.5, 4),
      gesturePanTranslationScale: 1,
      worldPanSensitivity: 2,
      worldPanSpeed: 3,
      pinchZoomFactor: 4,
      pinchZoomVelocityFactor: 5,
      pinchZoomVelocityLimit: 6,
      dragZoomFactor: 7,
      dragZoomVelocityFactor: 8,
      dragZoomVelocityLimit: 9,
      rotationGestureSensitivity: 10,
    });
    const presentation = presentationSettings({ automaticTransitionStartZoom: 1, automaticTransitionSpan: 2, globeRadiusScale: 3 });
    const attribution = attributionSettings({
      isVisible: false,
      size: "large",
      position: "topLeading",
      textColor: [1, 0, 0, 1],
      isProvidedExternally: true,
      attributionOverride: ImmersiveMapAttribution.make([ImmersiveMapAttribution.credit("Tiles"), ImmersiveMapAttribution.credit("Copyright")]),
    });
    const postProcessing = postProcessingSettings({ fxaaEnabled: true });
    const debug = debugSettings({
      enableDebugPanel: true,
      coordinateScale: 1,
      diagnosticsScale: 2,
      leftPadding: 3,
      topPadding: 4,
      sectionSpacing: 5,
      textColor: [6, 7, 8],
    });

    const value = settings
      .renderLoopSettings(renderLoop)
      .cameraSettings(camera)
      .presentationSettings(presentation)
      .tileSettings(settings.tiles)
      .labelSettings(settings.data.labels)
      .sceneSettings(settings.scene)
      .pinSettings(settings.pins)
      .attributionSettings(attribution)
      .postProcessingSettings(postProcessing)
      .debugSettings(debug);

    expect(value.renderLoop).toEqual(renderLoop);
    expect(value.camera).toEqual(camera);
    expect(value.presentation).toEqual(presentation);
    expect(value.tiles).toEqual(settings.tiles);
    expect(value.data.labels).toEqual(settings.data.labels);
    expect(value.scene).toEqual(settings.scene);
    expect(value.pins).toEqual(settings.pins);
    expect(value.attribution).toEqual(attribution);
    expect(value.data.postProcessing).toEqual(postProcessing);
    expect(value.debug).toEqual(debug);
  });

  test("the archive with headers configures the source and the credentials together", () => {
    const value = settings.tileArchive("https://tiles.example.com/vector/planet.pmtiles", { Authorization: "Bearer public-token" });
    expect(value.tiles.network.tileArchiveURL).toBe("https://tiles.example.com/vector/planet.pmtiles");
    expect(value.tiles.network.tileRequestHeaders).toEqual({ Authorization: "Bearer public-token" });
  });
});
