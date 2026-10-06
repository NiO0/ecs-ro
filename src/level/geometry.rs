//! Mesh helpers for placeholder level geometry.

use bevy::{mesh::VertexAttributeValues, prelude::*};

/// Replaces a mesh's UVs with planar world-space UVs, choosing the projection plane per vertex
/// from its dominant normal axis. Textures then keep a constant texel density on any box size
/// and line up across neighbouring meshes. `origin` is the mesh's world position.
pub fn with_world_uvs(mut mesh: Mesh, origin: Vec3, units_per_tile: f32) -> Mesh {
    let (
        Some(VertexAttributeValues::Float32x3(positions)),
        Some(VertexAttributeValues::Float32x3(normals)),
    ) = (
        mesh.attribute(Mesh::ATTRIBUTE_POSITION),
        mesh.attribute(Mesh::ATTRIBUTE_NORMAL),
    )
    else {
        return mesh;
    };

    let uvs: Vec<[f32; 2]> = positions
        .iter()
        .zip(normals)
        .map(|(p, n)| {
            let p = Vec3::from(*p) + origin;
            let n = Vec3::from(*n).abs();
            let uv = if n.y >= n.x && n.y >= n.z {
                Vec2::new(p.x, p.z)
            } else if n.x >= n.z {
                Vec2::new(p.z, -p.y)
            } else {
                Vec2::new(p.x, -p.y)
            };
            (uv / units_per_tile).to_array()
        })
        .collect();

    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh
}

/// Faceted low-poly look: no shared vertices, one normal per triangle.
pub fn flat_shaded(mut mesh: Mesh) -> Mesh {
    mesh.duplicate_vertices();
    mesh.compute_flat_normals();
    mesh
}
