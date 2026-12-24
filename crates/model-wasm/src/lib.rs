// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

//! The Wasm module a model tile worker runs. It owns no IO: the worker's
//! TypeScript fetches the byte ranges this module names (`Archive`) and
//! inflates them, and this module decodes a model tile (`decodeModelTile`)
//! into what the main thread uploads, and a JSON description of the rest. A
//! tile of version 7 gives its vertices and 16-bit indices, a tile of
//! version 6 its vertex and 32-bit index blocks as stored and its texture
//! array, as stored ASTC or decoded to RGBA8 for a GPU without ASTC.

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
    Compact { vertices: Vec<u8>, indices: Vec<u16> },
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
        let PreparedCompactTile { meta, vertices, indices } = prepare_compact(&bytes, z, x, y).map_err(|e| JsError::new(&e.to_string()))?;
        return Ok(DecodedModelTile { meta, blocks: Blocks::Compact { vertices, indices } });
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
