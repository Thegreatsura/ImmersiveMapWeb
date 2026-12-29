// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The map's side of the 3D models, the Swift `ImmersiveMapSceneModelRuntime`
 * and the model tiles' part of the renderer graph: the app's scene models
 * (the controller attached to one map, their mesh store, their subsystem and
 * their selection) and the subsystem that draws the models the building
 * tiles carry (`BuildingTilesRuntime` loads and keeps them), with the frame's
 * model state both write and the buildings read (`SceneModelFrameState`).
 *
 * The scene models are registered before the buildings' subsystem, since
 * they start the frame's model state over, and the model tiles after it,
 * since a model takes the height of the buildings it comes in over.
 */

import { hasModelTiles, modelDepthBias } from "../configuration/model-archive-settings.ts";
import type { ImmersiveMapSettings } from "../configuration/immersive-map-settings.ts";
import type { GpuContext } from "../render/core/gpu-context.ts";
import { SceneModelFrameState } from "../render/core/scene-model-frame-state.ts";
import type { FrameEngine } from "../render/frame-engine.ts";
import type { ImmersiveMapSceneModelTapEvent } from "../scene-models/immersive-map-scene-model-tap-event.ts";
import type { ResolvedSceneModelSource } from "../scene-models/immersive-map-scene-model.ts";
import { ImmersiveMapSceneModelsController } from "../scene-models/immersive-map-scene-models-controller.ts";
import type { ModelTileDarknessSource } from "../scene-models/model-tiles/lighting/model-tile-darkness.ts";
import type { HiddenModelTileModelsSource } from "../scene-models/model-tiles/model-tile-hiding.ts";
import { type ModelTileFrameInput, ModelTileRenderSubsystem } from "../scene-models/model-tiles/model-tile-render-subsystem.ts";
import { ModelTileSurfaces } from "../scene-models/model-tiles/model-tile-surfaces.ts";
import { ModelPipelines } from "../scene-models/pipelines/model-pipelines.ts";
import { SceneModelGpuMesh, SceneModelGpuMeshFactory } from "../scene-models/scene-model-gpu-mesh.ts";
import { SceneModelMeshStore } from "../scene-models/scene-model-mesh-store.ts";
import { type SceneModelFrameInput, SceneModelRenderSubsystem } from "../scene-models/scene-model-render-subsystem.ts";
import { SceneModelSelection } from "../scene-models/selection/scene-model-selection.ts";
import type { SelectionPickData } from "../selection/selectable-map-feature.ts";
import type { StandingPipelines } from "../tile/pipelines/standing-pipelines.ts";
import type { TilePipelineContext } from "../tile/pipelines/tile-pipeline.ts";
import type { StandingFrame } from "../tile/subsystems/standing-frame.ts";

export interface ImmersiveMapModelRuntimeOptions {
  readonly gpu: GpuContext;
  readonly pipeline: TilePipelineContext;
  readonly standingPipelines: StandingPipelines;
  readonly standingFrame: StandingFrame;
  readonly settings: () => ImmersiveMapSettings;
  /** The app's controller, a new one when left out. */
  readonly controller: ImmersiveMapSceneModelsController | undefined;
  /** The darkness the app set, `undefined` for an export's map, which draws by its settings' alone. */
  readonly darkness: ModelTileDarknessSource | undefined;
  /** The models of the model tiles the app hid, `undefined` for none. */
  readonly hiddenModels: HiddenModelTileModelsSource | undefined;
  readonly sceneModelFrame: () => SceneModelFrameInput;
  readonly modelTileFrame: () => ModelTileFrameInput;
  /** Asks the map for a frame: a mesh landed, a retry is due, the app changed its models. */
  readonly requestFrame: () => void;
  /** The app's models changed: a selected model that is gone is let go. */
  readonly syncSelection: () => void;
}

export class ImmersiveMapModelRuntime {
  /** The app's scene models (`ImmersiveMap.sceneModels`). */
  readonly controller: ImmersiveMapSceneModelsController;
  /** The frame's model state: the scene models start it over, the model tiles add to it, the buildings read it. */
  readonly state = new SceneModelFrameState();
  readonly sceneModels: SceneModelRenderSubsystem;
  readonly modelTiles: ModelTileRenderSubsystem;
  readonly selection: SceneModelSelection;
  private readonly tapListeners = new Set<(event: ImmersiveMapSceneModelTapEvent) => void>();
  private readonly meshFactory: SceneModelGpuMeshFactory;
  /** The surfaces the models of the tiles share, loaded beside the map. */
  private readonly surfaces: ModelTileSurfaces;

