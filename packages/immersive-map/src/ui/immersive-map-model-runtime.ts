// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The map's side of the 3D models, the Swift `ImmersiveMapSceneModelRuntime`
 * and the model tiles' part of the renderer graph: the app's scene models
 * (the controller attached to one map, their mesh store, their subsystem and
 * their selection) and the models of the model tiles (the model tile
 * worker, the store, the uploader and their subsystem), with the frame's
 * model state both write and the buildings read (`SceneModelFrameState`).
 *
 * The scene models are registered before the buildings' subsystem, since
 * they start the frame's model state over, and the model tiles after it,
 * since a model takes the height of the buildings it comes in over.
 */

import { deepEqual } from "../configuration/deep.ts";
import { modelDepthBias } from "../configuration/model-archive-settings.ts";
import type { ImmersiveMapSettings } from "../configuration/immersive-map-settings.ts";
import type { GpuContext } from "../render/core/gpu-context.ts";
import { SceneModelFrameState } from "../render/core/scene-model-frame-state.ts";
import type { FrameEngine } from "../render/frame-engine.ts";
import type { ImmersiveMapSceneModelTapEvent } from "../scene-models/immersive-map-scene-model-tap-event.ts";
import type { ResolvedSceneModelSource } from "../scene-models/immersive-map-scene-model.ts";
import { ImmersiveMapSceneModelsController } from "../scene-models/immersive-map-scene-models-controller.ts";
import type { ModelTileDarknessSource } from "../scene-models/model-tiles/lighting/model-tile-darkness.ts";
import type { HiddenModelTileModelsSource } from "../scene-models/model-tiles/model-tile-hiding.ts";
import { ModelTileMesh, ModelTileUploader } from "../scene-models/model-tiles/model-tile-mesh.ts";
import { type ModelTileFrameInput, ModelTileRenderSubsystem } from "../scene-models/model-tiles/model-tile-render-subsystem.ts";
import { ModelTileSource, modelTileSourceKey, modelTileWorkerConfig } from "../scene-models/model-tiles/model-tile-source.ts";
import type { ModelTileWorkerConfig } from "../scene-models/model-tiles/model-tile-worker-protocol.ts";
import { ModelTileTriangleCuller } from "../scene-models/model-tiles/model-tile-triangle-culler.ts";
import { ModelPipelines } from "../scene-models/pipelines/model-pipelines.ts";
import { SceneModelGpuMesh, SceneModelGpuMeshFactory } from "../scene-models/scene-model-gpu-mesh.ts";
import { SceneModelMeshStore } from "../scene-models/scene-model-mesh-store.ts";
import { type SceneModelFrameInput, SceneModelRenderSubsystem } from "../scene-models/scene-model-render-subsystem.ts";
import { SceneModelSelection } from "../scene-models/selection/scene-model-selection.ts";
import type { SelectionPickData } from "../selection/selectable-map-feature.ts";
import { isLocalTag, type LocalTilesSource } from "../tile/loading/local-tiles.ts";
import { type VersionedTileRefreshOutcome, VersionedTileStore } from "../tile/loading/versioned/versioned-tile-store.ts";
import type { StandingPipelines } from "../tile/pipelines/standing-pipelines.ts";
import type { TilePipelineContext } from "../tile/pipelines/tile-pipeline.ts";
import { type Tile, tileKey } from "../tile/tile.ts";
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
  /** The model tiles the app gave the map (`ImmersiveMap.setLocalTiles`). */
  readonly localTiles: LocalTilesSource | undefined;
  readonly sceneModelFrame: () => SceneModelFrameInput;
  readonly modelTileFrame: () => ModelTileFrameInput;
  /** Asks the map for a frame: a mesh or a tile landed, a retry is due, the app changed its models. */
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
  /** The model tiles, undefined for a map without a source of them. */
  private modelTileStore: VersionedTileStore<ModelTileMesh> | undefined;
  readonly selection: SceneModelSelection;
  private readonly tapListeners = new Set<(event: ImmersiveMapSceneModelTapEvent) => void>();
  private readonly meshFactory: SceneModelGpuMeshFactory;

  constructor(private readonly options: ImmersiveMapModelRuntimeOptions) {
    const { gpu } = options;
    const { device } = gpu;
    const pipelines = new ModelPipelines(options.pipeline, options.standingPipelines, gpu.capabilities.clipDistances);
    // Built off the frame: the first model that loads finds them made.
    void pipelines.prewarm();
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

    this.pipelines = pipelines;
    const { hiddenModels } = options;
    const { store, uploader } = this.makeArchive(options.settings());
    this.modelTiles = new ModelTileRenderSubsystem(
      pipelines,
      options.standingFrame,
      store,
      uploader,
      () => {
        const settings = options.settings();
        const modelArchive = settings.data.modelArchive;
        const { modelLighting } = settings.scene;
        return {
          minimumZoom: modelArchive.minimumZoom,
          distanceZoomDrop: modelArchive.distanceZoomDrop,
          riseSeconds: settings.scene.extrusion.riseSeconds,
          depthBias: (zoom) => modelDepthBias(modelArchive, zoom),
          modelLighting,
          darkness: options.darkness?.appDarkness ?? modelLighting.darkness,
        };
      },
      options.modelTileFrame,
      this.state,
      // The culled draws name their record as the indirect draw's first instance, and the culling ranks by subgroup ballots.
      // Apple GPUs draw the visible runs faster during motion than they
      // filter and repack them each frame. Once a view repeats, the
      // smaller indirect draw pays for itself on subsequent frames.
      gpu.capabilities.indirectFirstInstance && gpu.capabilities.subgroups
        ? new ModelTileTriangleCuller(device, options.standingFrame.cameraBuffer, gpu.adapterInfo.vendor === "apple")
        : undefined,
      options.pipeline.sampleCount,
      ...(hiddenModels === undefined ? [] : [() => hiddenModels.modelIDs]),
    );
  }

  private modelTileSource: ModelTileSource | undefined;
  private readonly pipelines: ModelPipelines;
  /** What the source reads by, `undefined` for a map without a source of model tiles. */
  private archiveConfig: ModelTileWorkerConfig | undefined;

  /**
   * The model tiles' settings applied to the open map: a new budget trims
   * the loaded tiles, and another source (its template or its archive, its
   * disk cache) replaces the store, the source and the uploader, the
   * pipelines kept. Other headers alone ask the same source again
   * (`refreshModelTiles`), the tiles drawn staying meanwhile. How the models draw is read each frame
   * already.
   */
  applySettings(settings: ImmersiveMapSettings): void {
    const config = this.workerConfig(settings);
    const last = this.archiveConfig;
    if (modelTileSourceKey(config) !== modelTileSourceKey(last)) {
      this.modelTileSource?.destroy();
      this.modelTileSource = undefined;
      const { store, uploader } = this.makeArchive(settings);
      this.modelTiles.replaceArchive(store, uploader);
      this.options.requestFrame();
      return;
    }
    this.modelTileStore?.setCostLimit(settings.data.modelArchive.memoryBudgetInBytes);
    if (deepEqual(config?.requestHeaders, last?.requestHeaders)) return;
    this.archiveConfig = config;
    void this.refreshModelTiles();
  }

  /**
   * The model tiles asked for again, each drawn as it is until its new
   * contents are on the GPU (`VersionedTileStore.refresh`). A map without a
   * source of them has nothing to ask for.
   */
  refreshModelTiles(): Promise<VersionedTileRefreshOutcome> {
    if (this.modelTileStore === undefined || this.archiveConfig === undefined) return Promise.resolve("current");
    this.modelTileSource?.refresh(this.archiveConfig);
    return this.modelTileStore.refresh();
  }

  /** The model tiles at these addresses asked for again, alone: the app gave other ones for them, or took its own back. */
  localTilesDidChange(tiles: readonly Tile[]): Promise<VersionedTileRefreshOutcome> {
    return this.modelTileStore?.refreshTiles(tiles) ?? Promise.resolve("current");
  }

  private workerConfig(settings: ImmersiveMapSettings): ModelTileWorkerConfig | undefined {
    // Decision B14: the tiles' ASTC blocks where the GPU samples them, RGBA8 decoded in the worker elsewhere.
    return modelTileWorkerConfig(settings, location.href, this.options.gpu.capabilities.textureCompressionASTC ? "astc" : "rgba8");
  }

  /** The store and the uploader of the settings' model tiles, none for a map without a source of them (`modelArchive(null)`). */
  private makeArchive(settings: ImmersiveMapSettings): { store: VersionedTileStore<ModelTileMesh> | undefined; uploader: ModelTileUploader | undefined } {
    const { options, pipelines } = this;
    const { device } = options.gpu;
    const config = this.workerConfig(settings);
    this.archiveConfig = config;
    this.modelTileStore = undefined;
    if (config === undefined) return { store: undefined, uploader: undefined };
    const source = new ModelTileSource(config);
    const uploader = new ModelTileUploader(device, pipelines.modelTileTextureLayout, pipelines.modelTileSampler, options.requestFrame);
    const store = new VersionedTileStore<ModelTileMesh>({
      costLimitBytes: settings.data.modelArchive.memoryBudgetInBytes,
      invalidate: options.requestFrame,
      notice: (tile, { kind, reason }) => {
        if (kind === "unreadable") return `ImmersiveMap: model tile ${tileKey(tile)} cannot be read (${reason}). Its models are not drawn. Check that the model tiles were baked for this version of the engine.`;
        return reason.startsWith("archive unreadable") ? `ImmersiveMap: the model tiles could not be read (${reason}). Check that modelArchive points at a PMTiles v3 archive of model tiles, or modelTileURLTemplate at model tiles.` : undefined;
      },
      load: async (tile, held) => {
        const local = options.localTiles?.tile(tile);
        if (local !== undefined && held?.sourceETag === local.tag) return { kind: "unchanged" };
        // The source is not asked by the tag of a tile the app gave before.
        const answer = await source.load(tile, held === undefined ? undefined : { sourceETag: isLocalTag(held.sourceETag) ? undefined : held.sourceETag }, local);
        if (answer.kind !== "tile") return answer;
        return { kind: "contents", contents: await uploader.upload(answer.tile), isConfirmed: answer.isConfirmed };
      },
    });
    this.modelTileSource = source;
    this.modelTileStore = store;
    return { store, uploader };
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

  /** The models still on their way: the app's meshes and the model tiles (a capture waits for both). */
  get pendingCount(): number {
    return this.sceneModels.pendingCount + this.modelTiles.pendingCount;
  }

  /** A model moving, a tile rising or being written: the frames keep coming. */
  get isAnimating(): boolean {
    return this.sceneModels.hasActiveAnimations || this.modelTiles.isActive;
  }

  /** The network is back after being away: the model tiles that failed without it are asked again. */
  networkDidReturn(): void {
    this.modelTileStore?.networkDidReturn();
  }

  destroy(): void {
    this.controller.clearChangeHandler(this);
    this.tapListeners.clear();
    this.sceneModels.destroy();
    this.modelTiles.destroy();
    this.modelTileSource?.destroy();
    this.meshFactory.destroy();
  }
}
