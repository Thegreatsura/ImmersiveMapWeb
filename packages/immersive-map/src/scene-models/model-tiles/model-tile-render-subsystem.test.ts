// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The model tiles' subsystem over the building tiles a frame places and a
// device that draws nothing: a tile in one draw, the cells of it a camera
// at its edge sees and the quarters a tile standing in for finer ones
// keeps, and what it draws with some of its models hidden.

import { describe, expect, test } from "vitest";
import { daySettings } from "../../testing/day-settings.ts";
import { makeFakeDevice, makeFakePass } from "../../testing/fake-gpu.ts";
import { ImmersiveMapProjection } from "../../geo/immersive-map-projection.ts";
import { DrawParameters } from "../../render/core/draw-parameters.ts";
import { SceneModelFrameState } from "../../render/core/scene-model-frame-state.ts";
import type { FrameContext } from "../../render/frame-engine.ts";
import type { VisibleTile } from "../../tile/placement/place-tile.ts";
import type { StandingFrame } from "../../tile/subsystems/standing-frame.ts";
import type { Tile } from "../../tile/tile.ts";
import { quartersAll } from "../../tile/tile-quarters.ts";
import type { ModelPipelines } from "../pipelines/model-pipelines.ts";
import { HiddenModelTileModels } from "./model-tile-hiding.ts";
import { ModelTileMesh } from "./model-tile-mesh.ts";
import type { ShadowCasterPassPlan } from "../../shadows/shadow-map-reuse-controller.ts";
import { ModelTileRenderSubsystem } from "./model-tile-render-subsystem.ts";
import type { ModelTileCell, ModelTileMeta } from "./model-tile-format.ts";

const tile: Tile = { z: 14, x: 10706, y: 7004 };
/** The stored positions, 0 to 1 across the tile's box, into tile space. */
const positionMatrix = [4096, 0, 0, 0, 0, 4096, 0, 0, 0, 0, 100, 0, 0, 0, 0, 1];

/** Three models of 2, 3 and 4 triangles, one after another in the index buffer: the first and the last of one id. */
const table = [
  { id: "way/1", firstIndex: 0, indexCount: 6 },
  { id: "way/2", firstIndex: 6, indexCount: 9 },
  { id: "way/1", firstIndex: 15, indexCount: 12 },
];

/**
 * The cells of a grid of two a side over the three models, along the curve:
 * south-west, south-east and north-west hold one each, and north-east none.
 */
const cells: ModelTileCell[] = [
  { firstIndex: 0, indexCount: 6, boundsMinimum: [0, 0, 0], boundsMaximum: [2048, 2048, 100] },
  { firstIndex: 6, indexCount: 9, boundsMinimum: [2048, 0, 0], boundsMaximum: [4096, 2048, 100] },
  { firstIndex: 15, indexCount: 12, boundsMinimum: [0, 2048, 0], boundsMaximum: [2048, 4096, 100] },
  { firstIndex: 27, indexCount: 0, boundsMinimum: [0, 0, 0], boundsMaximum: [0, 0, 0] },
];
/** The quarters' bits (tile-quarters.ts). */
const northWest = 1, northEast = 2, southWest = 4, southEast = 8;

/** A house, whose building casts for it, and two objects with separate 2- and 3-triangle shadow meshes. */
const objectTable = [
  { id: "way/1", firstIndex: 0, indexCount: 6, firstVertex: 0 },
  { id: "bridge", firstIndex: 6, indexCount: 9, firstVertex: 10, firstShadowIndex: 0, shadowIndexCount: 6 },
  { id: "pier", firstIndex: 15, indexCount: 12, firstVertex: 20, firstShadowIndex: 6, shadowIndexCount: 9 },
];

type TableModel = { id: string; firstIndex: number; indexCount: number; firstVertex?: number; firstShadowIndex?: number; shadowIndexCount?: number };

function makeMesh(models: readonly TableModel[] = table, grid: readonly ModelTileCell[] = []): ModelTileMesh {
  const { device } = makeFakeDevice();
  const buffer = () => device.createBuffer({ size: 16, usage: 0 });
  const bounds = { boundsMinimum: [0, 0, 0] as const, boundsMaximum: [4096, 4096, 100] as const };
  const meta = { zoom: tile.z, x: tile.x, y: tile.y, indexCount: 27, positionMatrix, ...bounds, cellsPerSide: 2, cells: grid, models: models.map((model) => ({ ...model, ...bounds })) };
  const shadow = models === objectTable ? { vertexBuffer: buffer(), indexBuffer: buffer(), indexCount: 15 } : undefined;
  return new ModelTileMesh(meta as unknown as ModelTileMeta, buffer(), buffer(), shadow);
}

