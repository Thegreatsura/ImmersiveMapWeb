// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The pipelines the 3D models draw with, the Swift `ModelTilePipeline` and
 * `SceneModelPipeline` with the depth-stencil states of
 * `SharedRenderResources` they draw under (in WebGPU a pipeline carries its
 * depth-stencil state):
 *
 * - the model tiles (scene-models/shaders/model-tile.wgsl): the opaque
 *   world-pass pipeline and its variant that drops the fragments below the
 *   ground for a tile coming up out of it, over the vertex a model tile
 *   carries, in the tile's space, its colours and its model's height with
 *   it, the casters' of the shadow meshes, and the same three over the
 *   parts a tile's generated houses repeat, a shape drawn once for every
 *   placement of it (`instancedModelTileVertex`);
 * - the app's scene models (scene-model.wgsl): the opaque pipeline, the two
 *   model draws of the ground cut (inside the ground hole whole, outside it
 *   with the fragments below the surface dropped), the two footprint draws
 *   that raise and lower the ground hole bit, and the casters.
 *
 * Every world-pass draw tests and writes the scene depth (less-equal) and
 * raises the surface mask bit where it lands, as the buildings do, so the
 * horizon's haze and what lies on the ground pass the models by. The frame
 * group is the buildings' (`StandingPipelines.standingFrameLayout`): the
 * camera, their fog and the shadows.
 */

import { clipDistanceVariant } from "../../globe/clip-distance-variant.ts";
import clipDistancesLibrary from "../../globe/shaders/clip-distances.wgsl?raw";
import groundFog from "../../ground-fog/shaders/ground-fog.wgsl?raw";
import shadowLibrary from "../../shadows/shaders/shadow.wgsl?raw";
import { ShadowCascadeAtlas } from "../../shadows/shadow-cascade-atlas.ts";
import standingFrame from "../../tile/shaders/standing-frame.wgsl?raw";
import { TileSourceStencilPriority } from "../../tile/drawers/depth-rank.ts";
import { ModelTileFrameLighting } from "../model-tiles/lighting/model-tile-frame-lighting.ts";
import type { ModelTileInstanceMesh } from "../model-tiles/model-tile-mesh.ts";
import { MODEL_PART_PLACEMENT_STRIDE, MODEL_PART_STORAGE_HEADER, MODEL_PART_VERTEX_STRIDE } from "../model-tiles/model-tile-parts.ts";
import { placeholderModelSurfaces } from "../model-tiles/model-tile-surfaces.ts";
import type { StandingPipelines } from "../../tile/pipelines/standing-pipelines.ts";
import type { TilePipelineContext } from "../../tile/pipelines/tile-pipeline.ts";
import modelTileSource from "../shaders/model-tile.wgsl?raw";
import sceneModelSource from "../shaders/scene-model.wgsl?raw";
import { stageEntry } from "../../render/core/stage-constants.ts";

/** The 24-byte vertex of a model tile (`CompactTile` in the core, `ModelTileContents.vertexStride` in Swift). */
export const MODEL_TILE_VERTEX_STRIDE = 24;

/** The scene models' canonical interleaved vertex: position @0, normal @12, uv @24 (Swift `SceneModelAssetLoader`). */
export const SceneModelVertexLayout = { stride: 32, normalOffset: 12, uvOffset: 24 } as const;

/** One scene model draw's record (scene-model.wgsl `SceneModelDraw`): a matrix and four vec4f. */
export const SCENE_MODEL_DRAW_BYTES = 128;

/**
 * The model tile vertex through the formats WebGPU has (no three-component
 * 16-bit format): the position as the first three of four shorts, the
 * normal in the fourth's place as two bytes, the colour and the light, the
 * windows drawn on a wall (where on the wall the vertex stands as two
 * shorts, then the window and its glass), and the height of the vertex's
 * model in metres as the first of two shorts. The height is in the vertex
 * because a tile is one draw, which cannot say it for each model.
 */
const modelTileVertexLayout: GPUVertexBufferLayout = {
  arrayStride: MODEL_TILE_VERTEX_STRIDE,
  attributes: [
    { shaderLocation: 0, offset: 0, format: "unorm16x4" },
    { shaderLocation: 1, offset: 6, format: "snorm8x2" },
    { shaderLocation: 2, offset: 8, format: "unorm8x4" },
    { shaderLocation: 3, offset: 12, format: "uint16x2" },
    { shaderLocation: 4, offset: 16, format: "uint8x4" },
    { shaderLocation: 5, offset: 20, format: "uint16x2" },
  ],
};

