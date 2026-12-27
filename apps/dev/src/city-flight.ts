// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import type { FrameEvent, ImmersiveMap, ImmersiveMapSettings, MapView } from "@artembobkin/immersive-map";

/** Lower Manhattan to Battery Park and back, one camera per rendered frame. */
function cityFlight(): MapView[] {
  const degrees = Math.PI / 180;
  return Array.from({ length: 96 }, (_, i) => {
    const angle = (2 * Math.PI * i) / 96;
    const u = (1 - Math.cos(angle)) * 0.5;
    return {
      center: [-74.012 + u * 0.000131, 40.7065 - 0.005013 * u],
      zoom: 13 + u * 2.97,
      bearing: (-24 - 29.9 * u + 23 * Math.sin(angle)) * degrees,
      pitch: (52 + 28.1 * u) * degrees,
    };
  });
}

function timings(values: number[]): string {
  if (!values.length) return "n/a";
  values.sort((a, b) => a - b);
  const mid = (values.length - 1) / 2;
  const median = (values[Math.floor(mid)]! + values[Math.ceil(mid)]!) / 2;
  return `${median.toFixed(2)} / ${values[Math.ceil(values.length * 0.95) - 1]!.toFixed(2)}`;
}

function result(label: string, frames: FrameEvent[]): string {
  // A device without timestamp queries has no GPU values. On devices
  // with queries the public event reports the latest completed sample.
  const cpu = timings(frames.map((f) => f.cpuMilliseconds));
  const gpu = timings(frames.flatMap((f) => (f.gpuMilliseconds === undefined ? [] : [f.gpuMilliseconds])));
  return `${label}   CPU ${cpu}\n       GPU ${gpu}`;
}

/** Two warm-up laps and two measured laps per setting in opposite order.
 * The listener lives only for the replay. Restore the view even on stop. */
export function compareCityFlight(map: ImmersiveMap, off: ImmersiveMapSettings, on: ImmersiveMapSettings, report: (message: string, done: boolean) => void): () => void {
  const saved = { view: map.view, settings: map.settings, grid: map.tileGrid };
  const path = cityFlight();
  const order = [false, true, false, true, true, false];
  const before: FrameEvent[] = [];
  const after: FrameEvent[] = [];
  let lap = 0;
  let index = 0;
  let stopped = false;
  function finish(message: string) {
    if (stopped) return;
    stopped = true;
    unsubscribe();
    void map.setSettings(saved.settings);
    map.tileGrid = saved.grid;
    map.view = saved.view;
    report(message, true);
  }
  function advance() {
    if (stopped) return;
    if (index === 0) {
      if (lap === order.length) {
        finish([`ms, median / p95, ${before.length} frames each`, result("Off", before), result("On ", after)].join("\n"));
        return;
      }
      report(`${lap < 2 ? "Warming up" : "Measuring"} ${lap + 1}/${order.length}  ${order[lap] ? "On" : "Off"}`, false);
      void map.setSettings(order[lap] ? on : off);
    }
    map.view = path[index]!;
    map.requestFrame();
  }
  map.tileGrid = null;
  const unsubscribe = map.onFrame((event) => {
    if (lap >= 2) (order[lap] ? after : before).push(event);
    if (++index === path.length) {
      index = 0;
      lap++;
    }
    queueMicrotask(advance);
  });
  advance();
  return () => finish("Flight stopped");
}
