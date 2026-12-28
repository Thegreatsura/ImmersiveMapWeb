// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The frame's shadows, the shadow half of the Swift `RenderFrameEngine`
 * and `RenderPassGraph`: the light's windows are resolved before the
 * subsystems update (`resolveFrame`, `ShadowMapReuseController`), and once
 * the buildings have said what they draw the gate decides whether the frame
 * has shadows at all (`plan`, `ShadowPassGateResolver`). The plan writes the
 * uniform every receiver reads (the disabled one without shadows, whose
 * strength guard skips every lookup), makes the textures, and lists the
 * passes: a caster pass a window whose slice went stale, then the ground's
 * mask. The receivers read the gated state (`frameState`), so the passes and
 * the samplers never disagree within a frame. A pass whose casters alone
 * changed keeps its slice: the casters that arrived or rose are drawn over
 * it, and where casters left, the rectangle they covered is cleared and
 * drawn again (`ShadowCasterPassPlan`, `ShadowCasterRegionResolver`).
 */

import type { GroundReliefShadowSignature } from "../tile/relief/frame/ground-relief-frame.ts";
import type { Mat4 } from "../math/matrix.ts";
import type { ShadowPassPlan } from "../render/frame-engine.ts";
import { GroundShade, type GroundShadeWindow } from "./ground-shade.ts";
import { writeGroundShadowMaskUniform, GroundShadowMaskUniformLayout } from "./ground-shadow-mask.ts";
import { ShadowCascadeAtlas, type ShadowCascadeSlot } from "./shadow-cascade-atlas.ts";
import { ShadowFrameState } from "./shadow-frame-state.ts";
import type { ShadowFrameInput } from "./shadow-frame-state-resolver.ts";
import { ShadowCasterRegionResolver } from "./shadow-caster-region.ts";
import { ShadowGpuResources } from "./shadow-gpu-resources.ts";
import { standingCeiling } from "../tile/subsystems/standing-frame.ts";
import { type ShadowCasterKeyPlacement, type ShadowCasterPassPlan, ShadowMapReuseController } from "./shadow-map-reuse-controller.ts";
import { ShadowPassGateResolver } from "./shadow-pass-gate.ts";
import { ShadowUniform, ShadowUniformLayout, writeShadowUniform } from "./shadow-uniform.ts";

/** A placement whose buildings cast this frame: its resident tile, where it draws, its quarters and the step of its rise. */
export type ShadowCasterPlacement = ShadowCasterKeyPlacement;

/** What the gate and the reuse read of the casters a frame draws. */
export interface ShadowCasterFrame {
  /** The building placements standing this frame (`BuildingExtrusionSubsystem.casters`). */
  readonly buildingPlacements: readonly ShadowCasterPlacement[];
  /**
   * What else moves the buildings' shadows (`BuildingExtrusionSubsystem.shadowRiseSignature`,
   * their lifts on the relief): a change redraws the map. Each placement's
   * rise travels in its own `riseStep`.
   */
  readonly buildingRiseSignature: number;
  /**
   * Names the shadows the models of the model tiles cast themselves this
   * frame (`ModelTileRenderSubsystem.shadowCasterSignature`), 0 or missing
   * for none: a change redraws the map.
   */
  readonly modelTileCasterSignature?: number | undefined;
  /** The app's scene models cast this frame: they may move, so the map renders again every frame while one casts. */
  readonly hasMovingModelCasters?: boolean | undefined;
  /** Trees stand this frame (`TreeSubsystem.castsShadows`): their shadows are the ground mask's, so the mask is drawn for them alone too. */
  readonly hasTreeCasters?: boolean | undefined;
  /** An active relief can receive sunlight without casting a terrain shadow. */
  readonly reliefActive?: boolean;
  /** The CPU camera matrix the mask unprojects its pixels by. */
  readonly projectionView: Mat4;
  /** What the mountains cast from this frame (`GroundReliefFrame.shadowSignature`), `undefined` while they cast nothing. */
  readonly terrain?: GroundReliefShadowSignature | undefined;
  readonly drawWidth: number;
  readonly drawHeight: number;
}

const noShadowPasses: ShadowPassPlan = { casterPasses: [], groundShadowMask: undefined };

/**
 * A number of a set of caster keys, the same in whatever order the set
 * holds them: each key's FNV-1a hash, added up. No string is built of them.
 */
function casterSetHash(keys: ReadonlySet<string>): number {
  let sum = 0;
  for (const key of keys) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
    sum = (sum + (hash >>> 0)) % 0x1_0000_0000_0000;
  }
  return sum;
}

