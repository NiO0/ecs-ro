//! Turns a level's geometry into its walk grid: floor heights from `floor_*` meshes, blocked
//! cells from `col_*` boxes (any rotation) or a painted walkmap.

use bevy::{
    gltf::{Gltf, GltfMesh, GltfNode},
    math::Affine3A,
    mesh::VertexAttributeValues,
    platform::collections::HashSet,
    prelude::*,
};

use super::def::Walkmap;
use super::walk_grid::WalkGrid;

/// Objects whose name starts with this are collision only: baked into the grid, hidden in game.
pub const COLLISION_PREFIX: &str = "col_";
/// Meshes whose name starts with this are walkable surfaces (ground, ramps, stairs, decks): the
/// highest one under each cell corner sets the floor height there.
pub const FLOOR_PREFIX: &str = "floor_";
/// A `col_` box blocks a cell when it overlaps this height band above the cell's floor (so a
/// collider at ground level doesn't block a walkway passing above it).
const BLOCK_BAND: (f32, f32) = (0.1, 1.8);
/// Corner heights are sampled this far inside each cell, so a cell at a cliff's foot reads the
/// ground, not the cliff top.
const CORNER_INSET: f32 = 0.05;

/// A collision box: the mesh's local bounds and where the object sits in the level.
#[derive(Debug, Clone, Copy)]
pub struct ColBox {
    pub world: Affine3A,
    pub min: Vec3,
    pub max: Vec3,
}

/// Every `col_*` object in a loaded glTF, with its world transform (parents included).
pub fn collision_boxes(
    gltf: &Gltf,
    nodes: &Assets<GltfNode>,
    gltf_meshes: &Assets<GltfMesh>,
    meshes: &Assets<Mesh>,
) -> Vec<ColBox> {
    let mut boxes = Vec::new();
    for_each_mesh(gltf, nodes, gltf_meshes, meshes, COLLISION_PREFIX, |world, mesh| {
        if let Some((min, max)) = local_bounds(mesh) {
            boxes.push(ColBox { world, min, max });
        }
    });
    boxes
}

/// Every triangle of the `floor_*` meshes in a loaded glTF, in world space.
pub fn floor_triangles(
    gltf: &Gltf,
    nodes: &Assets<GltfNode>,
    gltf_meshes: &Assets<GltfMesh>,
    meshes: &Assets<Mesh>,
) -> Vec<[Vec3; 3]> {
    let mut triangles = Vec::new();
    for_each_mesh(gltf, nodes, gltf_meshes, meshes, FLOOR_PREFIX, |world, mesh| {
        let Some(VertexAttributeValues::Float32x3(positions)) = mesh.attribute(Mesh::ATTRIBUTE_POSITION) else {
            return;
        };
        let points: Vec<Vec3> = positions
            .iter()
            .map(|&p| world.transform_point3(Vec3::from(p)))
            .collect();
        let indices: Vec<usize> = match mesh.indices() {
            Some(indices) => indices.iter().collect(),
            None => (0..points.len()).collect(),
        };
        for tri in indices.as_chunks::<3>().0 {
            triangles.push([points[tri[0]], points[tri[1]], points[tri[2]]]);
        }
    });
    triangles
}

