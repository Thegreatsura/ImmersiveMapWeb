// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The engine's tree models on the GPU, a port of the Swift `TreeModelMesh`
 * and `TreeModelStore`: a model a kind (`TreeKind`), each the package's
 * `.immtree`, fetched once, read and checked (`TreeModelContents.read`), and
 * put into one buffer as it is, the levels drawn by their offsets into it.
 * A kind's brush comes with its model (`tree_*_brush.ktx`, the strokes its
 * crown is painted with): a kind whose brush cannot be loaded is drawn
 * unpainted.
 * The table of the zones the kinds stand in comes the same way
 * (`TreeZones`). The trees of a kind draw once its model has landed, and a
 * model that cannot be loaded leaves out its kind alone. Nothing draws
 * before the table has answered, so no tile changes its kind in view.
 */

import { type TreeKind, treeKinds } from "../../style/theme.ts";
import { TreeBrush } from "../../wasm/frame_wasm/frame_wasm.js";
import { TreeModelContents } from "./tree-model.ts";
import { bundledTreeZonesURL, TreeZones } from "./tree-zones.ts";

/** The model files shipped in the package, by the kind each is of. */
export const bundledTreeModelURLs: Readonly<Record<TreeKind, string>> = Object.freeze({
  broadleaf: new URL("../../../assets/tree_broadleaf.immtree", import.meta.url).href,
  palm: new URL("../../../assets/tree_palm.immtree", import.meta.url).href,
  conifer: new URL("../../../assets/tree_conifer.immtree", import.meta.url).href,
  umbrellaPine: new URL("../../../assets/tree_umbrella_pine.immtree", import.meta.url).href,
  acacia: new URL("../../../assets/tree_acacia.immtree", import.meta.url).href,
});

/** The brushes shipped in the package, by the kind each paints. */
export const bundledTreeBrushURLs: Readonly<Record<TreeKind, string>> = Object.freeze({
  broadleaf: new URL("../../../assets/tree_broadleaf_brush.ktx", import.meta.url).href,
  palm: new URL("../../../assets/tree_palm_brush.ktx", import.meta.url).href,
  conifer: new URL("../../../assets/tree_conifer_brush.ktx", import.meta.url).href,
  umbrellaPine: new URL("../../../assets/tree_umbrella_pine_brush.ktx", import.meta.url).href,
  acacia: new URL("../../../assets/tree_acacia_brush.ktx", import.meta.url).href,
});

export interface TreeModelMesh {
  readonly contents: TreeModelContents;
  /** The whole file: vertices and indices at the levels' offsets. */
  readonly buffer: GPUBuffer;
  /** The file's bytes, which the kind's pictures are drawn from (`TreeKindPictures`). */
  readonly bytes: Uint8Array;
  /** The kind's brush, one that paints nothing for a kind whose own did not load. The pictures are painted with it. */
  readonly brush: TreeBrush;
  /** The brush on the GPU, one channel with its mip levels, which the models sample (trees.wgsl `treeBrush`). */
  readonly brushTexture: GPUTexture;
}

export class TreeModelStore {
  private readonly loaded = new Map<TreeKind, TreeModelMesh>();
  private table: TreeZones | undefined;
  private hasAnswered = false;
  private started = false;
  private loading = 0;
  private destroyed = false;

  /** Loads nothing until `start`. `onLoaded` asks the map for a frame. What cannot be loaded says why. */
  constructor(
    private readonly device: GPUDevice,
    private readonly onLoaded: () => void,
    private readonly urls: Readonly<Record<TreeKind, string>> = bundledTreeModelURLs,
    private readonly zonesURL: string = bundledTreeZonesURL,
    private readonly brushURLs: Readonly<Record<TreeKind, string>> = bundledTreeBrushURLs,
  ) {}

