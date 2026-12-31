// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// The model tiles' subsystem over the building tiles a frame places and a
// device that draws nothing: a tile in one draw, the cells of it a camera
// at its edge sees and the models a tile partly under finer ones
// keeps, what it draws with some of its models hidden, and the parts of its
// houses within a frame's limits.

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
import { allCells, cellsOfQuarters } from "../../buildings/building-tile-cells.ts";
import { quartersAll } from "../../tile/tile-quarters.ts";
import type { ModelPipelines } from "../pipelines/model-pipelines.ts";
import { HiddenModelTileModels } from "./model-tile-hiding.ts";
import { ModelTileInstanceMesh, ModelTileMesh } from "./model-tile-mesh.ts";
import { ModelTilePartLoad, type ModelTileParts } from "./model-tile-parts.ts";
import type { ShadowCasterPassPlan } from "../../shadows/shadow-map-reuse-controller.ts";
import { ModelTileRenderSubsystem } from "./model-tile-render-subsystem.ts";
import type { ModelTileCell, ModelTileMeta } from "./model-tile-format.ts";

const tile: Tile = { z: 14, x: 10706, y: 7004 };
/** The stored positions, 0 to 1 across the tile's box, into tile space. */
const positionMatrix = [4096, 0, 0, 0, 0, 4096, 0, 0, 0, 0, 100, 0, 0, 0, 0, 1];

