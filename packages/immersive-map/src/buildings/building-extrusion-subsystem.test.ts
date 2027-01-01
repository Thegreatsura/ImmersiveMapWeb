// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The buildings' subsystem over real building tiles and a device that draws
// nothing: what stands, what lies flat, what casts and what the models leave
// out, from zoom 13 on, the tiles it places for the models they carry, and
// the closer tiles near the eye.

import { beforeAll, describe, expect, test } from "vitest";
import type { ViewMode } from "../camera/view-mode.ts";
import type { ExtrusionSettings } from "../configuration/scene-settings.ts";
import { ImmersiveMapProjection } from "../geo/immersive-map-projection.ts";
import { DrawParameters } from "../render/core/draw-parameters.ts";
import { SceneModelFrameState } from "../render/core/scene-model-frame-state.ts";
import type { FrameContext } from "../render/frame-engine.ts";
import type { VersionedTileStore } from "../tile/loading/versioned/versioned-tile-store.ts";
import { makePlaceTile, type VisibleTile } from "../tile/placement/place-tile.ts";
import { TileSourceStencilPriority } from "../tile/drawers/depth-rank.ts";
import { StandingPipelines } from "../tile/pipelines/standing-pipelines.ts";
import { flatTileDepthStencil } from "../tile/pipelines/tile-pipeline.ts";
import type { GpuTile } from "../tile/store/tile-gpu.ts";
import type { StandingFrame, StandingFrameState } from "../tile/subsystems/standing-frame.ts";
import { type Tile, tileKey } from "../tile/tile.ts";
import { quarterChild } from "../tile/tile-quarters.ts";
import { daySettings } from "../testing/day-settings.ts";
import { makeBuildingTile, makeTestParser, prepareBuildings, type TestBuilding, testDecodedModels } from "../testing/building-tiles.ts";
import { makeFakeDevice, makeFakePass } from "../testing/fake-gpu.ts";
import type { TileParser } from "../wasm/worker_wasm/worker_wasm.js";
import { BuildingExtrusionSubsystem } from "./building-extrusion-subsystem.ts";
import type { BuildingTile } from "./building-tile.ts";
import { allCells, cellsOfQuarters } from "./building-tile-cells.ts";
import { EXTRUDED_VERTEX_STRIDE } from "./building-tile-format.ts";

let parser: TileParser;
beforeAll(async () => {
  parser = await makeTestParser();
});

const buildings: TestBuilding[] = [
  { id: 41, at: [600, 600], side: 400, height: 90, model: "tower" },
  { id: 42, at: [2600, 2600], side: 300, height: 12 },
];
const tile13: Tile = { z: 13, x: 5353, y: 3502 };
const tile14: Tile = { z: 14, x: 10706, y: 7004 };
const tile15: Tile = { z: 15, x: 21412, y: 14008 };
const lookingAt = (tile: Tile): VisibleTile[] => [{ tile, worldWrap: 0 }];

