// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The dev page: a tile grid and the map's lighting controls. Open
// /?groundShade for the city view, /?groundShade=close for the street.
// The grid shows the zoom 15 tiles alone and holds one selected tile.
//   npm run dev        (the address Vite prints)

import { type FrameEvent, ImmersiveMap, ImmersiveMapGeoBounds, ImmersiveMapSettings, ImmersiveMapTileGridController, ImmersiveMapTileID, dayStyleFile, nightStyleFile } from "@artembobkin/immersive-map";

const element = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const input = (id: string): HTMLInputElement => element<HTMLInputElement>(id);
const select = (id: string): HTMLSelectElement => element<HTMLSelectElement>(id);
const degrees = Math.PI / 180;

/** The one zoom whose tiles the grid shows and a tap selects. */
const gridZoom = 15;

const shadePreview = new URLSearchParams(location.search).get("groundShade");
const shadeViews = {
  city: { center: [-74.012, 40.7065], zoom: 13, pitch: 52 * degrees, bearing: -24 * degrees },
  towers: { center: [-74.012, 40.7065], zoom: 14.08, pitch: 52 * degrees, bearing: -24 * degrees },
  close: { center: [-74.01402, 40.70492], zoom: 18.3, pitch: 19 * degrees, bearing: -32 * degrees },
} as const;
if (shadePreview !== null) {
  input("shown").checked = false;
  input("groundShade").value = "0.6";
}

const grid = new ImmersiveMapTileGridController();
const map = await ImmersiveMap.create({
  container: element("map"),
  settings: dayStyleFile,
  camera: shadePreview === null
    ? { center: [37.6175, 55.752], zoom: 15.5, pitch: 55 * degrees }
    : shadeViews[shadePreview === "close" || shadePreview === "towers" ? shadePreview : "city"],
  tileGrid: grid,
});

/** The centre of Moscow within the Garden Ring, roughly. */
const gardenRing = ImmersiveMapGeoBounds.make({ latitude: 55.729, longitude: 37.583 }, { latitude: 55.774, longitude: 37.658 });

/** The settings of the page's controls, over the style file the page chose: the day's or the night's. */
function settingsOfThePanel(): ImmersiveMapSettings {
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
  // The ground's shade next to what stands on it: 0 turns it off.
  const [groundShade, groundShadeReach] = [Number(input("groundShade").value), Number(input("groundShadeReach").value)];
  element("groundShadeValue").textContent = groundShade.toFixed(2);
  element("groundShadeReachValue").textContent = `${groundShadeReach} m`;
  settings = settings.shadows({ groundShadeStrength: input("hideShade").checked ? 0 : groundShade, groundShadeReachMeters: groundShadeReach });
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
// A slider applies as it is dragged.
for (const control of document.querySelectorAll('#panel input[type="range"]')) control.addEventListener("input", apply);
apply();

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
