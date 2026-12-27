// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The dev page: a tile grid and the map's lighting controls. Open
// /?city for the daylight preview, /?city=battery for the horizon,
// /?trees=14.99 for the switch to mapped trees in Battery Park,
// /?buildingColors for the height palette, /?groundShade for the shade,
// /?groundShade=strong to inspect the footprint at 1.0 and 120 m,
// or /?buildingColors&groundShade to see the two together.
// The grid shows the zoom 15 tiles alone and holds one selected tile.
//   npm run dev        (the address Vite prints)

import {
  type BuildingHeightColor,
  type FrameEvent,
  ImmersiveMap,
  ImmersiveMapGeoBounds,
  ImmersiveMapSettings,
  ImmersiveMapTileGridController,
  ImmersiveMapTileID,
  dayStyleFile,
  nightStyleFile,
} from "@artembobkin/immersive-map";
import { cityPreviewSettings, cityViews } from "./city-preview.ts";
import { compareCityFlight } from "./city-flight.ts";

const element = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const input = (id: string): HTMLInputElement => element<HTMLInputElement>(id);
const select = (id: string): HTMLSelectElement => element<HTMLSelectElement>(id);
const degrees = Math.PI / 180;

/** The one zoom whose tiles the grid shows and a tap selects. */
const gridZoom = 15;

const query = new URLSearchParams(location.search);
const shadePreview = query.get("groundShade");
const colorPreview = query.get("buildingColors");
const swatches = document.querySelectorAll<HTMLInputElement>("#heightColors input");
const midtown = { center: [-73.985, 40.752], zoom: 13, pitch: 53 * degrees, bearing: -29 * degrees } as const;
const shadeViews = {
  city: cityViews.city,
  towers: { center: [-74.012, 40.7065], zoom: 14.08, pitch: 52 * degrees, bearing: -24 * degrees },
  close: { center: [-74.01402, 40.70492], zoom: 18.3, pitch: 19 * degrees, bearing: -32 * degrees },
} as const;
const cityPreview = query.get("city");
const treeZoom = query.get("trees");
const preview = shadePreview !== null || colorPreview !== null || cityPreview !== null || treeZoom !== null;
function treeView(value: string) {
  const zoom = Number(value);
  return { center: [-74.0145, 40.70365], zoom: zoom >= 12 && zoom <= 20 ? zoom : 14.65, pitch: 50 * degrees, bearing: -23 * degrees } as const;
}
const cityControls = element<HTMLFieldSetElement>("cityEffects");
const flight = element<HTMLButtonElement>("cityFlight");
const panelToggle = element<HTMLButtonElement>("panelToggle");
panelToggle.addEventListener("click", () => {
  const open = panelToggle.getAttribute("aria-expanded") !== "true";
  panelToggle.setAttribute("aria-expanded", String(open));
  panelToggle.textContent = open ? "Close" : "Controls";
});
for (const control of cityControls.querySelectorAll("input")) {
  control.checked = cityPreview !== null;
}
if (preview) input("shown").checked = false;
if (shadePreview !== null) input("groundShade").value = shadePreview === "strong" ? "1" : "0.6";
if (shadePreview === "strong") input("groundShadeReach").value = "120";
input("byHeight").checked = colorPreview !== null;
function previewCamera() {
  if (treeZoom !== null) return treeView(treeZoom);
  if (colorPreview === "midtown") return midtown;
  if (shadePreview === "close" || shadePreview === "towers") return shadeViews[shadePreview];
  if (cityPreview === "battery" || cityPreview === "moscow") return cityViews[cityPreview];
  return cityViews.city;
}

const grid = new ImmersiveMapTileGridController();
const map = await ImmersiveMap.create({
  container: element("map"),
  settings: dayStyleFile,
  camera: preview ? previewCamera() : { center: [37.6175, 55.752], zoom: 15.5, pitch: 55 * degrees },
  tileGrid: grid,
});

/** The centre of Moscow within the Garden Ring, roughly. */
const gardenRing = ImmersiveMapGeoBounds.make({ latitude: 55.729, longitude: 37.583 }, { latitude: 55.774, longitude: 37.658 });