/** A scene of `tiles` with buildings: the map's own draw where a frame looks at them, the ones of zoom 16 are the store's. */
function makeScene(tiles: readonly Tile[], options: Partial<ExtrusionSettings> = {}, modelsAlone: readonly Tile[] = []) {
  const { device, buffers } = makeFakeDevice();
  const loaded = new Map(tiles.map((tile) => [tileKey(tile), makeBuildingTile(device, tile, { buildings: prepareBuildings(parser, tile, buildings), models: undefined })!]));
  // Tiles that carry models and no building.
  for (const tile of modelsAlone) loaded.set(tileKey(tile), makeBuildingTile(device, tile, { buildings: undefined, models: testDecodedModels(tile) })!);
  let placementVersion = 0;
  let beside: readonly Tile[] = [];
  const store = {
    contents: (wanted: readonly Tile[]) => ({
      ready: wanted.flatMap((tile) => loaded.get(tileKey(tile)) ?? []),
      pending: wanted.filter((tile) => !loaded.has(tileKey(tile))),
    }),
  } as unknown as VersionedTileStore<BuildingTile>;
  const pipelines = new StandingPipelines({ device, colorFormat: "bgra8unorm", depthStencilFormat: "depth24plus-stencil8", sampleCount: 1 }, device.createBindGroupLayout({ entries: [] }));
  const models = new SceneModelFrameState();
  let extrusion: ExtrusionSettings = { ...daySettings.data.scene.extrusion, ...options };
  let source: VersionedTileStore<BuildingTile> | undefined = store;
  let state!: StandingFrameState;
  const shadowState = {
    get lightProjectionView() { return state.projectionView; },
    get farLightProjectionView() { return state.projectionView; },
  };
  // The look's values go to a buffer no test reads: no scale of the height colours comes back.
  const frame = { bindGroup: () => ({}), writeBuildingLook: () => 0, shadows: { frameState: shadowState } } as unknown as StandingFrame;
  const subsystem = new BuildingExtrusionSubsystem(device, pipelines, frame, () => extrusion, () => state, () => source, models);
  const context = { planningZoom: 0, drawParameters: new DrawParameters(device, "test") } as unknown as FrameContext;
  return {
    subsystem,
    drawParameters: context.drawParameters,
    models,
    buffers,
    loaded,
    removeSource: () => void (source = undefined),
    /** The tiles beside the view from the next frame on. */
    standBeside: (tiles: readonly Tile[]) => void (beside = tiles),
    change: (next: Partial<ExtrusionSettings>) => void (extrusion = { ...extrusion, ...next }),
    /** One frame looking at `visibleTiles`. */
    update(visibleTiles: VisibleTile[], planningZoom: number, timeSeconds: number, renderSurfaceMode: ViewMode = "flat"): void {
      // A camera that sees the whole of the tiles from straight above, its depth going with the height: the closer tiles are chosen by the ground in view, which takes a matrix with an inverse.
      const { tile } = visibleTiles[0]!;
      // A tile is a unit wide: a map a unit wide leaves it narrower than the core tells two points apart.
      const renderMapSize = 2 ** tile.z;
      const [x, y, size] = ImmersiveMapProjection.flatTileOriginAndSize(tile.x, tile.y, tile.z, 0, [0, 0], renderMapSize);
      // The point looked at, the world's origin, is the tile's middle.
      const pan = [(-2 * (x + size / 2)) / renderMapSize, (2 * (y + size / 2)) / renderMapSize] as const;
      const projectionView = new Float64Array([1 / size, 0, 0, 0, 0, 1 / size, 0, 0, 0, 0, -0.5 / size, 0, 0, 0, 0.5, 1]);
      const ground = visibleTiles.map((placeIn) => makePlaceTile({ tile: placeIn.tile, gpu: {} as GpuTile, buildings: loaded.get(tileKey(placeIn.tile)) }, placeIn));
      const besideBuildings = beside.map((at) => ({ placeIn: { tile: at, worldWrap: 0 }, cells: allCells, tile: loaded.get(tileKey(at))! }));
      state = { tileZoomLevel: tile.z, groundPlacements: ground, placementVersion: ++placementVersion, besideBuildings, treePlacements: [], renderSurfaceMode, flatRenderState: { pan, renderMapSize }, cameraEye: [0, 0, size], timeSeconds, projectionView };
      subsystem.update({ ...context, planningZoom });
    },
    draw(layer: "buildingExtrusion" | "shadowCasters" | "farShadowCasters" = "buildingExtrusion") {
      const { pass, draws } = makeFakePass();
      const encoder = { beginComputePass: () => ({ setPipeline: () => undefined, setBindGroup: () => undefined, dispatchWorkgroups: () => undefined, end: () => undefined }) };
      subsystem.prepareGPU(context, encoder as unknown as GPUCommandEncoder);
      subsystem.encode(layer, pass, context);
      return draws;
    },
  };
}