/**
 * The vertex of a shape of a tile's parts (the core's `model_tile::instances`):
 * the position in the shape's own space, the normal with the share of the
 * placement's second tint in the fourth byte, and the UV.
 */
const modelPartVertexLayout: GPUVertexBufferLayout = {
  arrayStride: MODEL_PART_VERTEX_STRIDE,
  attributes: [
    { shaderLocation: 0, offset: 0, format: "float32x3" },
    { shaderLocation: 1, offset: 12, format: "snorm8x4" },
    { shaderLocation: 2, offset: 16, format: "float32x2" },
  ],
};

const modelPartPositionLayout: GPUVertexBufferLayout = {
  arrayStride: MODEL_PART_VERTEX_STRIDE,
  attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }],
};

const sceneModelVertexLayout: GPUVertexBufferLayout = {
  arrayStride: SceneModelVertexLayout.stride,
  attributes: [
    { shaderLocation: 0, offset: 0, format: "float32x3" },
    { shaderLocation: 1, offset: SceneModelVertexLayout.normalOffset, format: "float32x3" },
    { shaderLocation: 2, offset: SceneModelVertexLayout.uvOffset, format: "float32x2" },
  ],
};

const sceneModelPositionLayout: GPUVertexBufferLayout = {
  arrayStride: SceneModelVertexLayout.stride,
  attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }],
};

const P = TileSourceStencilPriority;

/** The scene depth with the surface mask bit raised where the model lands (Swift `sceneModelSurfaceMaskState`). */
function surfaceMask(format: GPUTextureFormat): GPUDepthStencilState {
  const face: GPUStencilFaceState = { compare: "always", failOp: "keep", depthFailOp: "keep", passOp: "replace" };
  return { format, depthWriteEnabled: true, depthCompare: "less-equal", stencilFront: face, stencilBack: face, stencilReadMask: P.priorityMask, stencilWriteMask: P.surfaceMaskBit };
}

/**
 * The ground cut's model draws: the scene depth, the surface mask bit
 * raised where the model lands, and the ground hole bit tested alone, equal
 * to the reference's (raised for the draw inside the hole, clear outside).
 */
function holeTest(format: GPUTextureFormat): GPUDepthStencilState {
  const face: GPUStencilFaceState = { compare: "equal", failOp: "keep", depthFailOp: "keep", passOp: "replace" };
  return { format, depthWriteEnabled: true, depthCompare: "less-equal", stencilFront: face, stencilBack: face, stencilReadMask: P.groundHoleBit, stencilWriteMask: P.surfaceMaskBit };
}

/** The ground hole's footprint draws: depth neither tested nor written, the hole bit raised on every pixel of the outline, or lowered again. */
function holeFootprint(format: GPUTextureFormat, raises: boolean): GPUDepthStencilState {
  const face: GPUStencilFaceState = { compare: "always", failOp: "keep", depthFailOp: "keep", passOp: raises ? "replace" : "zero" };
  return { format, depthWriteEnabled: false, depthCompare: "always", stencilFront: face, stencilBack: face, stencilReadMask: 0, stencilWriteMask: P.groundHoleBit };
}

const casterDepth: GPUDepthStencilState = { format: ShadowCascadeAtlas.depthFormat, depthWriteEnabled: true, depthCompare: "less-equal" };

type Built = {
  modelTile: GPURenderPipeline;
  modelTileClipped: GPURenderPipeline;
  /** The parts of a tile's generated houses, a shape for every placement of it. */
  modelTileInstanced: GPURenderPipeline;
  modelTileInstancedClipped: GPURenderPipeline;
  sceneModel: GPURenderPipeline;
  sceneModelHoleInside: GPURenderPipeline;
  sceneModelHoleOutside: GPURenderPipeline;
  sceneModelFootprintRaise: GPURenderPipeline;
  sceneModelFootprintLower: GPURenderPipeline;
  sceneModelCaster: GPURenderPipeline;
  /** Depth only, from a tile's shadow meshes. */
  modelTileCaster: GPURenderPipeline;
  /** Depth only, from the parts that cast. */
  modelTileInstancedCaster: GPURenderPipeline;
};

