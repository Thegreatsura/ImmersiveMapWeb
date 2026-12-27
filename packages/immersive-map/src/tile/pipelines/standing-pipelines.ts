// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The pipelines of what stands on the flat map: the Swift
 * `ExtrudedTilePipeline` (the buildings into the world pass and depth-only
 * into the shadow map) and `TreePipeline` (the trees and their shadows),
 * with the depth-stencil states of `SharedRenderResources` they draw under:
 *
 * - the buildings and the trees: the scene depth (less-equal, written), and
 *   the surface mask bit raised where they land (`extrudedStencilTestState`),
 *   so nothing lying on the ground paints over them. The buildings lying
 *   flat raise the flat surface bit instead, which the app's layers draw over;
 * - the casters: the scene depth into the shadow map's depth16unorm slice;
 * - the trees' shadows: none. Each is a quad with its kind's silhouette on the
 *   ground along the sun's rays, written into the ground shadow mask's pass,
 *   the darker of it and what the mask has (a minimum blend).
 *
 * Their frame group (`standingFrameLayout`, tile/shaders/standing-frame.wgsl)
 * holds the camera, the fog, the shadows and the trees' frame. The draws
 * read the shared per-draw records (`drawLayout`), the trees'
 * tile a dynamic uniform offset each (their instance index is the tree's).
 */

import { EXTRUDED_VERTEX_STRIDE } from "../../buildings/building-tile-format.ts";
import groundFog from "../../ground-fog/shaders/ground-fog.wgsl?raw";
import shadowLibrary from "../../shadows/shaders/shadow.wgsl?raw";
import { colorCurveValue } from "../../configuration/zoom-curve.ts";
import type { ImmersiveMapTreePalette, TreeKind } from "../../style/theme.ts";
import { GroundShadowMask } from "../../shadows/ground-shadow-mask.ts";
import { ShadowCascadeAtlas } from "../../shadows/shadow-cascade-atlas.ts";
import standingFrame from "../shaders/standing-frame.wgsl?raw";
import extruded from "../shaders/tile-extruded.wgsl?raw";
import extrudedLook from "../shaders/tile-extruded-look.wgsl?raw";
import trees from "../shaders/trees.wgsl?raw";
import { TileSourceStencilPriority } from "../drawers/depth-rank.ts";
import { TreeModelContents } from "../trees/tree-model.ts";
import { TREE_KIND_UNIFORM_BYTES } from "../trees/tree-pictures.ts";
import type { TilePipelineContext } from "./tile-pipeline.ts";
import { stageEntry } from "../../render/core/stage-constants.ts";
import { TILE_PALETTE_COLOR_BYTES } from "../palette/tile-palette-layout.ts";
import { ArenaStride } from "../store/tile-gpu.ts";

/** The 16-byte tree instance of the arena (the Swift `TreeInstance`). */
export const TREE_INSTANCE_STRIDE = 16;
/** One tree tile's uniform slot: the dynamic offsets' alignment. */
export const TREE_TILE_SLOT_BYTES = 256;
/**
 * One draw of a tile's trees (trees.wgsl `TreeTile`), of one kind: the
 * tile's matrix, the height scale, which of the tile's trees are the kind's,
 * how far the camera looks straight down, and the kind's colours.
 */
export const TreeTileUniformLayout = {
  byteLength: 128,
  matrix: 0,
  heightScale: 64,
  share: 68,
  overhead: 72,
  infillReduction: 76,
  crownColor: 80,
  crownShadeColor: 96,
  trunkColor: 112,
} as const;

/** The trees' frame uniform (standing-frame.wgsl `TreeFrame`): the direction towards the light. */
export const TreeFrameUniformLayout = {
  byteLength: 16,
  lightDirection: 0,
} as const;

/**
 * The extruded vertex: the position fetched as four sint16 (the fourth
 * unused), the normal as snorm8, the style index and the building's ordinal
 * in its tile, which the relief lifts the building by.
 */
const extrudedVertexLayout: GPUVertexBufferLayout = {
  arrayStride: EXTRUDED_VERTEX_STRIDE,
  attributes: [
    { shaderLocation: 0, offset: 0, format: "sint16x4" },
    { shaderLocation: 1, offset: 6, format: "snorm8x2" },
    { shaderLocation: 2, offset: 8, format: "snorm8" },
    { shaderLocation: 3, offset: 9, format: "uint8" },
    { shaderLocation: 4, offset: 10, format: "uint16" },
  ],
};

const extrudedCasterVertexLayout: GPUVertexBufferLayout = {
  arrayStride: EXTRUDED_VERTEX_STRIDE,
  attributes: [
    { shaderLocation: 0, offset: 0, format: "sint16x4" },
    { shaderLocation: 4, offset: 10, format: "uint16" },
  ],
};

/** The buildings' lift uniform (tile-extruded.wgsl `BuildingLift`): the world units a metre rises by, the datum, the strength. */
export const BUILDING_LIFT_UNIFORM_BYTES = 16;
/** The height colours of the buildings' look (tile-extruded-look.wgsl `kHeightColorCount`), one vec4f a place. */
export const BUILDING_HEIGHT_COLOR_COUNT = 256;
/** The buildings' look (tile-extruded-look.wgsl `BuildingLook`): the strengths and the two tints, then the height colours. */
export const BUILDING_LOOK_UNIFORM_BYTES = 48 + BUILDING_HEIGHT_COLOR_COUNT * 16;

/** The model file's 20-byte vertex (`TreeModelContents`): the position, the normal and the shading. */
const treeModelVertexLayout: GPUVertexBufferLayout = {
  arrayStride: TreeModelContents.vertexStride,
  attributes: [
    { shaderLocation: 0, offset: 0, format: "float32x3" },
    { shaderLocation: 1, offset: 12, format: "snorm8x4" },
    { shaderLocation: 2, offset: 16, format: "unorm8x4" },
  ],
};

const treeInstanceLayout: GPUVertexBufferLayout = {
  arrayStride: TREE_INSTANCE_STRIDE,
  stepMode: "instance",
  attributes: [
    { shaderLocation: 3, offset: 0, format: "float32x2" },
    { shaderLocation: 4, offset: 8, format: "float32" },
    { shaderLocation: 5, offset: 12, format: "uint32" },
  ],
};

/**
 * The scene depth with the surface mask bit raised where the surface lands,
 * or the flat surface bit, as the draw's reference says. Both are written,
 * so the nearest surface of a pixel is the one that marks it.
 */
function surfaceMaskDepthStencil(format: GPUTextureFormat): GPUDepthStencilState {
  const face: GPUStencilFaceState = { compare: "always", failOp: "keep", depthFailOp: "keep", passOp: "replace" };
  return {
    format,
    depthWriteEnabled: true,
    depthCompare: "less-equal",
    stencilFront: face,
    stencilBack: face,
    stencilReadMask: TileSourceStencilPriority.priorityMask,
    stencilWriteMask: TileSourceStencilPriority.coveredMask,
  };
}

/** The darker of two shadows: nothing on the ground darkens twice. */
const darkerBlend: GPUBlendState = {
  color: { operation: "min", srcFactor: "one", dstFactor: "one" },
  alpha: { operation: "min", srcFactor: "one", dstFactor: "one" },
};

export class StandingPipelines {
  readonly standingFrameLayout: GPUBindGroupLayout;
  readonly extrudedStylesLayout: GPUBindGroupLayout;
  readonly treeTileLayout: GPUBindGroupLayout;
  /** A kind's pictures (trees.wgsl group 2, `TreeKindPictures`): its uniform, the sprite's normals and shading, the shadow's silhouette and their sampler. */
  readonly treeKindLayout: GPUBindGroupLayout;
  /** What the pictures are read with: between their texels and their levels, held at the edges. */
  readonly treePictureSampler: GPUSampler;
  /** A kind's brush (trees.wgsl group 2 of the models' pipelines, which read none of the pictures): the brush and its sampler. */
  readonly treeBrushLayout: GPUBindGroupLayout;
  /** What a brush is read with: between its texels and its levels, repeated. */
  readonly treeBrushSampler: GPUSampler;
  /** The casters' group 0: they read nothing of the frame. */
  readonly emptyLayout: GPUBindGroupLayout;
  readonly emptyGroup: GPUBindGroup;
  /** A tile's lifts over the relief and the frame's lift uniform (the extruded pipelines' group 3, `kExtrudedRelief`). */
  readonly liftsLayout: GPUBindGroupLayout;
  private lookModule: GPUShaderModule | undefined;
  private readonly lookPipelines: [GPURenderPipeline | undefined, GPURenderPipeline | undefined] = [undefined, undefined];
  private built:
    | { building: GPURenderPipeline; buildingRelief: GPURenderPipeline; caster: GPURenderPipeline; casterRelief: GPURenderPipeline; casterBack: GPURenderPipeline; casterBackRelief: GPURenderPipeline; tree: GPURenderPipeline; treeTwoSided: GPURenderPipeline; treeShadow: GPURenderPipeline; treeSprite: GPURenderPipeline }
    | undefined;

  constructor(
    private readonly context: TilePipelineContext,
    /** The per-draw records' layout (`FlatTilePipelines.drawLayout`). */
    readonly drawLayout: GPUBindGroupLayout,
  ) {
    const { device } = context;
    const both = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    const fragment = GPUShaderStage.FRAGMENT;
    this.standingFrameLayout = device.createBindGroupLayout({
      label: "standing frame",
      entries: [
        { binding: 0, visibility: both, buffer: {} },
        { binding: 1, visibility: fragment, buffer: {} },
        { binding: 2, visibility: fragment, buffer: {} },
        { binding: 3, visibility: fragment, texture: { sampleType: "depth", viewDimension: "2d-array" } },
        { binding: 4, visibility: fragment, sampler: { type: "comparison" } },
        { binding: 5, visibility: both, buffer: {} },
        // The buildings' look, read by its own entries alone (tile-extruded-look.wgsl).
        { binding: 6, visibility: fragment, buffer: { minBindingSize: BUILDING_LOOK_UNIFORM_BYTES } },
        // The frame's palette (tile/palette/tile-palette.ts): the buildings' colours among it.
        { binding: 7, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage", minBindingSize: TILE_PALETTE_COLOR_BYTES } },
      ],
    });
    this.extrudedStylesLayout = device.createBindGroupLayout({
      label: "extruded styles",
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage", minBindingSize: ArenaStride.polygonStyle } }],
    });
    this.treeTileLayout = device.createBindGroupLayout({
      label: "tree tile",
      // The models colour their vertices, the sprites their fragments.
      entries: [{ binding: 0, visibility: both, buffer: { hasDynamicOffset: true, minBindingSize: TreeTileUniformLayout.byteLength } }],
    });
    this.treeKindLayout = device.createBindGroupLayout({
      label: "tree kind",
      entries: [
        { binding: 0, visibility: both, buffer: { minBindingSize: TREE_KIND_UNIFORM_BYTES } },
        { binding: 1, visibility: fragment, texture: { viewDimension: "2d-array" } },
        { binding: 2, visibility: fragment, texture: { viewDimension: "2d-array" } },
        { binding: 3, visibility: fragment, texture: {} },
        { binding: 4, visibility: fragment, sampler: {} },
      ],
    });
    this.treePictureSampler = device.createSampler({ label: "tree pictures", magFilter: "linear", minFilter: "linear", mipmapFilter: "linear" });
    this.treeBrushLayout = device.createBindGroupLayout({
      label: "tree brush",
      entries: [
        { binding: 0, visibility: fragment, texture: {} },
        { binding: 1, visibility: fragment, sampler: {} },
      ],
    });
    this.treeBrushSampler = device.createSampler({ label: "tree brush", addressModeU: "repeat", addressModeV: "repeat", magFilter: "linear", minFilter: "linear", mipmapFilter: "linear" });
    this.liftsLayout = device.createBindGroupLayout({
      label: "building lifts",
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage", minBindingSize: 4 } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { minBindingSize: BUILDING_LIFT_UNIFORM_BYTES } },
      ],
    });
    this.emptyLayout = device.createBindGroupLayout({ label: "empty", entries: [] });
    this.emptyGroup = device.createBindGroup({ label: "empty", layout: this.emptyLayout, entries: [] });
  }

  get building(): GPURenderPipeline {
    return this.pipelines().building;
  }

  get caster(): GPURenderPipeline {
    return this.pipelines().caster;
  }

  /** The buildings on the relief, each lifted by its tile's lifts. */
  get buildingRelief(): GPURenderPipeline {
    return this.pipelines().buildingRelief;
  }

  get casterRelief(): GPURenderPipeline {
    return this.pipelines().casterRelief;
  }

  /** The casters' faces turned away from the light alone: what a building casts while a model stands in for it. */
  get casterBack(): GPURenderPipeline {
    return this.pipelines().casterBack;
  }

  get casterBackRelief(): GPURenderPipeline {
    return this.pipelines().casterBackRelief;
  }

  get tree(): GPURenderPipeline {
    return this.pipelines().tree;
  }

  /** The models of a kind seen from both sides (`isTwoSidedTreeKind`). */
  get treeTwoSided(): GPURenderPipeline {
    return this.pipelines().treeTwoSided;
  }

  get treeShadow(): GPURenderPipeline {
    return this.pipelines().treeShadow;
  }

  /** The far trees: a quad a tree with the picture of its kind. */
  get treeSprite(): GPURenderPipeline {
    return this.pipelines().treeSprite;
  }

  /** Builds every pipeline up front, so no frame stalls on a compile. */
  async prewarm(): Promise<void> {
    if (this.built) return;
    const d = this.descriptors();
    const { device } = this.context;
    const [building, buildingRelief, caster, casterRelief, casterBack, casterBackRelief, tree, treeTwoSided, treeShadow, treeSprite] = await Promise.all(
      [d.building, d.buildingRelief, d.caster, d.casterRelief, d.casterBack, d.casterBackRelief, d.tree, d.treeTwoSided, d.treeShadow, d.treeSprite].map((x) => device.createRenderPipelineAsync(x)),
    );
    this.built ??= { building: building!, buildingRelief: buildingRelief!, caster: caster!, casterRelief: casterRelief!, casterBack: casterBack!, casterBackRelief: casterBackRelief!, tree: tree!, treeTwoSided: treeTwoSided!, treeShadow: treeShadow!, treeSprite: treeSprite! };
  }

  private pipelines(): NonNullable<StandingPipelines["built"]> {
    if (!this.built) {
      const d = this.descriptors();
      const { device } = this.context;
      this.built = {
        building: device.createRenderPipeline(d.building),
        buildingRelief: device.createRenderPipeline(d.buildingRelief),
        caster: device.createRenderPipeline(d.caster),
        casterRelief: device.createRenderPipeline(d.casterRelief),
        casterBack: device.createRenderPipeline(d.casterBack),
        casterBackRelief: device.createRenderPipeline(d.casterBackRelief),
        tree: device.createRenderPipeline(d.tree),
        treeTwoSided: device.createRenderPipeline(d.treeTwoSided),
        treeShadow: device.createRenderPipeline(d.treeShadow),
        treeSprite: device.createRenderPipeline(d.treeSprite),
      };
    }
    return this.built;
  }

  /** The buildings' pipeline: the plain entries, or the look's (tile-extruded-look.wgsl). */
  private buildingDescriptor(module: GPUShaderModule, code: string, layout: GPUPipelineLayout, relief: boolean, look: boolean): GPURenderPipelineDescriptor {
    const { colorFormat, depthStencilFormat, sampleCount } = this.context;
    // The walls and the lids are wound clockwise (the exterior ring is
    // forced clockwise by the parser), so their front face is clockwise.
    return {
      label: `tile extruded${look ? " look" : ""}${relief ? " relief" : ""}`,
      layout,
      vertex: { module, ...stageEntry(code, look ? "tileExtrudedLookVertex" : "tileExtrudedVertex", { kExtrudedRelief: relief ? 1 : 0 }), buffers: [extrudedVertexLayout] },
      fragment: { module, entryPoint: look ? "tileExtrudedLookFragment" : "tileExtrudedFragment", targets: [{ format: colorFormat }] },
      primitive: { topology: "triangle-list", frontFace: "cw", cullMode: "back" },
      depthStencil: surfaceMaskDepthStencil(depthStencilFormat),
      multisample: { count: sampleCount },
    };
  }

  /**
   * The buildings' pipeline for a tile: on the relief or the plane, plain or
   * with the frame's look (the colours by height, the city's daylight). The
   * look's two are built when a frame first asks for one, as a map without a
   * look never does.
   */
  buildingPipeline(relief: boolean, look: boolean): GPURenderPipeline {
    if (!look) return relief ? this.pipelines().buildingRelief : this.pipelines().building;
    const index = relief ? 1 : 0;
    let pipeline = this.lookPipelines[index];
    if (!pipeline) {
      const { device } = this.context;
      const code = [shadowLibrary, groundFog, standingFrame, extruded, extrudedLook].join("\n");
      this.lookModule ??= device.createShaderModule({ label: "tile extruded look", code });
      const layout = device.createPipelineLayout({ bindGroupLayouts: [this.standingFrameLayout, this.drawLayout, this.extrudedStylesLayout, this.liftsLayout] });
      pipeline = device.createRenderPipeline(this.buildingDescriptor(this.lookModule, code, layout, relief, true));
      this.lookPipelines[index] = pipeline;
    }
    return pipeline;
  }

  private descriptors(): Record<"building" | "buildingRelief" | "caster" | "casterRelief" | "casterBack" | "casterBackRelief" | "tree" | "treeTwoSided" | "treeShadow" | "treeSprite", GPURenderPipelineDescriptor> {
    const { device, colorFormat, depthStencilFormat, sampleCount } = this.context;
    const prefix = [shadowLibrary, groundFog, standingFrame].join("\n");
    const extrudedCode = prefix + "\n" + extruded;
    const extrudedModule = device.createShaderModule({ label: "tile extruded", code: extrudedCode });
    const treeModule = device.createShaderModule({ label: "trees", code: prefix + "\n" + trees });
    const worldLayout = device.createPipelineLayout({ bindGroupLayouts: [this.standingFrameLayout, this.drawLayout, this.extrudedStylesLayout, this.liftsLayout] });
    const casterLayout = device.createPipelineLayout({ bindGroupLayouts: [this.emptyLayout, this.drawLayout, this.emptyLayout, this.liftsLayout] });
    const treeLayout = device.createPipelineLayout({ bindGroupLayouts: [this.standingFrameLayout, this.treeTileLayout, this.treeBrushLayout] });
    const treeQuadLayout = device.createPipelineLayout({ bindGroupLayouts: [this.standingFrameLayout, this.treeTileLayout, this.treeKindLayout] });
    const multisample = { count: sampleCount };
    const building = (relief: boolean): GPURenderPipelineDescriptor => this.buildingDescriptor(extrudedModule, extrudedCode, worldLayout, relief, false);
    // Both faces, depth only: drawing both partly covers the wall quads
    // missing on tile boundaries. No depth bias: the receivers carry it.
    // A building a model stands in for casts by the faces turned away from
    // the light alone (`back`): the map then holds the far side of its box,
    // the model inside the box stands before it and is not in its own
    // building's shadow, and the ground and the neighbours behind are. The
    // light's camera keeps the handedness of the eye's, so the front face is
    // the world pass's.
    const caster = (relief: boolean, back = false): GPURenderPipelineDescriptor => ({
      label: `tile extruded caster${back ? " back" : ""}${relief ? " relief" : ""}`,
      layout: casterLayout,
      vertex: { module: extrudedModule, ...stageEntry(extrudedCode, "tileExtrudedShadowVertex", { kExtrudedRelief: relief ? 1 : 0 }), buffers: [extrudedCasterVertexLayout] },
      primitive: back ? { topology: "triangle-list", frontFace: "cw", cullMode: "front" } : { topology: "triangle-list", cullMode: "none" },
      depthStencil: { format: ShadowCascadeAtlas.depthFormat, depthWriteEnabled: true, depthCompare: "less-equal" },
    });
    // The model's triangles are wound counter-clockwise seen from outside.
    // A flat model (a palm's fronds) is seen from both sides.
    const tree = (twoSided: boolean): GPURenderPipelineDescriptor => ({
      label: twoSided ? "trees two-sided" : "trees",
      layout: treeLayout,
      vertex: { module: treeModule, entryPoint: "treeVertex", buffers: [treeModelVertexLayout, treeInstanceLayout] },
      fragment: { module: treeModule, entryPoint: "treeFragment", targets: [{ format: colorFormat }] },
      primitive: { topology: "triangle-list", frontFace: "ccw", cullMode: twoSided ? "none" : "back" },
      depthStencil: surfaceMaskDepthStencil(depthStencilFormat),
      multisample,
    });
    return {
      building: building(false),
      buildingRelief: building(true),
      caster: caster(false),
      casterRelief: caster(true),
      casterBack: caster(false, true),
      casterBackRelief: caster(true, true),
      tree: tree(false),
      treeTwoSided: tree(true),
      // A quad a tree, four vertices from the tile's instances alone.
      treeShadow: {
        label: "tree shadows",
        layout: treeQuadLayout,
        vertex: { module: treeModule, entryPoint: "treeShadowVertex", buffers: [treeInstanceLayout] },
        fragment: { module: treeModule, entryPoint: "treeShadowFragment", // The mask's red alone: its green is the ground shade's (`GroundShade`).
        targets: [{ format: GroundShadowMask.format, blend: darkerBlend, writeMask: GPUColorWrite.RED }] },
        primitive: { topology: "triangle-strip", cullMode: "none" },
      },
      treeSprite: {
        label: "tree sprites",
        layout: treeQuadLayout,
        vertex: { module: treeModule, entryPoint: "treeSpriteVertex", buffers: [treeInstanceLayout] },
        fragment: { module: treeModule, entryPoint: "treeSpriteFragment", targets: [{ format: colorFormat }] },
        primitive: { topology: "triangle-strip", cullMode: "none" },
        depthStencil: surfaceMaskDepthStencil(depthStencilFormat),
        multisample,
      },
    };
  }
}

/** Whether a kind's model is seen from both sides: a palm's frond changes winding between its outline from the side and the one from above. */
export function isTwoSidedTreeKind(kind: TreeKind): boolean {
  return kind === "palm";
}

/**
 * How far the camera looks straight down, 0 to 1, by the view's matrix
 * (column-major): the clip's w falls by the cosine of the pitch a unit of
 * height, and the correction has faded out by the time the vertical through
 * the camera reaches the view's edge (the Swift `TreeDrawer`).
 */
export function treeOverhead(projectionView: ArrayLike<number>, verticalFovRadians: number): number {
  const edge = Math.cos(verticalFovRadians / 2);
  const share = Math.min(1, Math.max(0, (-projectionView[11]! - edge) / (1 - edge)));
  return share * share * (3 - 2 * share);
}

/** Writes the trees' frame uniform: the light normalized. */
export function writeTreeFrameUniform(target: Float32Array, light: readonly [number, number, number]): void {
  const length = Math.hypot(light[0], light[1], light[2]) || 1;
  target.set([light[0] / length, light[1] / length, light[2] / length, 0], TreeFrameUniformLayout.lightDirection / 4);
}

/** One draw of a tile's trees, as `writeTreeTileUniform` takes it. */
export interface TreeTileDraw {
  /** The tile's corner and its side in the flat world. */
  readonly origin: readonly [number, number];
  readonly size: number;
  /** How far the tile has risen, 0 to 1. */
  readonly riseScale: number;
  /** Reduction in the size of new crowns when the source zoom increases. */
  readonly infillReduction: number;
  /** Which of the tile's trees the draw takes (`TreeStand.share`). */
  readonly share: number;
  /** The height of the kind's model. */
  readonly heightMetres: number;
  /** The kind's colours, read at `zoom`. */
  readonly palette: ImmersiveMapTreePalette;
  readonly zoom: number;
  /** How far the camera looks straight down (`treeOverhead`). */
  readonly overhead: number;
}

/** Writes one draw's uniform at `byteOffset` of a buffer seen as floats and as integers. */
export function writeTreeTileUniform(floats: Float32Array, integers: Uint32Array, byteOffset: number, draw: TreeTileDraw): void {
  const L = TreeTileUniformLayout;
  const at = (offset: number): number => (byteOffset + offset) / 4;
  const scale = draw.size / 4096;
  floats.fill(0, at(0), at(L.byteLength));
  const matrix = at(L.matrix);
  floats[matrix] = scale;
  floats[matrix + 5] = scale;
  floats[matrix + 10] = scale;
  floats[matrix + 12] = draw.origin[0];
  floats[matrix + 13] = draw.origin[1];
  floats[matrix + 15] = 1;
  floats[at(L.heightScale)] = draw.riseScale / draw.heightMetres;
  integers[at(L.share)] = draw.share;
  floats[at(L.overhead)] = draw.overhead;
  floats[at(L.infillReduction)] = draw.infillReduction;
  floats.set([...colorCurveValue(draw.palette.crownColor, draw.zoom), 1], at(L.crownColor));
  floats.set([...colorCurveValue(draw.palette.crownShadeColor, draw.zoom), 1], at(L.crownShadeColor));
  floats.set([...colorCurveValue(draw.palette.trunkColor, draw.zoom), 1], at(L.trunkColor));
}
