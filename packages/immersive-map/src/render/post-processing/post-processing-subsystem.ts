// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * What is done to the finished world pass, a port of the Swift
 * `PostProcessingRenderSubsystem`, `FXAAPipeline` and `BloomPipeline`: the
 * first draws of the overlay pass, from the post-processing input
 * (`FrameEngine.postProcessingInput`, the world pass's colour, resolved
 * when it is multisampled) into the drawable. FXAA carries the world across
 * with the glow added over it, or one draw does both in a frame that has
 * the glow alone (`BloomChain`, whose own passes the engine runs before).
 * The engine encodes the layer only with FXAA or the glow on
 * (`planRenderFrameOutput`), and the overlay's layers draw over its result.
 */

import type { PostProcessingSettings } from "../../configuration/view-settings.ts";
import type { RenderFrameOutputPlan } from "../core/render-frame-output-plan.ts";
import type { RenderLayer } from "../core/render-layer.ts";
import type { BloomPasses, RenderSubsystem } from "../frame-engine.ts";
import { BloomChain } from "./bloom-chain.ts";
import fxaaSource from "./shaders/fxaa.wgsl?raw";

export class PostProcessingSubsystem implements RenderSubsystem {
  readonly name = "PostProcessing";
  readonly layers: readonly RenderLayer[] = ["postProcessing"];
  private readonly pipeline: GPURenderPipeline;
  private readonly sampler: GPUSampler;
  private group: { texture: GPUTexture; group: GPUBindGroup } | undefined;
  private appliesFXAA = false;
  /** Made when a map first turns the glow on, and kept: a map that never does pays nothing for it. */
  private bloomChain: BloomChain | undefined;
  private bloomEnabled = false;

  constructor(
    private readonly device: GPUDevice,
    private readonly colorFormat: GPUTextureFormat,
    /** The depth of the overlay pass, which the layer is drawn in. */
    private readonly overlayDepthFormat: GPUTextureFormat,
    private readonly input: () => GPUTexture | undefined,
  ) {
    const module = device.createShaderModule({ label: "fxaa", code: fxaaSource });
    this.pipeline = device.createRenderPipeline({
      label: "fxaa",
      layout: "auto",
      vertex: { module, entryPoint: "postProcessingVertex" },
      fragment: { module, entryPoint: "fxaaFragment", targets: [{ format: colorFormat }] },
      primitive: { topology: "triangle-list" },
      // The overlay pass has a depth, which this draw neither tests nor writes.
      depthStencil: { format: overlayDepthFormat, depthWriteEnabled: false, depthCompare: "always" },
    });
    this.sampler = device.createSampler({ label: "fxaa", minFilter: "linear", magFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
  }

  /**
   * What the frames to come do with the world, by the frame's plan and the
   * settings it was made of. Returns the glow's passes for the engine to
   * run (`FrameSetup.bloom`), `undefined` without the glow.
   */
  apply(plan: RenderFrameOutputPlan, settings: PostProcessingSettings): BloomPasses | undefined {
    this.appliesFXAA = plan.appliesFXAA;
    this.bloomEnabled = plan.includesBloomPasses;
    if (!this.bloomEnabled) {
      this.bloomChain?.release();
      return undefined;
    }
    this.bloomChain ??= new BloomChain(this.device, this.colorFormat, this.overlayDepthFormat);
    this.bloomChain.apply(settings);
    return this.bloomChain;
  }

  encode(layer: RenderLayer, pass: GPURenderPassEncoder): void {
    const texture = this.input();
    if (layer !== "postProcessing" || !texture) return;
    const bloom = this.bloomEnabled ? this.bloomChain : undefined;
    if (!this.appliesFXAA && bloom) {
      bloom.drawComposite(pass, texture);
      return;
    }
    if (this.group?.texture !== texture) {
      this.group = {
        texture,
        group: this.device.createBindGroup({
          label: "fxaa",
          layout: this.pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: texture.createView() },
            { binding: 1, resource: this.sampler },
          ],
        }),
      };
    }
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.group.group);
    pass.draw(3);
    bloom?.drawAdd(pass, texture);
  }

  destroy(): void {
    this.bloomChain?.destroy();
    this.bloomChain = undefined;
  }
}