/// Calls `visit` with the world transform and mesh of every primitive of the nodes whose name
/// starts with `prefix`.
fn for_each_mesh(
    gltf: &Gltf,
    nodes: &Assets<GltfNode>,
    gltf_meshes: &Assets<GltfMesh>,
    meshes: &Assets<Mesh>,
    prefix: &str,
    mut visit: impl FnMut(Affine3A, &Mesh),
) {
    // Scene roots are the nodes nobody lists as a child.
    let children: HashSet<AssetId<GltfNode>> = gltf
        .nodes
        .iter()
        .filter_map(|n| nodes.get(n))
        .flat_map(|n| n.children.iter().map(|c| c.id()))
        .collect();
    let mut stack: Vec<(Handle<GltfNode>, Affine3A)> = gltf
        .nodes
        .iter()
        .filter(|n| !children.contains(&n.id()))
        .map(|n| (n.clone(), Affine3A::IDENTITY))
        .collect();
    while let Some((handle, parent)) = stack.pop() {
        let Some(node) = nodes.get(&handle) else {
            continue;
        };
        let world = parent * node.transform.compute_affine();
        if node.name.starts_with(prefix)
            && let Some(mesh) = node.mesh.as_ref().and_then(|m| gltf_meshes.get(m))
        {
            for primitive in &mesh.primitives {
                if let Some(mesh) = meshes.get(&primitive.mesh) {
                    visit(world, mesh);
                }
            }
        }
        stack.extend(node.children.iter().map(|c| (c.clone(), world)));
    }
}

/// Sets every cell's corner heights to the highest floor triangle above it (cells with no floor
/// under them stay at 0).
pub fn bake_heights(grid: &mut WalkGrid, triangles: &[[Vec3; 3]]) {
    let (min, size) = (grid.min(), grid.size());
    // Bucket triangles by the cells their footprint covers, so each corner tests only a few.
    let mut buckets: Vec<Vec<usize>> = vec![Vec::new(); (size.x * size.y) as usize];
    for (i, tri) in triangles.iter().enumerate() {
        let lo = tri
            .iter()
            .map(|p| p.xz())
            .reduce(Vec2::min)
            .unwrap_or_default()
            .floor()
            .as_ivec2();
        let hi = tri
            .iter()
            .map(|p| p.xz())
            .reduce(Vec2::max)
            .unwrap_or_default()
            .floor()
            .as_ivec2();
        for z in lo.y.max(min.y)..=hi.y.min(min.y + size.y - 1) {
            for x in lo.x.max(min.x)..=hi.x.min(min.x + size.x - 1) {
                buckets[((z - min.y) * size.x + (x - min.x)) as usize].push(i);
            }
        }
    }
    for z in 0..size.y {
        for x in 0..size.x {
            let cell = min + IVec2::new(x, z);
            let bucket = &buckets[(z * size.x + x) as usize];
            if bucket.is_empty() {
                continue;
            }
            let corners = super::walk_grid::CORNERS.map(|corner| {
                // Just inside the cell from this corner.
                let inset = Vec2::splat(CORNER_INSET) + corner.as_vec2() * (1.0 - 2.0 * CORNER_INSET);
                let point = cell.as_vec2() + inset;
                bucket
                    .iter()
                    .filter_map(|&i| height_on_triangle(&triangles[i], point))
                    .reduce(f32::max)
                    .unwrap_or(0.0)
            });
            grid.set_heights(cell, corners);
        }
    }
}

/// The height where a vertical line through `point` (x, z) crosses a triangle, if it does.
fn height_on_triangle(tri: &[Vec3; 3], point: Vec2) -> Option<f32> {
    let [a, b, c] = tri.map(|p| p.xz());
    let denom = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
    if denom.abs() < 1e-9 {
        return None; // vertical (a wall face)
    }
    let wa = ((b.y - c.y) * (point.x - c.x) + (c.x - b.x) * (point.y - c.y)) / denom;
    let wb = ((c.y - a.y) * (point.x - c.x) + (a.x - c.x) * (point.y - c.y)) / denom;
    let wc = 1.0 - wa - wb;
    const EDGE: f32 = -1e-4;
    (wa >= EDGE && wb >= EDGE && wc >= EDGE).then(|| wa * tri[0].y + wb * tri[1].y + wc * tri[2].y)
}