export class ShadowFrameRuntime {
  readonly resources: ShadowGpuResources;
  private readonly reuse = new ShadowMapReuseController();
  private resolved: ShadowFrameState | undefined;
  /** What the frame's windows were resolved from: the pan, the map size and the relief's heights the caster regions are measured by. */
  private input: ShadowFrameInput | undefined;
  private gated: ShadowFrameState | undefined;
  private readonly uniformStaging = new Float32Array(ShadowUniformLayout.byteLength / 4);
  private readonly maskStaging = new Float32Array(GroundShadowMaskUniformLayout.byteLength / 4);
  /** Which window may put a caster change off this frame: they alternate. */
  private parity = false;
  /** Whether the last frame put a window's casters off to the next one, which has to come. */
  private deferred = false;
  /** What the ground shade's heights were drawn of: their window and their casters. */
  private shadeDrawn: string | undefined;
  private readonly shadeProjectionView = new Float64Array(16);
  /** Whether the uniform holds the disabled one already. */
  private holdsDisabled = false;

  constructor(private readonly device: GPUDevice) {
    this.resources = new ShadowGpuResources(device);
    this.writeDisabled();
  }

  /** The frame's windows, before the gate: `undefined` off the flat map, with the shadows off or the sun too low. */
  resolveFrame(input: ShadowFrameInput): void {
    this.input = input;
    this.resolved = this.reuse.resolveFrameState(input);
  }

  /**
   * Makes the textures the frame may draw into before any bind group of the
   * frame is built on them: the plan later finds them made.
   */
  prepareTextures(drawWidth: number, drawHeight: number): void {
    if (!this.resolved) return;
    this.resources.ensureShadowMap(this.resolved.mapResolution);
    this.resources.ensureGroundShadowMask(drawWidth, drawHeight);
  }

  /** The frame's windows before the gate: what the models cull their casters by while they update, `undefined` without shadows. */
  get resolvedFrameState(): ShadowFrameState | undefined {
    return this.resolved;
  }

  /** The frame's shadows past the gate: what the casters draw by, `undefined` on a frame without shadows. */
  get frameState(): ShadowFrameState | undefined {
    return this.gated;
  }

  /** Whether the last frame left a window's render to the next one: an idle map has to draw it. */
  get isRenderDeferred(): boolean {
    return this.deferred;
  }

  /** The frame's shadow passes, after the subsystems' update. */
  plan(frame: ShadowCasterFrame): ShadowPassPlan {
    this.deferred = false;
    const modelTileCasters = frame.modelTileCasterSignature ?? 0;
    // The models' own shadows stand as the buildings' do: neither moves.
    const hasBuildingCasters = frame.buildingPlacements.length > 0 || modelTileCasters !== 0;
    const hasMovingModelCasters = frame.hasMovingModelCasters === true;
    this.gated = ShadowPassGateResolver.resolve(this.resolved, { hasBuildingCasters, hasModelCasters: hasMovingModelCasters, hasTerrainCasters: frame.terrain !== undefined, hasTreeCasters: frame.hasTreeCasters === true });
    const state = this.gated;
    if (!state) {
      this.writeDisabled();
      return noShadowPasses;
    }
    const { queue } = this.device;
    writeShadowUniform(this.uniformStaging, 0, state.shadowUniform);
    queue.writeBuffer(this.resources.shadowUniformBuffer, 0, this.uniformStaging);
    this.holdsDisabled = false;

    const textureIdentity = this.resources.ensureShadowMap(state.mapResolution);
    const casterKeys = ShadowMapReuseController.casterKeys(frame.buildingPlacements);
    const casterPasses: { layer: ShadowPassPlan["casterPasses"][number]["layer"]; view: GPUTextureView; keepsDepth: boolean }[] = [];
    const passPlans = new Map<ShadowCascadeSlot, ShadowCasterPassPlan>();
    // A window whose casters alone changed (a tile landing, the rise) may
    // render a frame late, the windows taking turns frame by frame: while
    // the buildings rise, a frame pays for one caster pass, not two.
    this.parity = !this.parity;
    const mayDefer = state.farLightProjectionView === undefined ? undefined : this.parity ? "near" : "far";
    for (const slot of ShadowFrameState.slots(state)) {
      const renders = this.reuse.planShadowRender({
        casterKeys,
        hasModelCasters: hasMovingModelCasters,
        heightScales: [frame.buildingRiseSignature, modelTileCasters],
        textureIdentity,
        slot,
        terrain: frame.terrain,
        mayDeferCasterChange: slot === mayDefer,
      });
      this.deferred ||= this.reuse.isRenderDeferred(slot);
      if (!renders) continue;
      const passPlan = this.withRegion(slot, state, this.reuse.passPlan(slot));
      if (passPlan !== undefined) passPlans.set(slot, passPlan);
      // A pass changing some casters keeps the depth its slice holds, and
      // with removals clears the rectangle they covered first.
      const region = passPlan?.region;
      casterPasses.push({
        layer: ShadowCascadeAtlas.casterLayer(slot),
        view: this.resources.sliceView(slot),
        keepsDepth: passPlan?.added !== undefined,
        ...(region === undefined ? {} : { encodeFirst: (pass: GPURenderPassEncoder) => this.resources.encodeRegionClear(pass, region.scissor) }),
      });
    }
    // The ground shade's heights, drawn again when their window or a caster
    // changed. A frame with the shadow pass has the shade, whatever casts in it.
    const shade = this.shadeWindow(state, frame);
    let groundShadeProjectionView: Mat4 | undefined;
    let groundShadeFilter: ShadowPassPlan["groundShadeFilter"];
    if (shade !== undefined) {
      const drawn = `${shade.key}|${frame.buildingRiseSignature}|${modelTileCasters}|${casterKeys.size}|${casterSetHash(casterKeys)}`;
      const filter = this.resources.ensureGroundShade(state.mapResolution);
      const redraw = drawn !== this.shadeDrawn;
      filter.plan(redraw, shade.levels[2]);
      if (filter.passCount > 0) groundShadeFilter = filter;
      if (redraw) {
        this.shadeDrawn = drawn;
        groundShadeProjectionView = GroundShade.projectionView(this.shadeProjectionView, shade);
        casterPasses.push({ layer: "groundShadeCasters", view: filter.heightsView, keepsDepth: false });
      }
    }
    // The casters read how their passes run from the gated state.
    if (passPlans.size > 0 || groundShadeProjectionView !== undefined) this.gated = { ...state, casterPasses: passPlans, groundShadeProjectionView };

    const mask = this.resources.ensureGroundShadowMask(frame.drawWidth, frame.drawHeight);
    // The soft shadow is the plane's: over a relief the mask keeps the plain compare.
    const softness = frame.terrain === undefined ? state.groundSoftness : 0;
    if (!writeGroundShadowMaskUniform(this.maskStaging, frame.projectionView, mask.width, mask.height, state.unitsPerMeter, softness, shade)) return { casterPasses, groundShadeFilter, groundShadowMask: undefined };
    queue.writeBuffer(this.resources.maskUniformBuffer, 0, this.maskStaging);
    return { casterPasses, groundShadeFilter, groundShadowMask: mask.view };
  }