/** Three models of 2, 3 and 4 triangles, one after another in the index buffer: the first and the last of one id. */
const table = [
  { id: "way/1", firstIndex: 0, indexCount: 6, buildingCell: 32 },
  { id: "way/2", firstIndex: 6, indexCount: 9, buildingCell: 48 },
  { id: "way/1", firstIndex: 15, indexCount: 12, buildingCell: 0 },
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

type TableModel = { buildingCell?: number; id: string; firstIndex: number; indexCount: number; firstVertex?: number; firstShadowIndex?: number; shadowIndexCount?: number };

function makeMesh(models: readonly TableModel[] = table, grid: readonly ModelTileCell[] = []): ModelTileMesh {
  const { device } = makeFakeDevice();
  const buffer = () => device.createBuffer({ size: 16, usage: 0 });
  const bounds = { boundsMinimum: [0, 0, 0] as const, boundsMaximum: [4096, 4096, 100] as const };
  const meta = { zoom: tile.z, x: tile.x, y: tile.y, indexCount: 27, positionMatrix, ...bounds, cellsPerSide: 2, cells: grid, models: models.map((model) => ({ buildingCell: 0, ...model, ...bounds })) };
  const shadow = models === objectTable ? { vertexBuffer: buffer(), indexBuffer: buffer(), indexCount: 15 } : undefined;
  return new ModelTileMesh(meta as unknown as ModelTileMeta, buffer(), buffer(), shadow);
}

/** A house with parts, a landmark without any, and a house with parts that casts by one, each in a cell of its own. */
const partTable = [
  { id: "house/a", firstIndex: 0, indexCount: 6 },
  { id: "landmark", firstIndex: 6, indexCount: 9 },
  { id: "house/b", firstIndex: 15, indexCount: 12, firstShadowIndex: 0, shadowIndexCount: 6 },
];
const run = (ownerFirst: number, ownerEnd: number, firstIndex: number, indexCount: number, firstInstance: number, instanceEnd: number) => ({ ownerFirst, ownerEnd, firstIndex, indexCount, firstInstance, instanceEnd });
/** A shape of four triangles on both houses, one of two on the second, and a caster under the second. */
const tileParts: Pick<ModelTileParts, "runs" | "shadowRuns" | "placementCount"> = {
  runs: [run(0, 6, 0, 12, 0, 3), run(15, 27, 0, 12, 3, 5), run(15, 27, 12, 6, 5, 6)],
  shadowRuns: [run(0, 6, 18, 6, 6, 8)],
  placementCount: 8,
};

/** A tile with parts: `models` with the runs of `parts`, on the GPU with `uploaded` and painted without. */
function makePartMesh(models: readonly TableModel[] = partTable, parts = tileParts, uploaded = true, at: Tile = tile): ModelTileMesh {
  const { device } = makeFakeDevice();
  const buffer = () => device.createBuffer({ size: 16, usage: 0 });
  const bounds = { boundsMinimum: [0, 0, 0] as const, boundsMaximum: [4096, 4096, 100] as const };
  const meta = { zoom: at.z, x: at.x, y: at.y, indexCount: 27, positionMatrix, ...bounds, cellsPerSide: 2, cells, models: models.map((model) => ({ buildingCell: 0, ...model, ...bounds })) } as unknown as ModelTileMeta;
  const empty = new Uint8Array(0);
  const load = ModelTilePartLoad.of({ ...parts, vertices: empty, indices: empty, storage: empty }, meta);
  const shadow = models.some((model) => (model.shadowIndexCount ?? 0) > 0) ? { vertexBuffer: buffer(), indexBuffer: buffer(), indexCount: 6 } : undefined;
  const instances = uploaded ? new ModelTileInstanceMesh(parts, 27, 6, buffer(), buffer(), buffer()) : undefined;
  return new ModelTileMesh(meta, buffer(), buffer(), shadow, instances, uploaded ? load : load.painted(meta));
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
  let isPlaced = true;
  let quarters = options.quarters ?? quartersAll;
  let zoom = 14;
  let partLimits = { frameTriangles: 1e6, framePlacements: 1e6, frameDrawCalls: 1e6 };
  const named = (label: string) => ({ label });
  const pipelines = {
    pipelines: {
      modelTile: named("tile"),
      modelTileClipped: named("rising"),
      modelTileCaster: named("caster"),
      modelTileInstanced: named("parts"),
      modelTileInstancedClipped: named("rising parts"),
      modelTileInstancedCaster: named("parts caster"),
    },
    modelPartsGroup: () => ({}),
    writeModelTileLighting: () => undefined,
  } as unknown as ModelPipelines;
  // The light looks straight down, and the far window's pass runs as `farPass` says.
  let farPass: ShadowCasterPassPlan | undefined;
  const shadows = { frameState: { lightProjectionView: projectionView.slice(), farLightProjectionView: projectionView.slice(), mapResolution: 2048, get casterPasses() { return farPass === undefined ? undefined : new Map([["far", farPass]]); } } };
  const visibleTiles = options.tiles ?? [{ tile, worldWrap: 0 }];
  const subsystem = new ModelTileRenderSubsystem(
    pipelines,
    { bindGroup: () => ({}), shadows } as unknown as StandingFrame,
    () => ({ isOn, minimumZoom: 13, riseSeconds: 1, depthBias: () => 0, scene: daySettings.scene, darkness: 0, partLimits }),
    () => ({
      renderSurfaceMode: "flat",
      planningZoom: zoom,
      flatRenderState,
      cameraEye: [0, 0, size],
      projectionView,
      timeSeconds: time,
      placements: !isPlaced ? [] : visibleTiles.map((placeIn) => ({ placeIn, cells: quarters === quartersAll ? allCells : cellsOfQuarters(quarters), tile: { models: mesh } })),
      besidePlacements: [],
      standingBuildings: [],
    }),
    state,
    () => hidden.modelIDs,
  );
  const context = {
    get planningZoom() {
      return zoom;
    },
    drawWidth: 800,
    drawHeight: 800,
    drawParameters: new DrawParameters(device, "test"),
  } as unknown as FrameContext;
  const encoded = (layer: "sceneModels" | "shadowCasters" | "farShadowCasters") => {
    const { pass, draws } = makeFakePass();
    if (layer !== "sceneModels") subsystem.prepareShadowGPU(layer, context);
    subsystem.encode(layer, pass, context);
    return draws;
  };
  const counts = (layer: "sceneModels" | "shadowCasters" | "farShadowCasters") => encoded(layer).map((draw) => [draw.pipeline, draw.firstIndex, draw.indexCount]);
  /** The draws with the placements each takes. */
  const placed = (layer: "sceneModels" | "shadowCasters" | "farShadowCasters") => encoded(layer).map((draw) => [draw.pipeline, draw.firstIndex, draw.indexCount, draw.instanceCount]);
  return {
    state,
    hidden,
    subsystem,
    context,
    counts,
    placed,
    projectionView,
    setZoom: (value: number) => void (zoom = value),
    setPartLimits: (limits: Partial<typeof partLimits>) => void (partLimits = { ...partLimits, ...limits }),
    setFarPass: (plan: ShadowCasterPassPlan | undefined) => void (farPass = plan),
    setQuarters: (mask: number) => void (quarters = mask),
    turnOff: () => void (isOn = false),
    /** Whether the building tile is in: a map opens without it. */
    setPlaced: (value: boolean) => void (isPlaced = value),
    frames: () => frames,
    frame(at: number): void {
      time = at;
      state.reset();
      subsystem.update(context);
      subsystem.prepareGPU(context);
    },
  };
}

/** A map that opens without the tile, half way through the rise of it: a tile of the map's first frame stands at once. */
function rising(mesh: ModelTileMesh) {
  const scene = makeScene(mesh);
  scene.setPlaced(false);
  scene.frame(-1);
  scene.setPlaced(true);
  scene.frame(0);
  scene.frame(0.5);
  return scene;
}

/** Two frames of a map with the tile, standing from the first. */
function standing(mesh: ModelTileMesh | undefined, options: { tiles?: readonly VisibleTile[]; quarters?: number } = {}) {
  const scene = makeScene(mesh, options);
  scene.frame(0);
  scene.frame(3);
  return scene;
}

describe("a tile's models", () => {
  test("are one draw of 32-bit indices from the tile's first vertex, rising and standing", () => {
    const scene = rising(makeMesh(table, cells));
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
    expect([...scene.state.drawnModelIDs]).toEqual(["way/1", "way/2"]);
    scene.setQuarters(northWest);
    scene.frame(4);
    expect(scene.counts("sceneModels")).toEqual([["tile", 15, 12]]);
    expect([...scene.state.drawnModelIDs], "the building of a model the tile does not draw stays").toEqual(["way/1"]);
    scene.setQuarters(northEast);
    scene.frame(5);
    expect(scene.counts("sceneModels"), "a quarter with no model").toEqual([]);
    expect(scene.state.drawnModelIDs.size).toBe(0);
    scene.setQuarters(northWest | southWest | southEast);
    scene.hidden.setModelIDs(["way/2"]);
    scene.frame(6);
    expect(scene.counts("sceneModels"), "less the model the app hid").toEqual([["tile", 0, 6], ["tile", 15, 12]]);
  });

  test("a tile whose cells do not cut it into triangles draws whole", () => {
    const broken = cells.map((cell, i) => (i === 1 ? { ...cell, firstIndex: 7 } : cell));
    const scene = standing(makeMesh(table, broken));
    scene.projectionView[12] = 1.25;
    scene.frame(4);
    expect(scene.counts("sceneModels")).toEqual([["tile", 0, 27]]);
  });
});

describe("the models that stand in for no building", () => {
  const objects = () => makeMesh(objectTable);

  test("cast once by their shadow meshes while the house casts nothing of its own", () => {
    const scene = rising(objects());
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

describe("the parts of a tile's houses", () => {
  test("draw in place of the houses' painted pieces, a draw for every run of placements of a shape", () => {
    const scene = standing(makePartMesh());
    expect(scene.placed("sceneModels")).toEqual([
      ["tile", 6, 9, 1],
      ["parts", 0, 12, 5],
      ["parts", 12, 6, 1],
    ]);
    expect([...scene.state.drawnModelIDs], "the houses' buildings go").toEqual(["house/a", "landmark", "house/b"]);
  });

  test("follow the cells in view and the models the app hid", () => {
    const scene = standing(makePartMesh());
    // The tile's eastern half, the landmark's, is past the view's edge.
    scene.projectionView[12] = 1.25;
    scene.frame(4);
    expect(scene.placed("sceneModels")).toEqual([
      ["parts", 0, 12, 5],
      ["parts", 12, 6, 1],
    ]);
    scene.projectionView[12] = 0;
    scene.hidden.setModelIDs(["house/a"]);
    scene.frame(5);
    expect(scene.placed("sceneModels")).toEqual([
      ["tile", 6, 9, 1],
      ["parts", 0, 12, 2],
      ["parts", 12, 6, 1],
    ]);
  });

  test("cast in place of the shadow mesh of their house", () => {
    const scene = standing(makePartMesh());
    expect(scene.placed("shadowCasters")).toEqual([["parts caster", 18, 6, 2]]);
    scene.hidden.setModelIDs(["house/b"]);
    scene.frame(4);
    expect(scene.placed("shadowCasters")).toEqual([]);
  });

  test("past a limit of the frame the houses stand as the buildings' boxes, and the landmark stays", () => {
    const scene = standing(makePartMesh());
    const casters = scene.subsystem.shadowCasterSignature;
    scene.setPartLimits({ frameTriangles: 10 });
    scene.frame(4);
    expect(scene.placed("sceneModels")).toEqual([["tile", 6, 9, 1]]);
    expect([...scene.state.drawnModelIDs], "only the landmark leaves its building out").toEqual(["landmark"]);
    expect(scene.placed("shadowCasters"), "a house left to its box casts by the box").toEqual([]);
    expect(scene.subsystem.shadowCasterSignature).not.toBe(casters);
    // The limits are read each frame.
    scene.setPartLimits({ frameTriangles: 1e6 });
    scene.frame(5);
    expect(scene.placed("sceneModels")).toHaveLength(3);
    expect(scene.state.drawnModelIDs.size).toBe(3);
  });

  test("each limit of the frame defers by itself", () => {
    for (const limit of [{ framePlacements: 9 }, { frameDrawCalls: 3 }]) {
      const scene = standing(makePartMesh());
      scene.setPartLimits(limit);
      scene.frame(4);
      expect(scene.placed("sceneModels"), JSON.stringify(limit)).toEqual([["tile", 6, 9, 1]]);
    }
  });

  test("a deferred tile of houses alone draws nothing and hides no building", () => {
    const houses = [partTable[0]!, { id: "house/c", firstIndex: 6, indexCount: 9 }, partTable[2]!];
    const parts = { ...tileParts, runs: [...tileParts.runs, run(6, 15, 12, 6, 8, 9)], placementCount: 9 };
    const scene = standing(makePartMesh(houses, parts));
    expect(scene.placed("sceneModels").every(([pipeline]) => pipeline === "parts")).toBe(true);
    expect(scene.state.hasDrawnModels).toBe(true);
    scene.setPartLimits({ frameTriangles: 0 });
    scene.frame(4);
    expect(scene.placed("sceneModels")).toEqual([]);
    expect(scene.state.drawnModelIDs.size).toBe(0);
    expect(scene.state.hasDrawnModels).toBe(false);
  });

  test("a tile finer than the camera's zoom keeps its houses as boxes", () => {
    const scene = standing(makePartMesh());
    scene.setZoom(13.5);
    scene.frame(4);
    expect(scene.placed("sceneModels")).toEqual([["tile", 6, 9, 1]]);
    expect([...scene.state.drawnModelIDs]).toEqual(["landmark"]);
  });

  test("a tile of a layered zoom never draws the parts of its houses", () => {
    const layered: Tile = { z: 12, x: 2676, y: 1751 };
    const scene = makeScene(makePartMesh(partTable, tileParts, false, layered), { tiles: [{ tile: layered, worldWrap: 0 }] });
    for (const at of [0, 3]) scene.frame(at);
    expect([...scene.state.drawnModelIDs]).toEqual(["landmark"]);
    expect(scene.placed("sceneModels").every(([pipeline, first]) => pipeline === "tile" && first === 6)).toBe(true);
  });

  test("a tile over a limit of a tile draws its houses painted, and counts them in the frame", () => {
    const scene = standing(makePartMesh(partTable, tileParts, false));
    expect(scene.placed("sceneModels")).toEqual([["tile", 0, 27, 1]]);
    expect(scene.state.drawnModelIDs.size).toBe(3);
    // The painted houses are 6 + 12 indices and a shadow mesh of 6, twice: 10 triangles.
    scene.setPartLimits({ frameTriangles: 9 });
    scene.frame(4);
    expect(scene.placed("sceneModels")).toEqual([["tile", 6, 9, 1]]);
    expect([...scene.state.drawnModelIDs]).toEqual(["landmark"]);
  });
});
