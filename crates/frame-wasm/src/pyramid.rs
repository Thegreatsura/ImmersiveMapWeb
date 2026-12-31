// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

//! The binding of the tiles a pyramid of its own, the road tiles', shows over
//! the frame's targets, and of the pieces of the map tiles' ground and the
//! ones beside the view (`map_frame::pyramid`). Squares cross as flat
//! Int32Arrays of z, x, y, wrap, a piece as its square and its tile. The TypeScript side is
//! packages/immersive-map/src/tile/placement/pyramid-coverage.ts.

use map_frame::pyramid;
use wasm_bindgen::prelude::*;

/// The tiles over the frame's targets, no two on the same ground.
/// `base_zoom` is the zoom of the frame's finest targets.
#[wasm_bindgen(js_name = pyramidSquares)]
pub fn pyramid_squares(targets: &[i32], base_zoom: i32, camera_zoom: f64, coarsest: i32, deepest: i32) -> Vec<i32> {
    pyramid::squares_flat(targets, base_zoom, camera_zoom, coarsest, deepest)
}

/// The tiles standing next to `squares`, none on their ground and none
/// farther than `reach` tiles of `base_zoom` from the centre's. A negative
/// `reach` is no bound.
#[wasm_bindgen(js_name = pyramidNeighbours)]
pub fn pyramid_neighbours(squares: &[i32], base_zoom: i32, center_x: i32, center_y: i32, reach: i32) -> Vec<i32> {
    pyramid::neighbours_flat(squares, base_zoom, center_x, center_y, reach)
}

/// The frame's targets as pieces of ground, no two on the same ground.
#[wasm_bindgen(js_name = pyramidPieces)]
pub fn pyramid_pieces(targets: &[i32]) -> Vec<i32> {
    pyramid::pieces_flat(targets)
}

/// The pieces of ground next to `pieces`, in tiles of the zooms `coarsest` to
/// `deepest`. A negative `reach` is no bound.
#[wasm_bindgen(js_name = pyramidPieceNeighbours)]
pub fn pyramid_piece_neighbours(pieces: &[i32], base_zoom: i32, center_x: i32, center_y: i32, reach: i32, coarsest: i32, deepest: i32) -> Vec<i32> {
    pyramid::piece_neighbours_flat(pieces, base_zoom, center_x, center_y, reach, coarsest, deepest)
}