  /** The frame's ground shade, on the plane alone: `undefined` with the shade off or over a relief. */
  private shadeWindow(state: ShadowFrameState, frame: ShadowCasterFrame): GroundShadeWindow | undefined {
    const input = this.input;
    if (input === undefined || frame.reliefActive || frame.terrain !== undefined) return undefined;
    const shadows = input.scene.shadows;
    return GroundShade.window({
      strength: shadows.groundShadeStrength,
      reachMeters: shadows.groundShadeReachMeters,
      weights: [shadows.groundShadeContact, shadows.groundShadeClose, shadows.groundShadeWide],
      cameraEye: input.cameraEye,
      flatRenderPan: input.flatRenderPan,
      renderMapSize: input.renderMapSize,
      unitsPerMeter: state.unitsPerMeter,
      resolution: state.mapResolution,
    });
  }

  /**
   * A plan with removals gets the rectangle of the slice its changed casters
   * cover, measured from the tiles' ground (or the lowest terrain) to the
   * highest roof: too large a rectangle makes it a full pass.
   */
  private withRegion(slot: ShadowCascadeSlot, state: ShadowFrameState, plan: ShadowCasterPassPlan | undefined): ShadowCasterPassPlan | undefined {
    const input = this.input;
    if (plan?.added === undefined || plan.removed.length === 0 || input === undefined) return plan;
    const lightProjectionView = ShadowFrameState.lightProjectionView(state, slot);
    const ground = input.groundHeights ?? [0, 0];
    const heights: [number, number] = [Math.min(ground[0], 0), Math.max(ground[1], 0) + standingCeiling(input.renderMapSize)];
    const region =
      lightProjectionView === undefined
        ? undefined
        : ShadowCasterRegionResolver.resolve([...plan.removed, ...plan.added], lightProjectionView, input.flatRenderPan, input.renderMapSize, heights, state.mapResolution);
    if (region === undefined) {
      this.reuse.redrawWhole(slot);
      return this.reuse.passPlan(slot);
    }
    return { ...plan, region };
  }

  /** Forgets the rendered windows: the next frame with shadows draws them again. */
  reset(): void {
    this.reuse.reset();
    this.shadeDrawn = undefined;
  }

  destroy(): void {
    this.resources.destroy();
  }

  private writeDisabled(): void {
    if (this.holdsDisabled) return;
    writeShadowUniform(this.uniformStaging, 0, ShadowUniform.disabled);
    this.device.queue.writeBuffer(this.resources.shadowUniformBuffer, 0, this.uniformStaging);
    this.holdsDisabled = true;
  }
}