  constructor(private readonly options: ImmersiveMapModelRuntimeOptions) {
    const { gpu } = options;
    const { device } = gpu;
    const pipelines = new ModelPipelines(options.pipeline, options.standingPipelines, gpu.capabilities.clipDistances);
    // Built off the frame: the first model that loads finds them made.
    void pipelines.prewarm();
    this.surfaces = new ModelTileSurfaces(device, (texture) => {
      pipelines.setSharedSurfaces(texture);
      options.requestFrame();
    });
    this.controller = options.controller ?? new ImmersiveMapSceneModelsController();
    this.controller.setChangeHandler(() => {
      options.requestFrame();
      options.syncSelection();
    }, this);
    this.controller.markSnapshotDirty();
    this.meshFactory = new SceneModelGpuMeshFactory(device, pipelines);
    const factory = this.meshFactory;
    const meshes = new SceneModelMeshStore<ResolvedSceneModelSource, SceneModelGpuMesh>({ load: (source) => factory.load(source), invalidate: options.requestFrame });
    this.sceneModels = new SceneModelRenderSubsystem(device, pipelines, options.standingFrame, meshes, () => this.controller, options.sceneModelFrame, this.state, document.baseURI);
    const controller = this.controller;
    this.selection = new SceneModelSelection({ model: (id) => controller.model(id) });
    this.selection.tapAction = (event) => {
      for (const listener of this.tapListeners) listener(event);
    };

    const { hiddenModels } = options;
    this.modelTiles = new ModelTileRenderSubsystem(
      pipelines,
      options.standingFrame,
      () => {
        const settings = options.settings();
        const modelArchive = settings.data.modelArchive;
        return {
          isOn: hasModelTiles(modelArchive),
          minimumZoom: modelArchive.minimumZoom,
          distanceZoomDrop: modelArchive.distanceZoomDrop,
          riseSeconds: settings.scene.extrusion.riseSeconds,
          depthBias: (zoom) => modelDepthBias(modelArchive, zoom),
          scene: settings.scene,
          darkness: options.darkness?.appDarkness ?? settings.scene.modelLighting.darkness,
          partLimits: settings.data.buildingTiles.partLimits,
        };
      },
      options.modelTileFrame,
      this.state,
      ...(hiddenModels === undefined ? [] : [() => hiddenModels.modelIDs]),
    );
  }

  /** Registers the subsystems, what stands between them registered by `between`. */
  register(engine: FrameEngine, between: () => void): void {
    engine.register(this.sceneModels);
    between();
    engine.register(this.modelTiles);
    engine.registerFlush(() => this.sceneModels.flush());
  }

  /** Every tap on a scene model (`ImmersiveMapSceneModelTapEvent`). Returns the function that stops the listening. */
  onSceneModelTap(listener: (event: ImmersiveMapSceneModelTapEvent) => void): () => void {
    this.tapListeners.add(listener);
    return () => this.tapListeners.delete(listener);
  }

  /** What the scene models drew in the last frame, for the selection. */
  pickData(): SelectionPickData | null {
    return this.sceneModels.selectionSnapshot;
  }

  /** After the frame: the flights that ended tell the controller where they stopped, and their completions fire. */
  frameDrawn(): void {
    const results = this.sceneModels.consumePathAnimationResults();
    if (results.length > 0) this.controller.applyPathAnimationResults(results);
  }

  /** The app's meshes still on their way. The models of the tiles come with their building tiles, and are counted with those. */
  get pendingCount(): number {
    return this.sceneModels.pendingCount;
  }

  /** A model moving or a tile rising: the frames keep coming. */
  get isAnimating(): boolean {
    return this.sceneModels.hasActiveAnimations || this.modelTiles.isActive;
  }

  destroy(): void {
    this.controller.clearChangeHandler(this);
    this.tapListeners.clear();
    this.sceneModels.destroy();
    this.modelTiles.destroy();
    this.meshFactory.destroy();
    this.surfaces.destroy();
  }
}