/** A map looking at `tile`, whose building tile is placed with `mesh` for its models. */
function makeScene(mesh: ModelTileMesh | undefined, options: { tiles?: readonly VisibleTile[]; quarters?: number } = {}) {
  const { device } = makeFakeDevice();
  let frames = 0;
  const hidden = new HiddenModelTileModels(() => void frames++);
  // A camera that sees the whole of the tile from straight above.
  const [x, y, size] = ImmersiveMapProjection.flatTileOriginAndSize(tile.x, tile.y, tile.z, 0, [0, 0], 1);
  const flatRenderState = { pan: [-2 * (x + size / 2), 2 * (y + size / 2)] as const, renderMapSize: 1 };
  const projectionView = new Float64Array([1 / size, 0, 0, 0, 0, 1 / size, 0, 0, 0, 0, 0, 0, 0, 0, 0.5, 1]);
  const state = new SceneModelFrameState();
  let time = 0;
  let isOn = true;
  let quarters = options.quarters ?? quartersAll;
  const named = (label: string) => ({ label });
  const pipelines = {
    pipelines: { modelTile: named("tile"), modelTileClipped: named("rising"), modelTileCaster: named("caster") },
    writeModelTileLighting: () => undefined,
  } as unknown as ModelPipelines;
  // The light looks straight down, and the far window's pass runs as `farPass` says.
  let farPass: ShadowCasterPassPlan | undefined;
  const shadows = { frameState: { lightProjectionView: projectionView.slice(), farLightProjectionView: projectionView.slice(), mapResolution: 2048, get casterPasses() { return farPass === undefined ? undefined : new Map([["far", farPass]]); } } };
  const visibleTiles = options.tiles ?? [{ tile, worldWrap: 0 }];
  const subsystem = new ModelTileRenderSubsystem(
    pipelines,
    { bindGroup: () => ({}), shadows } as unknown as StandingFrame,
    () => ({ isOn, minimumZoom: 13, distanceZoomDrop: 0, riseSeconds: 1, depthBias: () => 0, scene: daySettings.scene, darkness: 0 }),
    () => ({
      renderSurfaceMode: "flat",
      planningZoom: 14,
      flatRenderState,
      cameraEye: [0, 0, size],
      projectionView,
      timeSeconds: time,
      placements: visibleTiles.map((placeIn) => ({ placeIn, quarters, tile: { models: mesh } })),
      standingBuildings: [],
    }),
    state,
    () => hidden.modelIDs,
  );
  const context = { planningZoom: 14, drawWidth: 800, drawHeight: 800, drawParameters: new DrawParameters(device, "test") } as unknown as FrameContext;
  const counts = (layer: "sceneModels" | "shadowCasters" | "farShadowCasters") => {
    const { pass, draws } = makeFakePass();
    if (layer !== "sceneModels") subsystem.prepareShadowGPU(layer, context);
    subsystem.encode(layer, pass, context);
    return draws.map((draw) => [draw.pipeline, draw.firstIndex, draw.indexCount]);
  };
  return {
    state,
    hidden,
    subsystem,
    context,
    counts,
    projectionView,
    setFarPass: (plan: ShadowCasterPassPlan | undefined) => void (farPass = plan),
    setQuarters: (mask: number) => void (quarters = mask),
    turnOff: () => void (isOn = false),
    frames: () => frames,
    frame(at: number): void {
      time = at;
      state.reset();
      subsystem.update(context);
      subsystem.prepareGPU(context);
    },
  };
}

/** Two frames: the tile coming up, and drawn standing. */
function standing(mesh: ModelTileMesh | undefined, options: { tiles?: readonly VisibleTile[]; quarters?: number } = {}) {
  const scene = makeScene(mesh, options);
  scene.frame(0);
  scene.frame(3);
  return scene;
}

