// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

//! The Wasm module the road tile worker runs. It owns no IO: the worker's
//! TypeScript fetches the byte ranges this module names (`Archive`) and
//! inflates them, and this module decodes a road tile (`decodeRoadTile`)
//! into what the main thread uploads, laid out as the GPU draws it, and a
//! JSON description of the rest. The models of a place come in its building
//! tile and are decoded by the tile workers' module (crates/worker-wasm).

use wasm_bindgen::prelude::*;

mod archive;

pub use archive::{Archive, Located, LocateKind};

/// A road tile decoded, checked and laid out for the GPU (`road_tile::gpu`).
/// A take method copies its block out once.
#[wasm_bindgen]
pub struct DecodedRoadTile {
    meta: String,
    tile: road_tile::gpu::PreparedRoadTile,
}

/// What was fetched for a road tile, decoded: its pieces, one for a tile
/// sent bare, and the cells of the square the flat map draws no road in
/// (`road_tile::pieces`).
#[wasm_bindgen]
pub struct DecodedRoadSquare {
    pieces: Vec<Option<road_tile::gpu::PreparedRoadTile>>,
    cells: u16,
}

/// Decodes a road tile's bytes fetched for z/x/y, bare or in pieces, and
/// checks that every piece is that tile and that nothing in it names what is
/// past its blocks. Throws with the format's message for bytes that are not
/// a readable tile of z/x/y, which the worker answers as an unreadable tile.
#[wasm_bindgen(js_name = decodeRoadTile)]
pub fn decode_road_tile(bytes: Vec<u8>, z: u32, x: u32, y: u32) -> Result<DecodedRoadSquare, JsError> {
    let square = road_tile::gpu::prepare_square(&bytes, z, x, y).map_err(|e| JsError::new(&e.to_string()))?;
    Ok(DecodedRoadSquare { pieces: square.pieces.into_iter().map(Some).collect(), cells: square.cells })
}

#[wasm_bindgen]
impl DecodedRoadSquare {
    /// The square's cells of the deepest zoom its pieces cover.
    #[wasm_bindgen(getter)]
    pub fn cells(&self) -> u16 {
        self.cells
    }

    #[wasm_bindgen(getter, js_name = pieceCount)]
    pub fn piece_count(&self) -> usize {
        self.pieces.len()
    }

    /// The piece `index`, once: `undefined` for one taken or past the last.
    #[wasm_bindgen(js_name = takePiece)]
    pub fn take_piece(&mut self, index: usize) -> Option<DecodedRoadTile> {
        let tile = self.pieces.get_mut(index)?.take()?;
        Some(DecodedRoadTile { meta: tile.meta(), tile })
    }
}

#[wasm_bindgen]
impl DecodedRoadTile {
    /// The tile's description as JSON: its counts and its heights.
    #[wasm_bindgen(getter)]
    pub fn meta(&self) -> String {
        self.meta.clone()
    }

    /// The vertices, 20 bytes each, in a fresh JS buffer.
    #[wasm_bindgen(js_name = takeVertices)]
    pub fn take_vertices(&mut self) -> js_sys::Uint8Array {
        js_sys::Uint8Array::from(&std::mem::take(&mut self.tile.vertices)[..])
    }

    /// The indices, a triangle list of `u32`, in a fresh JS buffer.
    #[wasm_bindgen(js_name = takeIndices)]
    pub fn take_indices(&mut self) -> js_sys::Uint8Array {
        js_sys::Uint8Array::new(&js_sys::Uint32Array::from(&std::mem::take(&mut self.tile.indices)[..]).buffer())
    }

    /// The paint table, four floats a record, in a fresh JS buffer.
    #[wasm_bindgen(js_name = takePaint)]
    pub fn take_paint(&mut self) -> js_sys::Uint8Array {
        js_sys::Uint8Array::new(&js_sys::Float32Array::from(&std::mem::take(&mut self.tile.paint)[..]).buffer())
    }

    /// The vertices of the tile's shadow mesh, eight bytes each, in a fresh
    /// JS buffer: `undefined` for a tile that casts nothing.
    #[wasm_bindgen(js_name = takeShadowVertices)]
    pub fn take_shadow_vertices(&mut self) -> Option<js_sys::Uint8Array> {
        let vertices = std::mem::take(&mut self.tile.shadow_vertices);
        (!vertices.is_empty()).then(|| js_sys::Uint8Array::from(&vertices[..]))
    }

    /// Their indices, `u32`, in a fresh JS buffer: `undefined` with none.
    #[wasm_bindgen(js_name = takeShadowIndices)]
    pub fn take_shadow_indices(&mut self) -> Option<js_sys::Uint8Array> {
        let indices = std::mem::take(&mut self.tile.shadow_indices);
        (!indices.is_empty()).then(|| js_sys::Uint8Array::new(&js_sys::Uint32Array::from(&indices[..]).buffer()))
    }
}
