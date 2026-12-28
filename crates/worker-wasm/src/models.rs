// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

//! The models a building tile carries (`model_tile::building_tile`): a model
//! tile of version 7 whole, in a field of the vector tile's message. One
//! call finds its bytes in the tile's (`buildingTileModels`), which the
//! worker keeps on disk beside the prepared buildings, and another decodes
//! them into what the main thread uploads (`decodeBuildingTileModels`): one
//! mesh of 24-byte vertices and 32-bit indices counted from the tile's first
//! vertex, the shadow meshes of the models that cast their own, and a JSON
//! description of the rest.

use map_worker::model_tile::{PreparedCompactTile, prepare_compact};
use model_tile::building_tile::models_of;
use wasm_bindgen::prelude::*;

/// The model tile a building tile's bytes carry, in a fresh JS buffer:
/// `undefined` for a tile with none. Throws for bytes that are no message of
/// fields.
#[wasm_bindgen(js_name = buildingTileModels)]
pub fn building_tile_models(tile: &[u8]) -> Result<Option<js_sys::Uint8Array>, JsError> {
    let models = models_of(tile).map_err(|e| JsError::new(&e.to_string()))?;
    Ok(models.map(js_sys::Uint8Array::from))
}

/// The models of a building tile decoded and checked. A take method copies
/// its block out once.
#[wasm_bindgen]
pub struct DecodedBuildingTileModels {
    meta: String,
    vertices: Vec<u8>,
    indices: Vec<u32>,
    shadow_vertices: Vec<u8>,
    shadow_indices: Vec<u32>,
}

/// Decodes the models the building tile z/x/y carries
/// (`buildingTileModels`) and checks that they are that tile's and that
/// their geometry names nothing past its blocks. Throws with the format's
/// message for bytes that are not a readable model tile of version 7 of
/// z/x/y, which the worker answers as an unreadable tile.
#[wasm_bindgen(js_name = decodeBuildingTileModels)]
pub fn decode_building_tile_models(bytes: &[u8], z: u32, x: u32, y: u32) -> Result<DecodedBuildingTileModels, JsError> {
    let PreparedCompactTile { meta, vertices, indices, shadow_vertices, shadow_indices } = prepare_compact(bytes, z, x, y).map_err(|e| JsError::new(&e.to_string()))?;
    Ok(DecodedBuildingTileModels { meta, vertices, indices, shadow_vertices, shadow_indices })
}

#[wasm_bindgen]
impl DecodedBuildingTileModels {
    /// The tile's description as JSON: its counts, bounds, position matrix,
    /// models and the cells of the grid the models lie in the order of.
    #[wasm_bindgen(getter)]
    pub fn meta(&self) -> String {
        self.meta.clone()
    }

    /// The vertices, 24 bytes each, in a fresh JS buffer.
    #[wasm_bindgen(js_name = takeVertices)]
    pub fn take_vertices(&mut self) -> js_sys::Uint8Array {
        js_sys::Uint8Array::from(&std::mem::take(&mut self.vertices)[..])
    }

    /// The indices, a triangle list of `u32` counted from the tile's first
    /// vertex, in a fresh JS buffer.
    #[wasm_bindgen(js_name = takeIndices)]
    pub fn take_indices(&mut self) -> js_sys::Uint8Array {
        js_sys::Uint8Array::new(&js_sys::Uint32Array::from(&std::mem::take(&mut self.indices)[..]).buffer())
    }

    /// The vertices of the meshes the tile's models cast their own shadows
    /// by, eight bytes each, in a fresh JS buffer: `undefined` for a tile
    /// none of whose models casts one.
    #[wasm_bindgen(js_name = takeShadowVertices)]
    pub fn take_shadow_vertices(&mut self) -> Option<js_sys::Uint8Array> {
        let vertices = std::mem::take(&mut self.shadow_vertices);
        (!vertices.is_empty()).then(|| js_sys::Uint8Array::from(&vertices[..]))
    }

    /// Their indices, `u32` counted from the tile's first shadow vertex, in a
    /// fresh JS buffer: `undefined` with no shadow vertices.
    #[wasm_bindgen(js_name = takeShadowIndices)]
    pub fn take_shadow_indices(&mut self) -> Option<js_sys::Uint8Array> {
        let indices = std::mem::take(&mut self.shadow_indices);
        (!indices.is_empty()).then(|| js_sys::Uint8Array::new(&js_sys::Uint32Array::from(&indices[..]).buffer()))
    }
}