/// The mesh's bounding box in its own space.
fn local_bounds(mesh: &Mesh) -> Option<(Vec3, Vec3)> {
    let Some(VertexAttributeValues::Float32x3(positions)) = mesh.attribute(Mesh::ATTRIBUTE_POSITION) else {
        return None;
    };
    let points = positions.iter().map(|&p| Vec3::from(p));
    let min = points.clone().reduce(Vec3::min)?;
    let max = points.reduce(Vec3::max)?;
    Some((min, max))
}

/// Blocks every cell whose centre lies inside a box seen from above, if the box also reaches
/// into the space just above that cell's floor (bake heights first).
pub fn bake_boxes(grid: &mut WalkGrid, boxes: &[ColBox]) {
    for b in boxes {
        let inverse = b.world.inverse();
        let local_center = (b.min + b.max) / 2.0;
        let height = b.world.transform_point3(local_center).y;
        let box_corners = [
            Vec3::new(b.min.x, b.min.y, b.min.z),
            Vec3::new(b.max.x, b.max.y, b.max.z),
            Vec3::new(b.max.x, b.min.y, b.min.z),
            Vec3::new(b.min.x, b.max.y, b.max.z),
        ]
        .map(|c| b.world.transform_point3(c).y);
        let (bottom, top) = (
            box_corners.iter().copied().fold(f32::INFINITY, f32::min),
            box_corners.iter().copied().fold(f32::NEG_INFINITY, f32::max),
        );
        // Only look at cells under the box's footprint.
        let corners = [
            Vec3::new(b.min.x, b.min.y, b.min.z),
            Vec3::new(b.max.x, b.min.y, b.min.z),
            Vec3::new(b.min.x, b.max.y, b.min.z),
            Vec3::new(b.min.x, b.min.y, b.max.z),
            Vec3::new(b.max.x, b.max.y, b.min.z),
            Vec3::new(b.max.x, b.min.y, b.max.z),
            Vec3::new(b.min.x, b.max.y, b.max.z),
            Vec3::new(b.max.x, b.max.y, b.max.z),
        ]
        .map(|c| b.world.transform_point3(c).xz());
        let lo = corners
            .iter()
            .copied()
            .reduce(Vec2::min)
            .unwrap_or_default()
            .floor()
            .as_ivec2();
        let hi = corners
            .iter()
            .copied()
            .reduce(Vec2::max)
            .unwrap_or_default()
            .ceil()
            .as_ivec2();
        for z in lo.y..hi.y {
            for x in lo.x..hi.x {
                let center = Vec3::new(x as f32 + 0.5, height, z as f32 + 0.5);
                let local = inverse.transform_point3(center);
                let inside = local.x >= b.min.x && local.x <= b.max.x && local.z >= b.min.z && local.z <= b.max.z;
                let floor = grid.cell_height(IVec2::new(x, z));
                let reaches = bottom < floor + BLOCK_BAND.1 && top > floor + BLOCK_BAND.0;
                if inside && reaches {
                    grid.block(IVec2::new(x, z));
                }
            }
        }
    }
}