describe("a tile's models", () => {
  test("are one draw of 32-bit indices from the tile's first vertex, rising and standing", () => {
    const scene = makeScene(makeMesh(table, cells));
    scene.frame(0);
    scene.frame(0.5);
    expect(scene.counts("sceneModels")).toEqual([["rising", 0, 27]]);
    expect(scene.subsystem.isActive).toBe(true);
    scene.frame(3);
    const { pass, draws } = makeFakePass();
    scene.subsystem.encode("sceneModels", pass, scene.context);
    expect(draws.map((draw) => [draw.pipeline, draw.indexFormat, draw.firstIndex, draw.indexCount, draw.baseVertex])).toEqual([["tile", "uint32", 0, 27, 0]]);
    expect(scene.subsystem.isActive).toBe(false);
    expect([...scene.state.drawnModelIDs]).toEqual(["way/1", "way/2"]);
  });

  test("are not drawn with the models off, and stand in for no building", () => {
    const scene = standing(makeMesh());
    scene.turnOff();
    scene.frame(4);
    expect(scene.counts("sceneModels")).toEqual([]);
    expect(scene.state.drawnModelIDs.size).toBe(0);
  });

  test("a building tile that carries none draws none", () => {
    const scene = standing(undefined);
    expect(scene.counts("sceneModels")).toEqual([]);
    expect(scene.state.hasDrawnModels).toBe(false);
  });
});

describe("the cells of a tile", () => {
  test("out of the camera's view are left out, the ones in view one run", () => {
    const scene = standing(makeMesh(table, cells));
    // The camera moves west until the tile's eastern half is past the view's edge.
    scene.projectionView[12] = 1.25;
    scene.frame(4);
    expect(scene.counts("sceneModels"), "the western cells are apart on the curve").toEqual([["tile", 0, 6], ["tile", 15, 12]]);
    // And north until only the north-western cell is left.
    scene.projectionView[13] = -1.25;
    scene.frame(5);
    expect(scene.counts("sceneModels")).toEqual([["tile", 15, 12]]);
    expect([...scene.state.drawnModelIDs], "the buildings of the models out of view stay out").toEqual(["way/1", "way/2"]);
  });

  test("of the quarters a finer tile has taken are left out", () => {
    const scene = standing(makeMesh(table, cells), { quarters: southWest | southEast });
    expect(scene.counts("sceneModels"), "the southern quarters follow one another").toEqual([["tile", 0, 15]]);
    scene.setQuarters(northWest);
    scene.frame(4);
    expect(scene.counts("sceneModels")).toEqual([["tile", 15, 12]]);
    scene.setQuarters(northEast);
    scene.frame(5);
    expect(scene.counts("sceneModels"), "a quarter with no model").toEqual([]);
    scene.setQuarters(northWest | southWest | southEast);
    scene.hidden.setModelIDs(["way/2"]);
    scene.frame(6);
    expect(scene.counts("sceneModels"), "less the model the app hid").toEqual([["tile", 0, 6], ["tile", 15, 12]]);
  });

  test("a tile whose cells do not cut it into triangles draws whole", () => {
    const broken = cells.map((cell, i) => (i === 1 ? { ...cell, firstIndex: 7 } : cell));
    const scene = standing(makeMesh(table, broken), { quarters: southWest });
    expect(scene.counts("sceneModels")).toEqual([["tile", 0, 27]]);
  });
});

describe("the models that stand in for no building", () => {
  const objects = () => makeMesh(objectTable);

  test("cast once by their shadow meshes while the house casts nothing of its own", () => {
    const scene = makeScene(objects());
    scene.frame(0);
    scene.frame(0.5);
    expect(scene.counts("shadowCasters"), "a rising tile casts nothing").toEqual([]);
    expect(scene.subsystem.shadowCasterSignature).toBe(0);
    scene.frame(3);
    expect(scene.counts("sceneModels")).toEqual([["tile", 0, 27]]);
    // The two shadow meshes follow one another: one draw.
    expect(scene.counts("shadowCasters")).toEqual([["caster", 0, 15]]);
    expect(scene.counts("farShadowCasters")).toEqual([["caster", 0, 15]]);
    const standing = scene.subsystem.shadowCasterSignature;
    expect(standing).not.toBe(0);
    scene.frame(4);
    expect(scene.subsystem.shadowCasterSignature, "the same casters keep the shadow map").toBe(standing);
  });

  test("cast no shadow while the app hides them, and the shadow map is drawn again", () => {
    const scene = standing(objects());
    const whole = scene.subsystem.shadowCasterSignature;
    scene.hidden.setModelIDs(["bridge"]);
    scene.frame(4);
    expect(scene.counts("shadowCasters")).toEqual([["caster", 6, 9]]);
    const cut = scene.subsystem.shadowCasterSignature;
    expect(cut).not.toBe(whole);
    scene.hidden.setModelIDs(["bridge", "pier"]);
    scene.frame(5);
    expect(scene.counts("shadowCasters")).toEqual([]);
    expect(scene.subsystem.shadowCasterSignature, "nothing casts").toBe(0);
    scene.hidden.setModelIDs([]);
    scene.frame(6);
    expect(scene.counts("shadowCasters")).toEqual([["caster", 0, 15]]);
    expect([0, whole, cut]).not.toContain(scene.subsystem.shadowCasterSignature);
  });

  test("are in a kept slice already, and are drawn over a region drawn again", () => {
    const scene = standing(objects());
    scene.setFarPass({ added: new Set(["a building tile"]), removed: [], hole: undefined });
    expect(scene.counts("farShadowCasters")).toEqual([]);
    expect(scene.counts("shadowCasters")).toEqual([["caster", 0, 15]]);
    scene.setFarPass({ added: new Set(), removed: ["a building tile"], hole: undefined, region: { scissor: [0, 0, 8, 8], cullingProjectionView: new Float64Array(16) } });
    expect(scene.counts("farShadowCasters")).toEqual([["caster", 0, 15]]);
    const outside = new Float64Array(16);
    outside[12] = 2;
    scene.setFarPass({ added: new Set(), removed: ["a building tile"], hole: undefined, region: { scissor: [0, 0, 8, 8], cullingProjectionView: outside } });
    expect(scene.counts("farShadowCasters")).toEqual([]);
  });

  test("a tile with no shadow mesh casts nothing: its buildings cast for its models", () => {
    const scene = standing(makeMesh());
    expect(scene.counts("shadowCasters")).toEqual([]);
    expect(scene.subsystem.shadowCasterSignature).toBe(0);
  });

  test("an object outside the eye's view still casts into the light's window", () => {
    const scene = standing(objects());
    const signature = scene.subsystem.shadowCasterSignature;
    scene.projectionView[12] = 12;
    scene.frame(4);
    expect(scene.counts("shadowCasters")).toEqual([["caster", 0, 15]]);
    expect(scene.subsystem.shadowCasterSignature).toBe(signature);
  });
});

