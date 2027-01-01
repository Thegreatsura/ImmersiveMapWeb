// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

//! The binding of the pieces of the map tiles' ground and the ones beside the
//! view (`map_frame::pyramid`). Squares cross as flat Int32Arrays of z, x, y,
//! wrap, a piece as its square and its tile. The TypeScript side is
//! packages/immersive-map/src/tile/placement/pyramid-coverage.ts.

use map_frame::pyramid;
use wasm_bindgen::prelude::*;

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
