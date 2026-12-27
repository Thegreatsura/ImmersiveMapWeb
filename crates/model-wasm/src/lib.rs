// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

//! The Wasm module a model tile worker runs. It owns no IO: the worker's
//! TypeScript fetches the byte ranges this module names (`Archive`) and
//! inflates them, and this module decodes a model tile (`decodeModelTile`)
//! into what the main thread uploads, and a JSON description of the rest. A
//! tile of version 7 gives its vertices and 16-bit indices, a tile of
//! version 6 its vertex and 32-bit index blocks as stored and its texture
//! array, as stored ASTC or decoded to RGBA8 for a GPU without ASTC. The road
//! tile worker runs it too: `decodeRoadTile` gives a road tile laid out as
//! the GPU draws it.

use std::ops::Range;

use wasm_bindgen::prelude::*;

mod archive;

pub use archive::{Archive, Located, LocateKind};
use map_worker::model_tile::{PreparedCompactTile, PreparedTile, TextureBytes, TextureMode, prepare, prepare_compact};
use model_tile::{CompactTile, format_version};

/// What a decoded tile still holds of its blocks.
enum Blocks {
    /// Version 6: ranges of the tile's bytes, which stay as they came into
    /// Wasm memory until each is copied out.
    Stored { bytes: Vec<u8>, vertices: Range<usize>, indices: Range<usize>, texture: TextureBytes },
    /// Version 7, which has no texture.
    Compact { vertices: Vec<u8>, indices: Vec<u16>, shadow_vertices: Vec<u8>, shadow_indices: Vec<u32> },
}

/// A model tile decoded and checked. A take method copies its block out once.
#[wasm_bindgen]
pub struct DecodedModelTile {
    meta: String,
    blocks: Blocks,
}

/// Decodes a model tile's bytes (inflated) fetched for z/x/y, checks that
/// the tile is that tile and that its geometry names nothing past its
/// blocks, and prepares its texture, if it has one: `texture_mode` 0 passes
/// the ASTC blocks through as stored, 1 decodes them to RGBA8. Throws with
/// the format's message for bytes that are not a readable tile of z/x/y,
/// which the worker answers as an unreadable tile.
#[wasm_bindgen(js_name = decodeModelTile)]
pub fn decode_model_tile(bytes: Vec<u8>, z: u32, x: u32, y: u32, texture_mode: u8) -> Result<DecodedModelTile, JsError> {
    if format_version(&bytes) == Some(CompactTile::VERSION) {
        let PreparedCompactTile { meta, vertices, indices, shadow_vertices, shadow_indices } = prepare_compact(&bytes, z, x, y).map_err(|e| JsError::new(&e.to_string()))?;
        return Ok(DecodedModelTile { meta, blocks: Blocks::Compact { vertices, indices, shadow_vertices, shadow_indices } });
    }
    let mode = TextureMode::from_byte(texture_mode).map_err(|e| JsError::new(&e))?;
    let PreparedTile { meta, vertices, indices, texture } = prepare(&bytes, z, x, y, mode).map_err(|e| JsError::new(&e.to_string()))?;
    Ok(DecodedModelTile { meta, blocks: Blocks::Stored { bytes, vertices, indices, texture } })
}

#[wasm_bindgen]
impl DecodedModelTile {
    /// The tile's description as JSON: its counts, bounds, position matrix,
    /// models, and, for a tile with a texture, the texture's format and level
    /// layout for `queue.writeTexture`.
    #[wasm_bindgen(getter)]
    pub fn meta(&self) -> String {
        self.meta.clone()
    }

    /// The vertex block in a fresh JS buffer: 16-byte vertices as stored, or
    /// the 12-byte ones of a tile of version 7.
    #[wasm_bindgen(js_name = takeVertices)]
    pub fn take_vertices(&mut self) -> js_sys::Uint8Array {
        match &mut self.blocks {
            Blocks::Stored { bytes, vertices, .. } => js_sys::Uint8Array::from(&bytes[std::mem::take(vertices)]),
            Blocks::Compact { vertices, .. } => js_sys::Uint8Array::from(&std::mem::take(vertices)[..]),
        }
    }

    /// The index block, a triangle list, in a fresh JS buffer: `u32`, or the
    /// `u16` of a tile of version 7, with one more, 0, after an odd count, so
    /// the block is whole words as a GPU buffer's is.
    #[wasm_bindgen(js_name = takeIndices)]
    pub fn take_indices(&mut self) -> js_sys::Uint8Array {
        match &mut self.blocks {
            Blocks::Stored { bytes, indices, .. } => js_sys::Uint8Array::from(&bytes[std::mem::take(indices)]),
            Blocks::Compact { indices, .. } => {
                let mut indices = std::mem::take(indices);
                if !indices.len().is_multiple_of(2) {
                    indices.push(0);
                }
                let words = js_sys::Uint16Array::from(&indices[..]);
                js_sys::Uint8Array::new(&words.buffer())
            }
        }
    }

    /// The vertices of the meshes the tile's models cast their own shadows
    /// by, eight bytes each, in a fresh JS buffer: `undefined` for a tile
    /// none of whose models casts one.
    #[wasm_bindgen(js_name = takeShadowVertices)]
    pub fn take_shadow_vertices(&mut self) -> Option<js_sys::Uint8Array> {
        let Blocks::Compact { shadow_vertices, .. } = &mut self.blocks else { return None };
        let vertices = std::mem::take(shadow_vertices);
        (!vertices.is_empty()).then(|| js_sys::Uint8Array::from(&vertices[..]))
    }

    /// Their indices, `u32` counted from the tile's first shadow vertex, in a
    /// fresh JS buffer: `undefined` with no shadow vertices.
    #[wasm_bindgen(js_name = takeShadowIndices)]
    pub fn take_shadow_indices(&mut self) -> Option<js_sys::Uint8Array> {
        let Blocks::Compact { shadow_indices, .. } = &mut self.blocks else { return None };
        let indices = std::mem::take(shadow_indices);
        (!indices.is_empty()).then(|| js_sys::Uint8Array::new(&js_sys::Uint32Array::from(&indices[..]).buffer()))
    }

    /// The texture array, every layer of every level in the order of the
    /// meta's levels, in a fresh JS buffer. `undefined` for a tile of version 7.
    #[wasm_bindgen(js_name = takeTexture)]
    pub fn take_texture(&mut self) -> Option<js_sys::Uint8Array> {
        let Blocks::Stored { bytes, texture, .. } = &mut self.blocks else { return None };
        Some(match std::mem::replace(texture, TextureBytes::Stored(0..0)) {
            TextureBytes::Stored(range) => js_sys::Uint8Array::from(&bytes[range]),
            TextureBytes::Decoded(pixels) => js_sys::Uint8Array::from(&pixels[..]),
        })
    }
}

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
