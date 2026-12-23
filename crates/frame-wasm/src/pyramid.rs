// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

//! The binding of the tiles a pyramid of its own, the buildings' or the
//! models', shows over the frame's targets (`map_frame::pyramid`). Squares
//! cross as flat Int32Arrays of z, x, y, wrap. The TypeScript side is
//! packages/immersive-map/src/tile/placement/pyramid-coverage.ts.

use map_frame::pyramid::{self, Distance};
use map_visibility::FlatRenderState;
use wasm_bindgen::prelude::*;

fn distance(view: &[f64], zoom_drop: f64, coarsest: i32) -> Distance {
    let &[eye_x, eye_y, eye_z, pan_x, pan_y, render_map_size] = view else { panic!("a view is six numbers, not {}", view.len()) };
    Distance { eye: [eye_x, eye_y, eye_z], flat: FlatRenderState { pan: [pan_x, pan_y], render_map_size }, zoom_drop, coarsest }
}

/// The tiles over the frame's targets, no two on the same ground.
/// `base_zoom` is the zoom of the frame's finest targets. `view` is the eye's
/// x, y, z, the flat world's pan x, y and its size. `zoom_drop` is the zooms a
/// doubling of the distance from the eye takes, down to `distance_coarsest`,
/// and `last` what this gave for the last frame.
#[allow(clippy::too_many_arguments)]
#[wasm_bindgen(js_name = pyramidSquares)]
pub fn pyramid_squares(targets: &[i32], base_zoom: i32, camera_zoom: f64, coarsest: i32, deepest: i32, view: &[f64], zoom_drop: f64, distance_coarsest: i32, last: &[i32]) -> Vec<i32> {
    pyramid::squares_flat(targets, base_zoom, camera_zoom, coarsest, deepest, &distance(view, zoom_drop, distance_coarsest), last)
}

/// `squares` without the ones so far that their distance wants a tile more
/// than `zooms` coarser than `distance_coarsest`. `view`, `zoom_drop` and
/// `last` are the ones of `pyramidSquares`.
#[allow(clippy::too_many_arguments)]
#[wasm_bindgen(js_name = pyramidWithoutPastCoarsest)]
pub fn pyramid_without_past_coarsest(squares: &[i32], zooms: f64, camera_zoom: f64, view: &[f64], zoom_drop: f64, distance_coarsest: i32, last: &[i32]) -> Vec<i32> {
    pyramid::without_past_coarsest_flat(squares, zooms, camera_zoom, &distance(view, zoom_drop, distance_coarsest), last)
}

/// The tiles standing next to `squares`, none on their ground and none
/// farther than `reach` tiles of `base_zoom` from the centre's. A negative
/// `reach` is no bound.
#[wasm_bindgen(js_name = pyramidNeighbours)]
pub fn pyramid_neighbours(squares: &[i32], base_zoom: i32, center_x: i32, center_y: i32, reach: i32) -> Vec<i32> {
    pyramid::neighbours_flat(squares, base_zoom, center_x, center_y, reach)
}