describe("BuildingExtrusionSubsystem", () => {
  test.each([tile13, tile14, tile15])("the 90 m roof is 90 m above the wall's foot at z$z", (tile) => {
    const scene = makeScene([tile]);
    scene.update(lookingAt(tile), tile.z, 0);
    scene.draw();
    // Read the worker's 14.2 fixed-point z and the two values sent to the
    // shader. A metre of height has a different packing at each tile zoom.
    const { buffer, geometry } = scene.loaded.get(tileKey(tile))!;
    const vertices = new DataView(buffer.getMappedRange(), geometry.vertexOffset, geometry.vertexByteCount);
    let roof = 0;
    for (let offset = 4; offset < vertices.byteLength; offset += EXTRUDED_VERTEX_STRIDE) {
      roof = Math.max(roof, vertices.getInt16(offset, true) / 4);
    }
    const draw = scene.drawParameters.f32;
    expect(roof * draw[10]! / draw[16]!).toBeCloseTo(90);
  });

  test.each([
    [13, tile13],
    [14, tile14],
    [15.5, tile15],
  ] as const)("at zoom %d a building leaves the world in the same frame as its replacement, and casts for it by its far faces", (zoom, tile) => {
    const scene = makeScene([tile]);
    scene.update(lookingAt(tile), zoom, 0);
    const whole = scene.draw();
    expect(whole).toHaveLength(1);
    expect(scene.subsystem.standing.map((s) => s.placeIn)).toEqual(lookingAt(tile));
    const [caster] = scene.subsystem.casters;
    expect(caster).toMatchObject({ resident: scene.loaded.get(tileKey(tile)), riseStep: 1 });

    scene.update(lookingAt(tile), zoom, 1);
    // The model tiles update after the buildings, in the same frame.
    scene.models.drawnModelIDs = new Set(["tower"]);
    const replaced = scene.subsystem.casters[0]!.resident;
    expect(replaced, "invalidate the shadow of the old box").not.toBe(caster!.resident);
    const without = scene.draw();
    expect(without).toHaveLength(1);
    expect(without[0]!.indexCount).toBeLessThan(whole[0]!.indexCount);
    for (const layer of ["shadowCasters", "farShadowCasters"] as const) {
      const shadows = scene.draw(layer);
      // The buildings that cast whole, then every building of the tile by its far faces.
      expect(shadows).toHaveLength(2);
      expect(shadows[0]!.indexBuffer).toBe(without[0]!.indexBuffer);
      expect(shadows[0]!.indexCount).toBe(without[0]!.indexCount);
      expect(shadows[1]!.indexBuffer).toBe(whole[0]!.indexBuffer);
      expect(shadows[1]!.indexCount).toBe(whole[0]!.indexCount);
      expect(shadows[1]!.pipeline).not.toBe(shadows[0]!.pipeline);
    }
    expect(scene.subsystem.casters[0]!.resident).toBe(replaced);

    // A model the app has hidden: its building casts nothing.
    scene.models.hiddenDrawnModelIDs = new Set(["tower"]);
    const hiddenCaster = scene.subsystem.casters[0]!.resident;
    expect(hiddenCaster, "the shadow map is drawn again").not.toBe(replaced);
    const hidden = scene.draw("shadowCasters");
    expect(hidden).toHaveLength(2);
    expect(hidden[1]!.indexCount).toBe(without[0]!.indexCount);
    scene.models.hiddenDrawnModelIDs = new Set();
    expect(scene.subsystem.casters[0]!.resident).toBe(replaced);

    scene.update(lookingAt(tile), zoom, 2);
    scene.models.drawnModelIDs = new Set();
    expect(scene.subsystem.casters[0]!.resident).toBe(caster!.resident);
    expect(scene.draw()[0]!.indexCount, "the model gone, the building is back").toBe(whole[0]!.indexCount);
    expect(scene.draw("shadowCasters")[0]!.indexBuffer).toBe(whole[0]!.indexBuffer);
  });

  test("short of the setting's zoom they lie flat and cast nothing", () => {
    const scene = makeScene([tile14], { buildingsMinimumZoom: 15, riseSeconds: 0.6 });
    scene.update(lookingAt(tile14), 14.5, 0);
    expect(scene.draw()).toHaveLength(1);
    expect(scene.drawParameters.f32[16]).toBe(0);
    expect(scene.subsystem.casters).toEqual([]);
    expect(scene.subsystem.standing).toEqual([]);
    expect(scene.subsystem.isRising).toBe(false);
    expect(scene.subsystem.riseOver(tile14), "a label on a flat building is on the ground").toBe(0);
  });

  test("the app's layers draw over the buildings lying flat and under the standing ones, the roads over neither", () => {
    const P = TileSourceStencilPriority;
    const scene = makeScene([tile14], { buildingsMinimumZoom: 14, riseSeconds: 0.6 });
    const marks = () => scene.draw().map((d) => d.stencilReference & P.coveredMask);
    scene.update(lookingAt(tile14), 13.9, 0);
    expect(marks(), "flat").toEqual([P.flatSurfaceBit]);
    scene.update(lookingAt(tile14), 14, 1);
    expect(marks(), "from the first frame of the rise").toEqual([P.surfaceMaskBit]);
    // The layers test the surface mask bit alone, the roads both.
    expect(P.flatSurfaceBit & P.surfaceMaskBit).toBe(0);
    expect(P.flatSurfaceBit | P.surfaceMaskBit).toBe(P.coveredMask);
    expect(P.coveredMask & (P.priorityMask | P.groundHoleBit)).toBe(0);
    expect(P.reference(99), "every source's reference fits its bits").toBeLessThanOrEqual(P.priorityMask);
    expect(flatTileDepthStencil("depth24plus-stencil8", "roadOpaque").stencilReadMask).toBe(P.priorityMask | P.coveredMask);
  });

  test("a rise takes its seconds, and the labels' signature follows it", () => {
    const scene = makeScene([tile14], { buildingsMinimumZoom: 14, riseSeconds: 0.6 });
    scene.update(lookingAt(tile14), 13.9, 0);
    scene.update(lookingAt(tile14), 14, 1);
    expect(scene.subsystem.isRising).toBe(true);
    expect(scene.subsystem.casters[0]!.riseStep).toBe(0);
    const ground = scene.subsystem.roofsSignature;
    scene.update(lookingAt(tile14), 14, 1.3);
    expect(scene.subsystem.casters[0]!.riseStep).toBeGreaterThan(0);
    expect(scene.subsystem.roofsSignature).not.toBe(ground);
    expect(scene.subsystem.riseOver(tile14)).toBeGreaterThan(0);
    scene.update(lookingAt(tile14), 14, 1.7);
    expect(scene.subsystem.isRising).toBe(false);
    expect(scene.subsystem.casters[0]!.riseStep).toBe(1);
  });

  test("a rise of no time stands them up at once and asks for no more frames", () => {
    const scene = makeScene([tile14], { buildingsMinimumZoom: 14, riseSeconds: 0 });
    scene.update(lookingAt(tile14), 13.9, 0);
    scene.update(lookingAt(tile14), 14, 1);
    expect(scene.subsystem.isRising).toBe(false);
    expect(scene.subsystem.casters[0]!.riseStep).toBe(1);
  });

  test("a tile taking over the ground of standing buildings stands at their height", () => {
    const scene = makeScene([tile14, tile15], { riseSeconds: 0.6 });
    scene.update(lookingAt(tile14), 14.9, 0);
    scene.update(lookingAt(tile15), 15, 1);
    expect(scene.subsystem.standing.map((s) => s.placeIn.tile)).toEqual([tile15]);
    expect(scene.subsystem.casters[0]!.riseStep).toBe(1);
  });

  test("near the eye the closer tiles take their ground from the map's as they come in", () => {
    const closer = quarterChild(tile15, 0);
    const scene = makeScene([tile15, closer]);
    scene.update(lookingAt(tile15), 15, 0);
    expect(scene.subsystem.tileCount, "none is asked for from farther").toBe(0);
    scene.update(lookingAt(tile15), 16.2, 1);
    expect(scene.subsystem.tileCount).toBeGreaterThan(0);
    expect(scene.subsystem.pendingCount).toBeGreaterThan(0);
    const cells = new Map(scene.subsystem.casters.map(({ placeIn, cells }) => [placeIn.tile.z, cells]));
    expect(cells.get(16)).toEqual(allCells);
    expect(cells.get(15), "the ones still on their way are the map tile's").toEqual(cellsOfQuarters(0b1110));
  });

  test("a tile with models alone is placed for them, and draws, stands and casts nothing of the buildings'", () => {
    const scene = makeScene([], {}, [tile14]);
    scene.update(lookingAt(tile14), 14, 0);
    expect(scene.subsystem.placements).toEqual([{ placeIn: lookingAt(tile14)[0], cells: allCells, tile: scene.loaded.get(tileKey(tile14)) }]);
    expect(scene.subsystem.placements[0]!.tile.models).toBeDefined();
    expect(scene.subsystem.standing).toEqual([]);
    expect(scene.subsystem.isRising).toBe(false);
    expect(scene.draw()).toEqual([]);
    expect(scene.subsystem.casters).toEqual([]);
  });

  test("the tiles beside the view are placed for their models, and draw and cast nothing of the buildings'", () => {
    const next: Tile = { ...tile14, x: tile14.x + 1 };
    const scene = makeScene([tile14, next]);
    scene.standBeside([next]);
    scene.update(lookingAt(tile14), 14, 0);
    expect(scene.subsystem.placements.map((p) => p.placeIn)).toEqual(lookingAt(tile14));
    expect(scene.subsystem.besidePlacements.map((p) => p.placeIn)).toEqual(lookingAt(next));
    expect(scene.draw()).toHaveLength(1);
    expect(scene.subsystem.casters).toHaveLength(1);
  });

  test("off the flat map no building draws", () => {
    const scene = makeScene([tile14]);
    scene.update(lookingAt(tile14), 14, 0, "spherical");
    expect(scene.subsystem.tileCount).toBe(0);
    expect(scene.draw()).toEqual([]);
  });

  test("a map without the closer tiles keeps its own to any zoom", () => {
    const scene = makeScene([tile15]);
    scene.removeSource();
    scene.update(lookingAt(tile15), 17, 0);
    expect(scene.subsystem.tileCount).toBe(0);
    expect(scene.draw()).toHaveLength(1);
  });
});
