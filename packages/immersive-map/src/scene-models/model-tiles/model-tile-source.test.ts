// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { describe, expect, test } from "vitest";
import { daySettings } from "../../testing/day-settings.ts";
import type { ImmersiveMapSettings } from "../../configuration/immersive-map-settings.ts";
import { modelTileSourceKey, modelTileWorkerConfig } from "./model-tile-source.ts";

const page = "https://example.com/app/";
const template = "https://tiles.example.com/models/{z}/{x}/{y}.tile";
const archive = "https://tiles.example.com/models.pmtiles";
const config = (settings: ImmersiveMapSettings) => modelTileWorkerConfig(settings, page, "astc");

describe("modelTileWorkerConfig", () => {
  test("the template the settings name is the one read, with its headers", () => {
    const named = config(daySettings.modelTileURLTemplate(template, { Authorization: "Bearer x" }))!;
    expect(named.source).toEqual({ addresses: { template, base: page, maximumZoom: Infinity } });
    expect(named.requestHeaders).toEqual({ Authorization: "Bearer x" });
    expect(config(daySettings.modelTileURLTemplate("models/{z}/{x}/{y}.tile"))!.source).toEqual({ addresses: { template: "models/{z}/{x}/{y}.tile", base: page, maximumZoom: Infinity } });
  });

  test("an archive is read in place of the addresses, whatever it is called", () => {
    const both = daySettings.modelArchiveSettings({ tileURLTemplate: template, archiveURL: archive });
    expect(config(both)!.source).toEqual({ archiveURL: archive });
    expect(config(daySettings.modelArchive("https://tiles.immersivemap.dev/models.pmtiles"))!.source).toEqual({ archiveURL: "https://tiles.immersivemap.dev/models.pmtiles" });
    expect(config(daySettings.modelArchive("data/models.pmtiles"))!.source).toEqual({ archiveURL: "https://example.com/app/data/models.pmtiles" });
  });

  test("with neither there is no source", () => {
    expect(config(daySettings.modelArchive(null))).toBeUndefined();
  });

  test("another template, archive or header is another place on disk, another header's value is not", () => {
    const identity = (settings: ImmersiveMapSettings) => config(settings)!.identity;
    const addressed = identity(daySettings.modelTileURLTemplate(template));
    const others = [
      daySettings.modelTileURLTemplate(`${template}?v=2`),
      daySettings.modelArchive(archive),
      daySettings.modelTileURLTemplate(template, { "X-Key": "1" }),
    ].map(identity);
    expect(new Set([addressed, ...others]).size).toBe(4);
    expect(identity(daySettings.modelTileURLTemplate(template, { "X-Key": "2" }))).toBe(others[2]);
  });

  test("other headers are the same source asked again, another template or archive is another source", () => {
    const key = (settings: ImmersiveMapSettings) => modelTileSourceKey(config(settings));
    const addressed = daySettings.modelTileURLTemplate(template);
    expect(key(daySettings.modelTileURLTemplate(template, { "X-Archive-Version": "2" }))).toBe(key(addressed));
    expect(key(daySettings.modelTileURLTemplate(`${template}?v=2`))).not.toBe(key(addressed));
    expect(key(daySettings.modelArchive(archive))).not.toBe(key(addressed));
    expect(key(daySettings.modelArchive(null))).not.toBe(key(addressed));
  });

  test("with the disk off keeps nothing", () => {
    expect(config(daySettings.tileSettings({ preparedTileCacheEnabled: false }))!.diskCacheSizeInBytes).toBe(0);
    expect(config(daySettings)!.diskCacheSizeInBytes).toBe(daySettings.data.modelArchive.diskCacheSizeInBytes);
  });
});
