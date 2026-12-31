// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

//! The binding of what a frame does with the building tiles
//! (`map_frame::buildings`): which tiles it draws and in which of their
//! cells, which closer tiles it asks for, and a tile's indices without the
//! buildings a model stands in for. The squares and the draws cross as flat
//! Int32Arrays, whose records `map_frame::buildings::coverage` states. The TypeScript side is
//! packages/immersive-map/src/buildings.

use std::collections::BTreeSet;

use map_frame::buildings::{closer, coverage, hidden};
use map_visibility::FlatRenderState;
use tile_parse::buildings::packing::ModelRanges;
use wasm_bindgen::prelude::*;

/// The coarsest tile zoom whose buildings rise, for a camera that raises them from `minimum_zoom` on.
#[wasm_bindgen(js_name = coarsestRaisedBuildingZoom)]
pub fn coarsest_raised_building_zoom(minimum_zoom: f64) -> i32 {
    coverage::coarsest_raised_zoom(minimum_zoom)
}

/// The buildings of the frame's ground, no two on the same ground. `ground`
/// is seven ints a placement, the tile drawn and the square it is placed in,
/// `carrying` the tiles on the GPU with something to stand.
#[wasm_bindgen(js_name = buildingsOnGround)]
pub fn buildings_on_ground(ground: &[i32], carrying: &[i32]) -> Vec<i32> {
    coverage::on_ground_flat(ground, carrying)
}

/// What stands in the tiles beside the view, by the `pieces` of ground they have (`pyramid::pyramid_piece_neighbours`).
#[wasm_bindgen(js_name = buildingsBeside)]
pub fn buildings_beside(pieces: &[i32], carrying: &[i32]) -> Vec<i32> {
    coverage::beside_flat(pieces, carrying)
}

/// `placements` with the ground of each of the `closer` tiles given to it.
#[wasm_bindgen(js_name = buildingsWithCloser)]
pub fn buildings_with_closer(placements: &[i32], closer: &[i32]) -> Vec<i32> {
    coverage::with_closer_flat(placements, closer)
}

/// Which closer building tiles the frames take (`map_frame::buildings::closer`).
#[wasm_bindgen]
#[derive(Default)]
pub struct CloserBuildingTiles {
    inner: closer::CloserBuildingTiles,
}

#[wasm_bindgen]
impl CloserBuildingTiles {
    #[wasm_bindgen(constructor)]
    pub fn new() -> CloserBuildingTiles {
        CloserBuildingTiles::default()
    }

    /// Takes none: off the plane, or without a source of buildings.
    pub fn clear(&mut self) {
        self.inner = closer::CloserBuildingTiles::new();
    }

    /// The next frame on the plane. `matrix` is the projection-view matrix,
    /// column-major, and the eye is the camera's place over the ground, in
    /// render world units. `base_zoom` is the zoom of the finest map tiles.
    /// A matrix of another length takes none.
    #[allow(clippy::too_many_arguments)]
    pub fn update(&mut self, matrix: &[f64], pan_x: f64, pan_y: f64, render_map_size: f64, eye_x: f64, eye_y: f64, camera_zoom: f64, base_zoom: i32) {
        match matrix.try_into() {
            Ok(matrix) => self.inner.update(matrix, &FlatRenderState { pan: [pan_x, pan_y], render_map_size }, [eye_x, eye_y], camera_zoom, base_zoom),
            Err(_) => self.clear(),
        }
    }

    /// The tiles to ask the store for, in order, three ints each: z, x, y.
    #[wasm_bindgen(getter)]
    pub fn taken(&self) -> Vec<i32> {
        self.inner.taken().iter().flat_map(|tile| [tile.z, tile.x, tile.y]).collect()
    }

    /// Whether the camera is close enough for them to be drawn.
    #[wasm_bindgen(getter, js_name = areShown)]
    pub fn are_shown(&self) -> bool {
        self.inner.are_shown()
    }
}

/// What the main thread reads of a building tile on the CPU: where the
/// buildings of each model lie in its indices.
#[wasm_bindgen]
pub struct BuildingTileContents {
    model_ranges: ModelRanges,
    cell_index_starts: Vec<u32>,
    index_count: u32,
}

/// A tile's indices without the buildings of the drawn models.
#[wasm_bindgen]
pub struct BuildingIndexLayout {
    inner: hidden::WorkingLayout,
}

#[wasm_bindgen]
impl BuildingIndexLayout {
    /// The copy that fills the working buffer, four words a run: the first
    /// index written, the first index read, the count and a zero
    /// (building-index-copy.wgsl).
    #[wasm_bindgen(getter)]
    pub fn runs(&self) -> Vec<u32> {
        let mut written = 0;
        self.inner
            .segments
            .iter()
            .flatten()
            .flat_map(|&(start, end)| {
                let run = [written, start, end - start, 0];
                written += end - start;
                run
            })
            .collect()
    }

    /// Where each cell starts in the working buffer, the count last. Empty for a tile kept whole.
    #[wasm_bindgen(getter, js_name = cellStarts)]
    pub fn cell_starts(&self) -> Vec<u32> {
        self.inner.cell_starts.clone()
    }

    /// The indices the buffer holds, zero when every building is hidden.
    #[wasm_bindgen(getter, js_name = indexCount)]
    pub fn index_count(&self) -> u32 {
        self.inner.index_count
    }
}

#[wasm_bindgen]
impl BuildingTileContents {
    /// `model_ranges` is the metadata's `modelRanges` as JSON. None when it
    /// cannot be read.
    pub fn read(model_ranges: &str, cell_index_starts: Vec<u32>, index_count: u32) -> Option<BuildingTileContents> {
        let model_ranges = serde_json::from_str(model_ranges).ok()?;
        Some(BuildingTileContents { model_ranges, cell_index_starts, index_count })
    }

    /// The indices to draw when the buildings of `models` are left out, none
    /// when the tile has none of them and draws its own.
    #[wasm_bindgen(js_name = withoutModels)]
    pub fn without_models(&self, models: Vec<String>) -> Option<BuildingIndexLayout> {
        let models: BTreeSet<String> = models.into_iter().collect();
        let runs = hidden::index_runs(&self.model_ranges, self.index_count, &models)?;
        Some(BuildingIndexLayout { inner: hidden::working_layout(&runs, &self.cell_index_starts) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_layout_is_the_copy_the_shader_reads() {
        let contents = BuildingTileContents::read(r#"{"mall":[[0,6]],"tower":[[9,12]]}"#, Vec::new(), 18).expect("a tile");
        assert!(contents.without_models(vec!["theatre".into()]).is_none(), "the tile has none of its buildings");
        let layout = contents.without_models(vec!["tower".into()]).expect("a layout");
        assert_eq!(layout.runs(), [0, 0, 9, 0, 9, 12, 6, 0]);
        assert_eq!(layout.index_count(), 15);
        assert!(layout.cell_starts().is_empty());
    }

    #[test]
    fn a_tile_that_cannot_be_read_is_refused() {
        assert!(BuildingTileContents::read("[", Vec::new(), 0).is_none());
    }

    #[test]
    fn a_matrix_cut_short_takes_no_closer_tile() {
        let mut tiles = CloserBuildingTiles::new();
        tiles.update(&[1.0; 4], 0.0, 0.0, 1.0, 0.0, 0.0, 17.0, 15);
        assert!(tiles.taken().is_empty());
        assert!(!tiles.are_shown());
    }
}