/** The day palette's stops sit in the middle of each band and at the top threshold. */
function buildingHeightColors(): BuildingHeightColor[] {
  const strength = Number(input("tint").value);
  element("tintValue").textContent = `${Math.round(strength * 100)}%`;
  input("byHeight").disabled = input("night").checked;
  const enabled = input("byHeight").checked && !input("byHeight").disabled;
  input("tint").disabled = !enabled;
  for (const swatch of swatches) swatch.disabled = !enabled;
  if (!enabled || strength === 0) return [];
  return Array.from(swatches, (swatch) => {
    const rgb = Number.parseInt(swatch.value.slice(1), 16);
    return { heightMeters: Number(swatch.dataset.meters), color: [(rgb >> 16) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255, strength] };
  });
}

/** The settings of the page's controls, over the style file the page chose: the day's or the night's. */
function settingsOfThePanel(includeCity = !input("hideCity").checked): ImmersiveMapSettings {
  const format = select("labelFormat").value;
  let settings = ImmersiveMapSettings.fromStyleFile(input("night").checked ? nightStyleFile : dayStyleFile)
    .tileGridSettings({
      zoomRange: [gridZoom, gridZoom],
      labelFormat: format === "xyz" || format === "hidden" ? format : "zxy",
      lineWidthPoints: Number(input("lineWidth").value),
      maximumDrawnTiles: Number(input("maximumTiles").value),
      selectionGesture: select("gesture").value as "tap" | "doubleTap" | "secondaryTap",
      selectionMode: "single",
      isTapSelectionEnabled: input("tapEnabled").checked,
    })
    .tileGridSelection({ limit: null, selectableBounds: input("bounds").checked ? gardenRing : null })
    .doubleTapZoom(input("doubleTapZoom").checked);
  if (input("flat").checked) settings = settings.globe({ isEnabled: false });
  if (input("bloom").checked) {
    settings = settings.bloom({ isEnabled: true, threshold: Number(input("bloomThreshold").value), intensity: Number(input("bloomIntensity").value), scatter: Number(input("bloomScatter").value) });
  }
  // The sun by its compass bearing and its height over the horizon: x is east, y north, z up.
  const [azimuth, elevation] = [Number(input("sunAzimuth").value), Number(input("sunElevation").value)];
  element("sunAzimuthValue").textContent = `${azimuth}°`;
  element("sunElevationValue").textContent = `${elevation}°`;
  const flat = Math.cos(elevation * degrees);
  settings = settings.sceneLight({ direction: [Math.sin(azimuth * degrees) * flat, Math.cos(azimuth * degrees) * flat, Math.sin(elevation * degrees)] });
  settings = settings.buildingExtrusion({ buildingHeightColors: buildingHeightColors() });
  // The ground's shade next to what stands on it: 0 turns it off.
  const [groundShade, groundShadeReach] = [Number(input("groundShade").value), Number(input("groundShadeReach").value)];
  element("groundShadeValue").textContent = groundShade.toFixed(2);
  element("groundShadeReachValue").textContent = `${groundShadeReach} m`;
  settings = settings.shadows({ groundShadeStrength: input("hideShade").checked ? 0 : groundShade, groundShadeReachMeters: groundShadeReach });
  const night = input("night").checked;
  element<HTMLButtonElement>("allEffects").disabled = night;
  input("hideCity").disabled = night;
  cityControls.disabled = night || input("hideCity").checked;
  flight.disabled = night || !cityControls.querySelector("input:checked");
  if (includeCity && !night) {
    settings = cityPreviewSettings(settings, {
      variation: input("variation").checked,
      roofs: input("roofs").checked,
      walls: input("walls").checked,
      air: input("air").checked,
      water: input("water").checked,
    });
  }
  // The models are the style file's.
  if (!input("models").checked) settings = settings.modelArchive(null);
  return settings;
}

function apply(): void {
  map.setSettings(() => settingsOfThePanel());
  // The app's own text: every other column carries one, the rest none.
  grid.labelProvider = select("labelFormat").value === "own" ? (tile) => (tile.x % 2 === 0 ? `tile ${tile.x % 100}·${tile.y % 100}` : null) : null;
  map.tileGrid = input("shown").checked ? grid : null;
}

for (const control of document.querySelectorAll("#panel input, #panel select")) control.addEventListener("change", apply);
// Sliders and colour pickers apply as they are dragged.
for (const control of document.querySelectorAll('#panel input[type="range"], #heightColors input')) control.addEventListener("input", apply);
apply();

