// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

//! The binding of which trees stand where (`map_frame::trees`). A kind
//! crosses as its number (`TreeKind`), and the share of a tile's trees as
//! the shader takes it: 0 for all of them, else one more than the side. The
//! TypeScript side is packages/immersive-map/src/tile/trees/tree-zones.ts.

use map_frame::trees;
use wasm_bindgen::prelude::*;

/// The zone table, read once.
#[wasm_bindgen]
pub struct TreeZones {
    inner: trees::TreeZones,
}

#[wasm_bindgen]
impl TreeZones {
    /// Reads `tree_zones.imtz`, none when the bytes are not a whole table.
    pub fn read(bytes: &[u8]) -> Option<TreeZones> {
        trees::TreeZones::read(bytes).map(|inner| TreeZones { inner })
    }

    /// The kinds a tile's trees are of, a kind and its share each.
    pub fn stands(&self, z: i32, x: i32, y: i32) -> Vec<u32> {
        self.inner
            .kinds(z, x, y)
            .iter()
            .flat_map(|&(kind, share)| {
                let share = match share {
                    trees::TreeShare::All => 0,
                    trees::TreeShare::Side(side) => 1 + side,
                };
                [kind as u32, share]
            })
            .collect()
    }
}

/// The numbers of the trees' pictures (`map_frame::tree_pictures`): the side
/// of a sprite's picture, its layers, and the width and the height of the
/// shadow's.
#[wasm_bindgen(js_name = treePictureSizes)]
pub fn tree_picture_sizes() -> Vec<u32> {
    use map_frame::tree_pictures::{LAYER_COUNT, SHADOW_HEIGHT, SHADOW_WIDTH, SIDE};
    vec![SIDE, LAYER_COUNT, SHADOW_WIDTH, SHADOW_HEIGHT]
}

/// A kind's brush (`map_frame::tree_brush::TreeBrush`): the strokes its
/// crown is painted with, one channel with its mip levels, read from the
/// package's KTX file. The TypeScript side uploads its texels
/// (packages/immersive-map/src/tile/trees/tree-model-store.ts) and hands it
/// to the pictures.
#[wasm_bindgen]
pub struct TreeBrush {
    inner: map_frame::tree_brush::TreeBrush,
}

#[wasm_bindgen]
impl TreeBrush {
    /// Reads a KTX 1 file of one channel, none for anything else.
    pub fn read(bytes: &[u8]) -> Option<TreeBrush> {
        map_frame::tree_brush::TreeBrush::read(bytes).map(|inner| TreeBrush { inner })
    }

    /// A brush of one texel that paints nothing, for a kind whose own is missing.
    pub fn plain() -> TreeBrush {
        TreeBrush { inner: map_frame::tree_brush::TreeBrush::plain() }
    }

    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 {
        self.inner.width()
    }

    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 {
        self.inner.height()
    }

    /// Every level one after another, the widest first, a byte a texel.
    pub fn texels(&self) -> Vec<u8> {
        self.inner.texels()
    }
}

/// A tree model as its pictures are drawn from it
/// (`map_frame::tree_pictures::TreeModelPictures`). The TypeScript side is
/// packages/immersive-map/src/tile/trees/tree-pictures.ts.
#[wasm_bindgen]
pub struct TreeModelPictures {
    inner: map_frame::tree_pictures::TreeModelPictures,
}

#[wasm_bindgen]
impl TreeModelPictures {
    /// Reads the near level of the model file `bytes` by its tables'
    /// numbers, none when the level lies outside the file.
    pub fn read(bytes: &[u8], vertex_offset: u32, vertex_count: u32, index_offset: u32, index_count: u32, radius_metres: f32, height_metres: f32) -> Option<TreeModelPictures> {
        map_frame::tree_pictures::TreeModelPictures::new(bytes, vertex_offset, vertex_count, index_offset, index_count, radius_metres, height_metres).map(|inner| TreeModelPictures { inner })
    }

    /// The sprite's two textures, each with its mip levels: the normals
    /// (RGBA), then the shading (RG), the crown painted with `brush`.
    pub fn sprites(&self, brush: &TreeBrush) -> Vec<u8> {
        let pictures = self.inner.sprite_pictures(Some(&brush.inner));
        let mut bytes = pictures.normals;
        bytes.extend_from_slice(&pictures.shading);
        bytes
    }

    /// The shadow's picture under a light, one byte a texel, with its mip levels.
    pub fn shadow(&self, light_x: f32, light_y: f32, light_z: f32) -> Vec<u8> {
        self.inner.shadow_picture(&self.inner.shadow_shape([light_x, light_y, light_z]))
    }

    /// The kind's uniform (trees.wgsl `TreeKind`) under a light.
    pub fn uniform(&self, light_x: f32, light_y: f32, light_z: f32) -> Vec<f32> {
        self.inner.uniform_floats(&self.inner.shadow_shape([light_x, light_y, light_z])).to_vec()
    }
}

/// How many times its distance from the eye a tree's height must be for the
/// tree to stand a share of the view's height (`tree_detail::detail_ratio`).
#[wasm_bindgen(js_name = treeDetailRatio)]
pub fn tree_detail_ratio(sprite_screen_height: f64, vertical_scale: f64) -> f32 {
    map_frame::tree_detail::detail_ratio(sprite_screen_height, vertical_scale)
}

/// The eye on the grid the split is made at (`tree_detail::stepped_eye`).
#[wasm_bindgen(js_name = treeSteppedEye)]
pub fn tree_stepped_eye(x: f32, y: f32, z: f32) -> Vec<f32> {
    map_frame::tree_detail::stepped_eye([x, y, z]).to_vec()
}

/// The least and the greatest height among a tile's tree instances.
#[wasm_bindgen(js_name = treeHeights)]
pub fn tree_heights(instances: &[u8]) -> Vec<f32> {
    let (least, greatest) = map_frame::tree_detail::heights(instances);
    vec![least, greatest]
}

/// Which side a tile's trees fall on by their heights: 0 every tree a
/// model, 1 every tree a sprite, 2 both.
#[wasm_bindgen(js_name = treeSide)]
pub fn tree_side(lowest: f32, tallest: f32, eye_x: f32, eye_y: f32, eye_z: f32, ratio: f32) -> u32 {
    match map_frame::tree_detail::side((lowest, tallest), [eye_x, eye_y, eye_z], ratio) {
        map_frame::tree_detail::TreeSide::Near => 0,
        map_frame::tree_detail::TreeSide::Far => 1,
        map_frame::tree_detail::TreeSide::Both => 2,
    }
}

/// A tile's trees split by their detail (`tree_detail::split`).
#[wasm_bindgen]
pub struct TreeSplit {
    bytes: Vec<u8>,
    near: u32,
}

#[wasm_bindgen]
impl TreeSplit {
    /// The trees of `ranges` (pairs of a start and an end, in trees) of
    /// `instances`, the near ones first.
    pub fn of(instances: &[u8], ranges: &[u32], eye_x: f32, eye_y: f32, eye_z: f32, ratio: f32) -> TreeSplit {
        let ranges: Vec<(u32, u32)> = ranges.as_chunks::<2>().0.iter().map(|&[start, end]| (start, end)).collect();
        let (bytes, near) = map_frame::tree_detail::split(instances, &ranges, [eye_x, eye_y, eye_z], ratio);
        TreeSplit { bytes, near }
    }

    /// How many of the trees are near.
    #[wasm_bindgen(getter)]
    pub fn near(&self) -> u32 {
        self.near
    }

    /// The instances, the near ones first and the far ones after.
    pub fn instances(&self) -> Vec<u8> {
        self.bytes.clone()
    }
}