describe("models hidden by their ids", () => {
  test("go from the world pass, and come back", () => {
    const scene = standing(makeMesh());
    const whole = [["tile", 0, 27]];
    expect(scene.counts("sceneModels")).toEqual(whole);

    scene.hidden.setModelIDs(["way/2", "way/404"]);
    scene.frame(4);
    expect(scene.counts("sceneModels")).toEqual([["tile", 0, 6], ["tile", 15, 12]]);
    expect([...scene.state.drawnModelIDs], "its building stays out").toEqual(["way/1", "way/2"]);
    expect([...scene.state.hiddenDrawnModelIDs], "and casts nothing").toEqual(["way/2"]);
    expect(scene.counts("shadowCasters")).toEqual([]);

    scene.hidden.setModelIDs([]);
    scene.frame(5);
    expect(scene.counts("sceneModels")).toEqual(whole);
    expect(scene.state.hiddenDrawnModelIDs.size).toBe(0);
  });

  test("go with every range of their id, and a tile of nothing else draws nothing", () => {
    const scene = standing(makeMesh());
    scene.hidden.setModelIDs(["way/1"]);
    scene.frame(4);
    expect(scene.counts("sceneModels")).toEqual([["tile", 6, 9]]);
    scene.hidden.setModelIDs(["way/1", "way/2"]);
    scene.frame(5);
    expect(scene.counts("sceneModels")).toEqual([]);
    expect(scene.state.drawnModelIDs.size).toBe(2);
    expect(scene.counts("shadowCasters")).toEqual([]);
    expect(scene.subsystem.shadowCasterSignature).toBe(0);
  });

  test("hold in every copy of the world and in a tile placed after they were hidden", () => {
    const scene = makeScene(makeMesh(), { tiles: [{ tile, worldWrap: 0 }, { tile, worldWrap: 1 }] });
    scene.hidden.setModelIDs(["way/2"]);
    for (const at of [0, 3]) scene.frame(at);
    expect(scene.counts("sceneModels").length).toBeGreaterThan(0);
    expect(scene.counts("sceneModels").every(([, first]) => first !== 6)).toBe(true);
  });

  test("ask for a frame when the set is another", () => {
    const scene = makeScene(makeMesh());
    scene.hidden.setModelIDs(["way/2"]);
    scene.hidden.setModelIDs(new Set(["way/2"]));
    expect(scene.frames()).toBe(1);
  });

  test("stay in a tile whose table does not cut it into triangles", () => {
    const broken = [{ id: "way/1", firstIndex: 1, indexCount: 3 }];
    const scene = makeScene(makeMesh(broken));
    scene.hidden.setModelIDs(["way/1"]);
    for (const at of [0, 3]) scene.frame(at);
    expect(scene.counts("sceneModels")).toEqual([["tile", 0, 27]]);
  });
});