// The same path with the selected effects off and on. Stop before any
// manual edit so restoring the saved view never undoes a user action.
let stopFlight: (() => void) | undefined;
const stopOnEdit = (event: Event) => {
  if (event.target !== flight) stopFlight?.();
};
element("map").addEventListener("pointerdown", stopOnEdit);
element("map").addEventListener("wheel", stopOnEdit, { passive: true });
element("panel").addEventListener("click", stopOnEdit, true);
element("panel").addEventListener("input", stopOnEdit, true);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopFlight?.();
});
flight.addEventListener("click", () => {
  if (stopFlight) return stopFlight();
  const timings = element("flightTimings");
  timings.hidden = false;
  flight.textContent = "Stop flight";
  stopFlight = compareCityFlight(map, settingsOfThePanel(false), settingsOfThePanel(true), (text, done) => {
    timings.textContent = text;
    if (done) {
      stopFlight = undefined;
      flight.textContent = "Compare flight";
    }
  });
});

element("allEffects").addEventListener("click", () => {
  for (const control of cityControls.querySelectorAll("input")) control.checked = true;
  input("shown").checked = false;
  input("hideCity").checked = false;
  apply();
});

for (const [name, view] of Object.entries(cityViews)) {
  element(`view-${name}`).addEventListener("click", () => {
    input("shown").checked = false;
    apply();
    map.view = view;
  });
}

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-tree-zoom]")) {
  button.addEventListener("click", () => {
    input("shown").checked = false;
    apply();
    map.view = treeView(button.dataset.treeZoom!);
  });
}

element("midtown").addEventListener("click", () => {
  input("shown").checked = false;
  input("byHeight").checked = true;
  apply();
  map.view = midtown;
});

for (const [name, view] of Object.entries(shadeViews)) {
  element(`shade-${name}`).addEventListener("click", () => {
    input("shown").checked = false;
    input("hideShade").checked = false;
    if (Number(input("groundShade").value) === 0) input("groundShade").value = "0.6";
    apply();
    map.view = view;
  });
}

// The selection and what the taps came to.
const events: string[] = [];
const log = (line: string): void => {
  events.unshift(line);
  events.length = Math.min(events.length, 40);
  element("events").textContent = events.join("\n");
};
const showSelection = (): void => {
  const keys = grid.selectedTiles.map(ImmersiveMapTileID.key);
  element("tiles").textContent = keys.length === 0 ? "none" : `${keys.length}: ${keys.join("  ")}`;
};
grid.onSelectionChanged = (change) => {
  showSelection();
  log(`${change.source}: +${change.added.map(ImmersiveMapTileID.key).join(",") || "—"}  −${change.removed.map(ImmersiveMapTileID.key).join(",") || "—"}`);
};
grid.onTapRejected = (rejection) => log(`rejected ${ImmersiveMapTileID.key(rejection.tile)}: ${rejection.reason.kind}`);

element("clear").addEventListener("click", () => grid.clearSelection());
element("selectView").addEventListener("click", () => {
  const view = map.view;
  const tile = ImmersiveMapTileID.containing({ latitude: view.center[1], longitude: view.center[0] }, gridZoom);
  // As a tap does: the selection moves to the tile, or leaves it when it is the one selected.
  grid.setSelectedTiles(grid.isSelected(tile) ? [] : [tile]);
});
for (const button of document.querySelectorAll<HTMLButtonElement>("#panel button[data-view]")) {
  button.addEventListener("click", () => {
    const [zoom, pitch] = button.dataset.view!.split(",").map(Number);
    map.view = { zoom: zoom!, pitch: pitch! * degrees };
  });
}

// The frame's numbers, at most once an animation frame.
let last: FrameEvent | undefined;
let queued = false;
const cpu: number[] = [];
map.onFrame((event) => {
  last = event;
  cpu.push(event.cpuMilliseconds);
  if (cpu.length > 120) cpu.shift();
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    const view = map.view;
    const median = [...cpu].sort((a, b) => a - b)[Math.floor(cpu.length / 2)] ?? 0;
    element("stats").textContent = [
      `zoom ${view.zoom.toFixed(2)}  pitch ${(view.pitch / degrees).toFixed(0)}°  bearing ${(view.bearing / degrees).toFixed(0)}°`,
      `${view.center[1].toFixed(4)}, ${view.center[0].toFixed(4)}`,
      `grid tiles ${last?.drawnTileGridTiles ?? 0}`,
      `cpu ${median.toFixed(2)} ms (median)  gpu ${last?.gpuMilliseconds?.toFixed(2) ?? "n/a"} ms`,
    ].join("\n");
  });
});

// For the console.
Object.assign(window, { map, grid, ImmersiveMapTileID, ImmersiveMapSettings });
