// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The flat pictures of one tree model on the GPU, a port of the Swift
 * `TreeImpostor`: what a tree far from the camera draws as, a quad for the
 * model's hundreds of triangles, and the shadow every tree of the kind lays
 * on the ground (trees.wgsl group 2). The pictures are the core's
 * (`map_frame::tree_pictures`, drawn in the frame's Wasm): the sprite's
 * views once, painted with the kind's brush, the shadow's silhouette again
 * when the sun moves.
 */

import { type TreeBrush, TreeModelPictures, treePictureSizes } from "../../wasm/frame_wasm/frame_wasm.js";
import type { TreeModelContents } from "./tree-model.ts";

/** The kind's uniform (trees.wgsl `TreeKind`): the pictures' shape, their views, and the shadow's axis and extent. */
export const TREE_KIND_UNIFORM_BYTES = 64;

/** The bytes of a texture's mip levels, the widest first, each `layers` layers of `channels` bytes a texel. */
function levelSpans(width: number, height: number, layers: number, channels: number): { level: number; width: number; height: number; offset: number; byteLength: number }[] {
  const spans = [];
  let offset = 0;
  for (let level = 0; ; level++) {
    const w = Math.max(1, width >> level);
    const h = Math.max(1, height >> level);
    const byteLength = w * h * channels * layers;
    spans.push({ level, width: w, height: h, offset, byteLength });
    offset += byteLength;
    if (w === 1 && h === 1) break;
  }
  return spans;
}

export class TreeKindPictures {
  readonly bindGroup: GPUBindGroup;
  private readonly uniform: GPUBuffer;
  private readonly textures: GPUTexture[];
  private readonly shadow: GPUTexture;
  private light: readonly [number, number, number] | undefined;

  private constructor(
    private readonly device: GPUDevice,
    private readonly model: TreeModelPictures,
    brush: TreeBrush,
    layout: GPUBindGroupLayout,
    sampler: GPUSampler,
  ) {
    const [side, layers, shadowWidth, shadowHeight] = treePictureSizes() as unknown as [number, number, number, number];
    const sprites = model.sprites(brush);
    const array = (label: string, format: GPUTextureFormat, channels: number, start: number): [GPUTexture, number] => {
      const spans = levelSpans(side, side, layers, channels);
      const texture = device.createTexture({ label, size: [side, side, layers], mipLevelCount: spans.length, format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      for (const span of spans) {
        device.queue.writeTexture(
          { texture, mipLevel: span.level },
          sprites,
          { offset: start + span.offset, bytesPerRow: span.width * channels, rowsPerImage: span.height },
          [span.width, span.height, layers],
        );
      }
      const last = spans[spans.length - 1]!;
      return [texture, start + last.offset + last.byteLength];
    };
    const [normals, shadingStart] = array("tree normals", "rgba8unorm", 4, 0);
    const [shading] = array("tree shading", "rg8unorm", 2, shadingStart);
    this.shadow = device.createTexture({
      label: "tree shadow",
      size: [shadowWidth, shadowHeight],
      mipLevelCount: levelSpans(shadowWidth, shadowHeight, 1, 1).length,
      format: "r8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.textures = [normals, shading, this.shadow];
    this.uniform = device.createBuffer({ label: "tree kind", size: TREE_KIND_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.bindGroup = device.createBindGroup({
      label: "tree kind",
      layout,
      entries: [
        { binding: 0, resource: { buffer: this.uniform } },
        { binding: 1, resource: normals.createView({ dimension: "2d-array" }) },
        { binding: 2, resource: shading.createView({ dimension: "2d-array" }) },
        { binding: 3, resource: this.shadow.createView() },
        { binding: 4, resource: sampler },
      ],
    });
  }

  /** The pictures of a model file painted with `brush`, `undefined` when its near level does not read. */
  static make(device: GPUDevice, layout: GPUBindGroupLayout, sampler: GPUSampler, contents: TreeModelContents, bytes: Uint8Array, brush: TreeBrush): TreeKindPictures | undefined {
    const near = contents.levels[0]!;
    const model = TreeModelPictures.read(bytes, near.vertexOffset, near.vertexCount, near.indexOffset, near.indexCount, contents.radiusMetres, contents.heightMetres);
    return model === undefined ? undefined : new TreeKindPictures(device, model, brush, layout, sampler);
  }

  /** The shadow and the kind's uniform under `light`, written again only when it has changed. */
  prepare(light: readonly [number, number, number]): void {
    if (this.light !== undefined && this.light[0] === light[0] && this.light[1] === light[1] && this.light[2] === light[2]) return;
    this.light = [light[0], light[1], light[2]];
    const picture = this.model.shadow(light[0], light[1], light[2]);
    for (const span of levelSpans(this.shadow.width, this.shadow.height, 1, 1)) {
      this.device.queue.writeTexture({ texture: this.shadow, mipLevel: span.level }, picture, { offset: span.offset, bytesPerRow: span.width, rowsPerImage: span.height }, [span.width, span.height]);
    }
    this.device.queue.writeBuffer(this.uniform, 0, this.model.uniform(light[0], light[1], light[2]));
  }

  destroy(): void {
    for (const texture of this.textures) texture.destroy();
    this.uniform.destroy();
    this.model.free();
  }
}