export class ModelPipelines {
  private lightingGroup: GPUBindGroup;
  private readonly modelTileLightingLayout: GPUBindGroupLayout;
  private readonly modelTileLightingBuffer: GPUBuffer;
  /** The sampler of the surfaces the models share: they repeat along a wall. */
  private readonly sharedSurfaceSampler: GPUSampler;
  /** The placements of a tile's parts (group 2, `ModelParts` in model-tile.wgsl). */
  private readonly modelPartsLayout: GPUBindGroupLayout;
  private readonly modelPartsGroups = new WeakMap<ModelTileInstanceMesh, GPUBindGroup>();
  /** A scene model submesh's base colour texture and its sampler (group 2). */
  readonly sceneModelTextureLayout: GPUBindGroupLayout;
  /** The scene models' own per-draw records (group 1): their record is larger than the shared one. */
  readonly sceneModelDrawLayout: GPUBindGroupLayout;
  /** The scene models' sampler: repeat, as Model I/O assets expect. */
  readonly sceneModelSampler: GPUSampler;
  private built: Built | undefined;

  constructor(
    private readonly context: TilePipelineContext,
    private readonly standing: StandingPipelines,
    /** The device has `clip-distances`: the below-ground cut is a clip distance and the clipped draws keep early depth. */
    private readonly clipDistances: boolean,
  ) {
    const { device } = context;
    const fragment = GPUShaderStage.FRAGMENT;
    this.modelTileLightingLayout = device.createBindGroupLayout({
      label: "model tile lighting",
      entries: [
        { binding: 0, visibility: fragment, buffer: { minBindingSize: ModelTileFrameLighting.byteLength } },
        { binding: 1, visibility: fragment, texture: { sampleType: "float", viewDimension: "2d-array" } },
        { binding: 2, visibility: fragment, sampler: { type: "filtering" } },
      ],
    });
    this.modelTileLightingBuffer = device.createBuffer({ label: "model tile lighting", size: ModelTileFrameLighting.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.sharedSurfaceSampler = device.createSampler({ label: "shared model surfaces", minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", addressModeU: "repeat", addressModeV: "repeat", maxAnisotropy: 4 });
    // Until the package's surfaces are in (`setSharedSurfaces`), one layer of one flat texel.
    this.lightingGroup = this.makeLightingGroup(placeholderModelSurfaces(device));
    this.modelPartsLayout = device.createBindGroupLayout({
      label: "model tile parts",
      entries: [{ binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage", minBindingSize: MODEL_PART_STORAGE_HEADER + MODEL_PART_PLACEMENT_STRIDE } }],
    });
    this.sceneModelTextureLayout = device.createBindGroupLayout({
      label: "scene model texture",
      entries: [
        { binding: 0, visibility: fragment, texture: { sampleType: "float", viewDimension: "2d" } },
        { binding: 1, visibility: fragment, sampler: { type: "filtering" } },
      ],
    });
    this.sceneModelDrawLayout = device.createBindGroupLayout({
      label: "scene model draws",
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage", minBindingSize: SCENE_MODEL_DRAW_BYTES } }],
    });
    this.sceneModelSampler = device.createSampler({ label: "scene model textures", minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", addressModeU: "repeat", addressModeV: "repeat" });
  }

  /**
   * The model tiles' group 3: the frame's lighting (`ModelTileLighting` in
   * model-tile.wgsl) and the surfaces the models of every tile share
   * (`sharedSurfaces`), with their sampler. Another group once the surfaces
   * are in, so a frame reads it anew.
   */
  get modelTileLightingGroup(): GPUBindGroup {
    return this.lightingGroup;
  }

  /** The surfaces the models share, loaded: a 2D array of one mip pyramid a layer (`ModelTileSurfaces`). */
  setSharedSurfaces(texture: GPUTexture): void {
    this.lightingGroup = this.makeLightingGroup(texture);
  }

  /** The placements of a tile's parts as the instanced pipelines bind them, group 2, made once a tile. */
  modelPartsGroup(parts: ModelTileInstanceMesh): GPUBindGroup {
    let group = this.modelPartsGroups.get(parts);
    if (group === undefined) {
      group = this.context.device.createBindGroup({ label: "model tile parts", layout: this.modelPartsLayout, entries: [{ binding: 2, resource: { buffer: parts.placements } }] });
      this.modelPartsGroups.set(parts, group);
    }
    return group;
  }

  private makeLightingGroup(surfaces: GPUTexture): GPUBindGroup {
    return this.context.device.createBindGroup({
      label: "model tile lighting",
      layout: this.modelTileLightingLayout,
      entries: [
        { binding: 0, resource: { buffer: this.modelTileLightingBuffer } },
        { binding: 1, resource: surfaces.createView({ dimension: "2d-array" }) },
        { binding: 2, resource: this.sharedSurfaceSampler },
      ],
    });
  }

  /** Writes the frame's lighting of the model tiles (`ModelTileFrameLighting.write`). */
  writeModelTileLighting(lighting: Float32Array<ArrayBuffer>): void {
    this.context.device.queue.writeBuffer(this.modelTileLightingBuffer, 0, lighting);
  }

  /** The shared per-draw records' layout the model tiles read. */
  get standingDrawLayout(): GPUBindGroupLayout {
    return this.standing.drawLayout;
  }

  /** The casters' group 0, who read nothing of the frame, and the group 2 of the model tiles' painted pieces, who have no texture. */
  get emptyGroup(): GPUBindGroup {
    return this.standing.emptyGroup;
  }

  get pipelines(): Built {
    if (!this.built) {
      const d = this.descriptors();
      const { device } = this.context;
      const made = {} as Record<keyof Built, GPURenderPipeline>;
      for (const key of Object.keys(d) as (keyof Built)[]) made[key] = device.createRenderPipeline(d[key]);
      this.built = made;
    }
    return this.built;
  }

  /** Builds every pipeline up front, so no frame stalls on a compile. */
  async prewarm(): Promise<void> {
    if (this.built) return;
    const d = this.descriptors();
    const { device } = this.context;
    const keys = Object.keys(d) as (keyof Built)[];
    const pipelines = await Promise.all(keys.map((key) => device.createRenderPipelineAsync(d[key])));
    const made = {} as Record<keyof Built, GPURenderPipeline>;
    keys.forEach((key, i) => (made[key] = pipelines[i]!));
    this.built ??= made;
  }

  private descriptors(): Record<keyof Built, GPURenderPipelineDescriptor> {
    const { device, colorFormat, depthStencilFormat, sampleCount } = this.context;
    const prefix = [clipDistancesLibrary, shadowLibrary, groundFog, standingFrame].join("\n");
    const variant = (source: string) => clipDistanceVariant(prefix + "\n" + source, this.clipDistances);
    const tileCode = variant(modelTileSource);
    const sceneCode = variant(sceneModelSource);
    const tileModule = device.createShaderModule({ label: "model tile", code: tileCode });
    const sceneModule = device.createShaderModule({ label: "scene model", code: sceneCode });
    const s = this.standing;
    // Group 2 is empty: the shader's textured entry points, of the tiles of an older format, are not built.
    const tileLayout = device.createPipelineLayout({ bindGroupLayouts: [s.standingFrameLayout, s.drawLayout, s.emptyLayout, this.modelTileLightingLayout] });
    const sceneLayout = device.createPipelineLayout({ bindGroupLayouts: [s.standingFrameLayout, this.sceneModelDrawLayout, this.sceneModelTextureLayout] });
    const sceneFootprintLayout = device.createPipelineLayout({ bindGroupLayouts: [s.standingFrameLayout, this.sceneModelDrawLayout] });
    // The parts read their placements in group 2, in the world pass and in the casters'.
    const partsLayout = device.createPipelineLayout({ bindGroupLayouts: [s.standingFrameLayout, s.drawLayout, this.modelPartsLayout, this.modelTileLightingLayout] });
    const tileCasterLayout = device.createPipelineLayout({ bindGroupLayouts: [s.emptyLayout, s.drawLayout] });
    const partsCasterLayout = device.createPipelineLayout({ bindGroupLayouts: [s.emptyLayout, s.drawLayout, this.modelPartsLayout] });
    const sceneCasterLayout = device.createPipelineLayout({ bindGroupLayouts: [s.emptyLayout, this.sceneModelDrawLayout] });
    const multisample = { count: sampleCount };
    // The models are wound counter-clockwise seen from outside.
    const opaque: GPUPrimitiveState = { topology: "triangle-list", frontFace: "ccw", cullMode: "back" };
    const both: GPUPrimitiveState = { topology: "triangle-list", cullMode: "none" };
    // The parts draw through the painted pieces' fragment stage: a placement says what a vertex of a piece does.
    const modelTile = (clips: boolean, instanced = false): GPURenderPipelineDescriptor => ({
      label: `model tile${instanced ? " parts" : ""}${clips ? " clipped" : ""}`,
      layout: instanced ? partsLayout : tileLayout,
      vertex: {
        module: tileModule,
        ...stageEntry(tileCode, instanced ? "instancedModelTileVertex" : "compactModelTileVertex", { kModelTileClipsBelowGround: clips ? 1 : 0 }),
        buffers: [instanced ? modelPartVertexLayout : modelTileVertexLayout],
      },
      fragment: {
        module: tileModule,
        ...stageEntry(tileCode, "compactModelTileFragment", {
          kModelTileClipsBelowGround: clips ? 1 : 0,
          kAdaptiveWindowDetail: 1,
        }),
        targets: [{ format: colorFormat }],
      },
      primitive: opaque,
      depthStencil: surfaceMask(depthStencilFormat),
      multisample,
    });
    // A shadow mesh is positions alone, eight bytes a vertex. Only the models
    // that stand in for no building have one: a building casts for the others.
    const tileCaster: GPURenderPipelineDescriptor = {
      label: "model tile caster",
      layout: tileCasterLayout,
      vertex: { module: tileModule, entryPoint: "modelTileShadowVertex", buffers: [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: "unorm16x4" }] }] },
      primitive: both,
      depthStencil: casterDepth,
    };
    const sceneModel = (label: string, clips: boolean, depthStencil: GPUDepthStencilState): GPURenderPipelineDescriptor => ({
      label,
      layout: sceneLayout,
      vertex: { module: sceneModule, ...stageEntry(sceneCode, "sceneModelVertex", { kSceneModelClipsBelowGround: clips ? 1 : 0 }), buffers: [sceneModelVertexLayout] },
      fragment: { module: sceneModule, ...stageEntry(sceneCode, "sceneModelFragment", { kSceneModelClipsBelowGround: clips ? 1 : 0 }), targets: [{ format: colorFormat }] },
      primitive: opaque,
      depthStencil,
      multisample,
    });
    const footprint = (raises: boolean): GPURenderPipelineDescriptor => ({
      label: `scene model footprint ${raises ? "raise" : "lower"}`,
      layout: sceneFootprintLayout,
      vertex: { module: sceneModule, entryPoint: "sceneModelGroundFootprintVertex", buffers: [sceneModelPositionLayout] },
      fragment: { module: sceneModule, entryPoint: "sceneModelFootprintFragment", targets: [{ format: colorFormat, writeMask: 0 }] },
      primitive: both,
      depthStencil: holeFootprint(depthStencilFormat, raises),
      multisample,
    });
    return {
      modelTile: modelTile(false),
      modelTileClipped: modelTile(true),
      modelTileInstanced: modelTile(false, true),
      modelTileInstancedClipped: modelTile(true, true),
      sceneModel: sceneModel("scene model", false, surfaceMask(depthStencilFormat)),
      sceneModelHoleInside: sceneModel("scene model in its ground hole", false, holeTest(depthStencilFormat)),
      sceneModelHoleOutside: sceneModel("scene model outside its ground hole", true, holeTest(depthStencilFormat)),
      sceneModelFootprintRaise: footprint(true),
      sceneModelFootprintLower: footprint(false),
      sceneModelCaster: {
        label: "scene model caster",
        layout: sceneCasterLayout,
        vertex: { module: sceneModule, entryPoint: "sceneModelShadowVertex", buffers: [sceneModelPositionLayout] },
        primitive: both,
        depthStencil: casterDepth,
      },
      modelTileCaster: tileCaster,
      modelTileInstancedCaster: {
        label: "model tile parts caster",
        layout: partsCasterLayout,
        vertex: { module: tileModule, entryPoint: "instancedModelTileShadowVertex", buffers: [modelPartPositionLayout] },
        primitive: both,
        depthStencil: casterDepth,
      },
    };
  }
}
