// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The models of the model tiles the app has hidden by their ids
 * (`ImmersiveMap.setHiddenModelIDs`): a page that shows another model of a
 * building in its place, as a scene model, before the tiles have it (the
 * Swift `ImmersiveMapModelTilesController`).
 *
 * A model is a range of its tile's index buffer, so hiding one loads and
 * writes nothing: the frame draws the tile's other ranges, in the world pass
 * and in the shadow map. Only such a tile draws by its models' ranges: every
 * other is one draw.
 *
 * The houses whose parts a frame does not take (`deferredParts`) are left
 * out the same way, in their own tile alone: the buildings' boxes stand for
 * them that frame.
 */

import { type ModelTileRun, rangeRuns } from "./model-tile-cells.ts";
import type { ModelTileMesh, ModelTileModel } from "./model-tile-mesh.ts";

/** The one seam between the model tiles and whoever holds the hidden ids, the map. The frame reads it once. */
export interface HiddenModelTileModelsSource {
  /** Another set after every change, never the last one written to. */
  readonly modelIDs: ReadonlySet<string>;
}

/** The ids the app hid, the map's side of it: kept across the map's renderers and through a change of the settings. */
export class HiddenModelTileModels implements HiddenModelTileModelsSource {
  private ids: ReadonlySet<string> = new Set();

  constructor(private readonly requestFrame: () => void) {}

  get modelIDs(): ReadonlySet<string> {
    return this.ids;
  }

  /** Hides the models of `ids` and no others. The map is asked for a frame when the set is another. */
  setModelIDs(ids: Iterable<string>): void {
    const next = new Set(ids);
    if (next.size === this.ids.size && [...next].every((id) => this.ids.has(id))) return;
    this.ids = next;
    this.requestFrame();
  }
}

/**
 * What is left of a tile some of whose models are hidden. The object is the
 * tile's identity as a caster (`shadowCasterSignature`): the same
 * one while the same models are left, so the shadow map renders again when
 * they change and only then.
 */
export interface ModelTileCut {
  /** The models left, in the index buffer's order: the shadow pass casts by the shadow meshes of these. */
  readonly models: readonly ModelTileModel[];
  /** Their runs of the tile's indices, a model after another joined to it: the world pass's draws. */
  readonly runs: readonly ModelTileRun[];
}

const noMeshes: ReadonlySet<ModelTileMesh> = new Set();

/** The cuts of the tiles drawn, kept while the hidden ids stay and the same tiles are deferred. */
export class ModelTileCuts {
  private ids: ReadonlySet<string> = new Set();
  private deferred: ReadonlySet<ModelTileMesh> = noMeshes;
  private cuts = new WeakMap<ModelTileMesh, { readonly ids: ReadonlySet<string>; readonly isDeferred: boolean; readonly cut: ModelTileCut | undefined }>();

  /** The frame's hidden ids, and the tiles whose houses with parts the frame leaves to the buildings' boxes. */
  update(ids: ReadonlySet<string>, deferred: ReadonlySet<ModelTileMesh> = noMeshes): void {
    this.ids = ids;
    this.deferred = deferred;
  }

  /** Whether the frame leaves the tile's houses with parts out. */
  private isDeferred(mesh: ModelTileMesh): boolean {
    return mesh.partLoad !== undefined && this.deferred.has(mesh);
  }

  /**
   * The ids the frame leaves out of this tile: the hidden ones, and the
   * tile's houses with parts when it is deferred. Those are left out of
   * this mesh alone: the same id may stand in a tile of another zoom over
   * the ground beside it.
   */
  excludedIDs(mesh: ModelTileMesh): ReadonlySet<string> {
    if (!this.isDeferred(mesh)) return this.ids;
    const { owners } = mesh.partLoad!;
    return this.ids.size === 0 ? owners : new Set([...this.ids, ...owners]);
  }

  /** What the frame draws of a tile, `undefined` for the whole of it. A tile whose table does not cut it into models (`tileModels`) draws whole. */
  cut(mesh: ModelTileMesh): ModelTileCut | undefined {
    const isDeferred = this.isDeferred(mesh);
    if (this.ids.size === 0 && !isDeferred) return undefined;
    const known = this.cuts.get(mesh);
    if (known?.ids === this.ids && known.isDeferred === isDeferred) return known.cut;
    const ids = this.excludedIDs(mesh);
    const models = mesh.models.filter((model) => !ids.has(model.id));
    const last = known?.cut;
    const isSame = last !== undefined && last.models.length === models.length && last.models.every((model, i) => model === models[i]);
    const cut = models.length === mesh.models.length ? undefined : isSame ? last : { models, runs: rangeRuns(models) };
    this.cuts.set(mesh, { ids: this.ids, isDeferred, cut });
    return cut;
  }
}