  /** Starts the loads, the first time it is called: a map that never comes near the trees' zoom asks for none of their files. */
  start(): void {
    if (this.started || this.destroyed) return;
    this.started = true;
    for (const kind of treeKinds) {
      // Asked for beside the model, and waited for before the model lands.
      const brush = this.brush(kind, this.brushURLs[kind]);
      void this.load(this.urls[kind], `its model of the ${kind} trees`, async (bytes) => {
        const painted = await brush;
        if (this.destroyed) return;
        this.loaded.set(kind, this.upload(kind, bytes, painted));
      }).then(async () => {
        if (!this.loaded.has(kind)) (await brush).free();
      });
    }
    void this.load(this.zonesURL, "the zones of its trees", (bytes) => {
      this.table = TreeZones.read(new Uint8Array(bytes));
      if (this.table === undefined) throw new Error("the table is not one this engine reads");
    }).then(() => {
      this.hasAnswered = true;
      if (!this.destroyed) this.onLoaded();
    });
  }

  /** The models and the zones still on their way, which an export waits for. */
  get pendingCount(): number {
    return this.loading;
  }

  /** The models that have landed, none until the zones have answered. */
  get meshes(): ReadonlyMap<TreeKind, TreeModelMesh> {
    return this.hasAnswered ? this.loaded : noMeshes;
  }

  /** The zones' table, `undefined` when it could not be read: every tile then stands the broadleaf. */
  get zones(): TreeZones | undefined {
    return this.table;
  }

  destroy(): void {
    this.destroyed = true;
    for (const mesh of this.loaded.values()) {
      mesh.buffer.destroy();
      mesh.brushTexture.destroy();
      mesh.brush.free();
    }
    this.loaded.clear();
    this.table?.destroy();
    this.table = undefined;
  }

  /** A kind's brush, one that paints nothing when the file cannot be loaded or read, which is said. */
  private async brush(kind: TreeKind, url: string): Promise<TreeBrush> {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const brush = TreeBrush.read(new Uint8Array(await response.arrayBuffer()));
      if (brush === undefined) throw new Error("the file is not a brush this engine reads");
      return brush;
    } catch (error) {
      if (!this.destroyed) console.error(`ImmersiveMap could not load the brush of its ${kind} trees ${url}: ${String(error)}`);
      return TreeBrush.plain();
    }
  }

  private async load(url: string, what: string, take: (bytes: ArrayBuffer) => void | Promise<void>): Promise<void> {
    this.loading++;
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = await response.arrayBuffer();
      if (this.destroyed) return;
      await take(bytes);
      if (this.destroyed) return;
      this.onLoaded();
    } catch (error) {
      if (!this.destroyed) console.error(`ImmersiveMap could not load ${what} ${url}: ${String(error)}`);
    } finally {
      this.loading--;
    }
  }

  private upload(kind: TreeKind, bytes: ArrayBuffer, brush: TreeBrush): TreeModelMesh {
    const contents = TreeModelContents.read(bytes);
    const buffer = this.device.createBuffer({
      label: `tree model ${kind}`,
      size: Math.ceil(contents.byteCount / 4) * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX,
      mappedAtCreation: true,
    });
    new Uint8Array(buffer.getMappedRange(), 0, contents.byteCount).set(new Uint8Array(bytes, 0, contents.byteCount));
    buffer.unmap();
    return { contents, buffer, bytes: new Uint8Array(bytes.slice(0, contents.byteCount)), brush, brushTexture: this.uploadBrush(kind, brush) };
  }

  /** The brush's levels into one texture, the widest first, as its texels lie. */
  private uploadBrush(kind: TreeKind, brush: TreeBrush): GPUTexture {
    const { width, height } = brush;
    const texels = brush.texels();
    const levelCount = Math.floor(Math.log2(Math.max(width, height))) + 1;
    const texture = this.device.createTexture({
      label: `tree brush ${kind}`,
      size: [width, height],
      mipLevelCount: levelCount,
      format: "r8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    let offset = 0;
    for (let level = 0; level < levelCount; level++) {
      const w = Math.max(1, width >> level);
      const h = Math.max(1, height >> level);
      this.device.queue.writeTexture({ texture, mipLevel: level }, texels, { offset, bytesPerRow: w, rowsPerImage: h }, [w, h]);
      offset += w * h;
    }
    return texture;
  }
}

const noMeshes: ReadonlyMap<TreeKind, TreeModelMesh> = new Map();