/// Blocks the cells painted dark in a walkmap (pixel (0, 0) is the grid's north-west cell).
pub fn bake_walkmap(grid: &mut WalkGrid, walkmap: &Walkmap) {
    for y in 0..walkmap.size.y {
        for x in 0..walkmap.size.x {
            if walkmap.blocked[(y * walkmap.size.x + x) as usize] {
                grid.block(grid.min() + IVec2::new(x, y));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::FRAC_PI_4;

    fn unit_box(world: Affine3A) -> ColBox {
        ColBox {
            world,
            min: Vec3::splat(-0.5),
            max: Vec3::splat(0.5),
        }
    }

    #[test]
    fn boxes_block_the_cells_under_them() {
        let mut grid = WalkGrid::new(IVec2::splat(-10), IVec2::splat(20));
        // A 3×1 wall covering cells x = 2..5, z = 0, standing on the ground.
        let wall = Affine3A::from_scale_rotation_translation(
            Vec3::new(3.0, 2.0, 1.0),
            Quat::IDENTITY,
            Vec3::new(3.5, 1.0, 0.5),
        );
        bake_boxes(&mut grid, &[unit_box(wall)]);
        assert!((2..5).all(|x| !grid.is_walkable(IVec2::new(x, 0))));
        assert!(grid.is_walkable(IVec2::new(1, 0)) && grid.is_walkable(IVec2::new(5, 0)));
        assert!(grid.is_walkable(IVec2::new(3, 1)) && grid.is_walkable(IVec2::new(3, -1)));
    }

    #[test]
    fn rotated_boxes_block_a_diagonal() {
        let mut grid = WalkGrid::new(IVec2::splat(-10), IVec2::splat(20));
        // A 6×1 hedge turned 45°, centred on cell (0, 0)'s centre.
        let hedge = Affine3A::from_scale_rotation_translation(
            Vec3::new(6.0, 1.0, 1.0),
            Quat::from_rotation_y(FRAC_PI_4),
            Vec3::new(0.5, 0.5, 0.5),
        );
        bake_boxes(&mut grid, &[unit_box(hedge)]);
        // Along the diagonal x = -z.
        assert!((-2..=2).all(|i| !grid.is_walkable(IVec2::new(i, -i))), "diagonal open");
        // The other diagonal stays open (except the centre).
        assert!(grid.is_walkable(IVec2::new(2, 2)) && grid.is_walkable(IVec2::new(-2, -2)));
    }

    /// A 2-unit-high, 3×3 plateau whose top covers x = 0..3, z = 0..3, as two triangles.
    fn plateau_top() -> Vec<[Vec3; 3]> {
        let (a, b, c, d) = (
            Vec3::new(0.0, 2.0, 0.0),
            Vec3::new(3.0, 2.0, 0.0),
            Vec3::new(3.0, 2.0, 3.0),
            Vec3::new(0.0, 2.0, 3.0),
        );
        vec![[a, b, c], [a, c, d]]
    }

    #[test]
    fn floors_set_heights_and_only_under_themselves() {
        let mut grid = WalkGrid::new(IVec2::splat(-5), IVec2::splat(10));
        // Ground everywhere, plateau on top.
        let ground = (
            Vec3::new(-5.0, 0.0, -5.0),
            Vec3::new(5.0, 0.0, -5.0),
            Vec3::new(5.0, 0.0, 5.0),
            Vec3::new(-5.0, 0.0, 5.0),
        );
        let mut triangles = vec![[ground.0, ground.1, ground.2], [ground.0, ground.2, ground.3]];
        triangles.extend(plateau_top());
        bake_heights(&mut grid, &triangles);
        let near = |cell: IVec2, h: f32| grid.heights(cell).iter().all(|c| (c - h).abs() < 1e-4);
        assert!(near(IVec2::new(1, 1), 2.0));
        assert!(near(IVec2::new(0, 2), 2.0), "edge cell of the plateau");
        assert!(
            near(IVec2::new(-1, 1), 0.0),
            "cell at the cliff's foot reads the ground"
        );
        assert!(near(IVec2::new(3, 3), 0.0));
        assert!(!grid.can_step(IVec2::new(-1, 1), IVec2::new(0, 1)), "cliff");
    }

    #[test]
    fn ground_colliders_do_not_block_a_walkway_above() {
        let mut grid = WalkGrid::new(IVec2::splat(-5), IVec2::splat(10));
        bake_heights(&mut grid, &plateau_top());
        // A 1-high "pond" collider covering x = -2..5, z = 1..2 at ground level.
        let pond = Affine3A::from_scale_rotation_translation(
            Vec3::new(7.0, 1.0, 1.0),
            Quat::IDENTITY,
            Vec3::new(1.5, 0.5, 1.5),
        );
        bake_boxes(&mut grid, &[unit_box(pond)]);
        assert!(!grid.is_walkable(IVec2::new(-1, 1)), "ground cell under the pond");
        assert!(!grid.is_walkable(IVec2::new(4, 1)), "ground cell under the pond");
        assert!(
            grid.is_walkable(IVec2::new(1, 1)),
            "the raised cell above it stays walkable"
        );
    }

    #[test]
    fn walkmap_blocks_dark_pixels() {
        let mut grid = WalkGrid::new(IVec2::new(-2, -1), IVec2::new(3, 2));
        let walkmap = Walkmap {
            size: IVec2::new(3, 2),
            blocked: vec![true, false, false, false, false, true],
        };
        bake_walkmap(&mut grid, &walkmap);
        assert!(!grid.is_walkable(IVec2::new(-2, -1)));
        assert!(grid.is_walkable(IVec2::new(-1, -1)));
        assert!(!grid.is_walkable(IVec2::new(0, 0)));
        assert!(grid.is_walkable(IVec2::new(-2, 0)));
    }

    #[test]
    fn walkmap_png_decodes() {
        // 2×1 PNG: black, white.
        let mut png = Vec::new();
        {
            let pixels: [u8; 6] = [0, 0, 0, 255, 255, 255];
            let mut encoder = PngWriter::new(&mut png, 2, 1);
            encoder.write_rgb(&pixels);
        }
        let map = super::super::def::decode_walkmap(&png).expect("decodes");
        assert_eq!(map.size, IVec2::new(2, 1));
        assert_eq!(map.blocked, vec![true, false]);
    }

    /// A tiny uncompressed PNG writer for the test (stored deflate blocks).
    struct PngWriter<'a> {
        out: &'a mut Vec<u8>,
        width: u32,
        height: u32,
    }

    impl<'a> PngWriter<'a> {
        fn new(out: &'a mut Vec<u8>, width: u32, height: u32) -> Self {
            Self { out, width, height }
        }

        fn write_rgb(&mut self, pixels: &[u8]) {
            self.out.extend_from_slice(b"\x89PNG\r\n\x1a\n");
            let mut ihdr = Vec::new();
            ihdr.extend_from_slice(&self.width.to_be_bytes());
            ihdr.extend_from_slice(&self.height.to_be_bytes());
            ihdr.extend_from_slice(&[8, 2, 0, 0, 0]);
            self.chunk(b"IHDR", &ihdr);
            let row = (self.width * 3) as usize;
            let mut raw = Vec::new();
            for line in pixels.chunks(row) {
                raw.push(0);
                raw.extend_from_slice(line);
            }
            // zlib stream with one stored block.
            let mut z = vec![0x78, 0x01, 0x01];
            z.extend_from_slice(&(raw.len() as u16).to_le_bytes());
            z.extend_from_slice(&(!(raw.len() as u16)).to_le_bytes());
            z.extend_from_slice(&raw);
            let (mut a, mut b) = (1u32, 0u32);
            for &byte in &raw {
                a = (a + byte as u32) % 65521;
                b = (b + a) % 65521;
            }
            z.extend_from_slice(&((b << 16) | a).to_be_bytes());
            self.chunk(b"IDAT", &z);
            self.chunk(b"IEND", &[]);
        }

        fn chunk(&mut self, kind: &[u8; 4], data: &[u8]) {
            self.out.extend_from_slice(&(data.len() as u32).to_be_bytes());
            self.out.extend_from_slice(kind);
            self.out.extend_from_slice(data);
            let crc = crc32(kind.iter().chain(data).copied());
            self.out.extend_from_slice(&crc.to_be_bytes());
        }
    }

    fn crc32(bytes: impl Iterator<Item = u8>) -> u32 {
        let mut crc = 0xffff_ffffu32;
        for byte in bytes {
            crc ^= byte as u32;
            for _ in 0..8 {
                crc = if crc & 1 != 0 {
                    (crc >> 1) ^ 0xedb8_8320
                } else {
                    crc >> 1
                };
            }
        }
        !crc
    }
}
