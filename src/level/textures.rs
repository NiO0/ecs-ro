//! Small pictures made in code. (The levels' own textures are files, see tools/levels.)

use bevy::{
    asset::RenderAssetUsages,
    prelude::*,
    render::render_resource::{Extent3d, TextureDimension, TextureFormat},
};

fn smoothstep(t: f32) -> f32 {
    t * t * (3.0 - 2.0 * t)
}

/// White disc with a solid core and a short soft edge in alpha, e.g. for blob shadows.
pub fn radial_gradient(size: u32) -> Image {
    let center = (size as f32 - 1.0) / 2.0;
    let data = (0..size * size)
        .flat_map(|i| {
            let offset = Vec2::new((i % size) as f32 - center, (i / size) as f32 - center);
            let edge = 1.0 - offset.length() / (center + 0.5);
            let a = smoothstep((edge / 0.4).clamp(0.0, 1.0));
            [255, 255, 255, (a * 255.0) as u8]
        })
        .collect();
    Image::new(
        Extent3d {
            width: size,
            height: size,
            depth_or_array_layers: 1,
        },
        TextureDimension::D2,
        data,
        TextureFormat::Rgba8UnormSrgb,
        RenderAssetUsages::RENDER_WORLD,
    )
}
