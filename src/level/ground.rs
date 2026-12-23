//! What the ground is made of, cell by cell, and what's around it: read from the level's own
//! surfaces when it is built, for footsteps that feel different on grass, dirt, stone or wood,
//! for tall grass brushing past, and for the sounds of nearby water, fire and trees (see
//! `dualsense`).
//!
//! A glTF level is read by material name: a cell's ground is the material of the highest
//! near-flat surface over it, just at or above its floor (so a dirt path laid over grass wins).
//! Tall grass, tree crowns, water and fire are found by their materials too, so new levels need
//! no extra data as long as their materials are named sensibly (see [`classify`]); tree crowns
//! are found by their leaf or pine materials, or by a node named `*crown*`.

use bevy::{
    gltf::{Gltf, GltfMaterial, GltfMesh, GltfNode},
    math::Affine3A,
    mesh::VertexAttributeValues,
    platform::collections::{HashMap, HashSet},
    prelude::*,
};

use super::walk_grid::WalkGrid;

/// What the player is standing on.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Ground {
    #[default]
    Grass,
    Dirt,
    Stone,
    Wood,
    /// Rugs and mats.
    Cloth,
    Water,
}

/// What a surface material's name says it is, if anything.
pub fn classify(material: &str) -> Option<Ground> {
    let name = material.to_ascii_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| name.contains(w));
    if has(&["water", "river", "pond", "lake"]) {
        Some(Ground::Water)
    } else if has(&["rug", "carpet", "mat", "blanket", "linen", "straw"]) {
        Some(Ground::Cloth)
    } else if has(&["plank", "wood", "deck", "bridge", "crate"]) {
        Some(Ground::Wood)
    } else if has(&[
        "stone", "rock", "brick", "cobble", "tile", "plaza", "slab", "pave", "marble", "castle",
    ]) {
        Some(Ground::Stone)
    } else if has(&["dirt", "path", "mud", "soil", "sand", "gravel"]) {
        Some(Ground::Dirt)
    } else if has(&["grass", "meadow", "moss", "forest_floor", "lawn"]) {
        Some(Ground::Grass)
    } else {
        None
    }
}

/// Per-cell ground, tall grass and tree cover, plus where water and fires are.
#[derive(Resource, Clone, Debug)]
pub struct GroundMap {
    min: IVec2,
    size: IVec2,
    ground: Vec<Ground>,
    /// How thick the tall grass is (0..1).
    grass: Vec<f32>,
    /// How much tree crown is overhead (0..1).
    canopy: Vec<f32>,
    /// Centres of water cells, and fires (flames, hearths), on the ground plane.
    pub water: Vec<Vec2>,
    pub fires: Vec<Vec2>,
}

impl GroundMap {
    /// All grass, no grass tufts, trees, water or fire.
    pub fn new(min: IVec2, size: IVec2) -> Self {
        let cells = (size.x.max(0) * size.y.max(0)) as usize;
        Self {
            min,
            size,
            ground: vec![Ground::Grass; cells],
            grass: vec![0.0; cells],
            canopy: vec![0.0; cells],
            water: Vec::new(),
            fires: Vec::new(),
        }
    }

    fn index(&self, cell: IVec2) -> Option<usize> {
        let local = cell - self.min;
        (local.x >= 0 && local.y >= 0 && local.x < self.size.x && local.y < self.size.y)
            .then(|| (local.y * self.size.x + local.x) as usize)
    }

    pub fn ground_at(&self, cell: IVec2) -> Ground {
        self.index(cell).map_or(Ground::Grass, |i| self.ground[i])
    }

    pub fn set_ground(&mut self, cell: IVec2, ground: Ground) {
        if let Some(i) = self.index(cell) {
            self.ground[i] = ground;
        }
    }

    /// Tall grass around a point: the cell's own, blended a little with its neighbours'.
    pub fn grass_at(&self, pos: Vec2) -> f32 {
        self.blurred(&self.grass, pos)
    }

    /// Tree crowns overhead around a point.
    pub fn canopy_at(&self, pos: Vec2) -> f32 {
        self.blurred(&self.canopy, pos)
    }

    pub fn add_canopy(&mut self, cell: IVec2, amount: f32) {
        if let Some(i) = self.index(cell) {
            self.canopy[i] = (self.canopy[i] + amount).min(1.0);
        }
    }

    fn blurred(&self, layer: &[f32], pos: Vec2) -> f32 {
        let center = WalkGrid::cell_at(pos);
        let mut sum = 0.0;
        let mut weight = 0.0;
        for dz in -1..=1 {
            for dx in -1..=1 {
                let w = if dx == 0 && dz == 0 { 2.0 } else { 0.5 };
                weight += w;
                sum += w * self.index(center + IVec2::new(dx, dz)).map_or(0.0, |i| layer[i]);
            }
        }
        sum / weight
    }

    /// Distance (cells) to the nearest water, if there is any.
    pub fn water_distance(&self, pos: Vec2) -> Option<f32> {
        self.water.iter().map(|w| w.distance(pos)).reduce(f32::min)
    }

    /// Distance (cells) to the nearest fire, if there is any.
    pub fn fire_distance(&self, pos: Vec2) -> Option<f32> {
        self.fires.iter().map(|f| f.distance(pos)).reduce(f32::min)
    }
}

/// A primitive of a glTF level: its world transform, mesh, material name and node name.
fn for_each_primitive(
    gltf: &Gltf,
    nodes: &Assets<GltfNode>,
    gltf_meshes: &Assets<GltfMesh>,
    meshes: &Assets<Mesh>,
    mut visit: impl FnMut(Affine3A, &Mesh, &str, &str),
) {
    let names: HashMap<AssetId<GltfMaterial>, &str> = gltf
        .named_materials
        .iter()
        .map(|(name, handle)| (handle.id(), name.as_ref()))
        .collect();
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
        if !node.name.starts_with(super::bake::COLLISION_PREFIX)
            && let Some(mesh) = node.mesh.as_ref().and_then(|m| gltf_meshes.get(m))
        {
            for primitive in &mesh.primitives {
                let material = primitive
                    .material
                    .as_ref()
                    .and_then(|m| names.get(&m.id()))
                    .copied()
                    .unwrap_or("");
                if let Some(mesh) = meshes.get(&primitive.mesh) {
                    visit(world, mesh, material, &node.name);
                }
            }
        }
        stack.extend(node.children.iter().map(|c| (c.clone(), world)));
    }
}

fn triangles(world: Affine3A, mesh: &Mesh) -> Vec<[Vec3; 3]> {
    let Some(VertexAttributeValues::Float32x3(positions)) = mesh.attribute(Mesh::ATTRIBUTE_POSITION) else {
        return Vec::new();
    };
    let points: Vec<Vec3> = positions
        .iter()
        .map(|&p| world.transform_point3(Vec3::from(p)))
        .collect();
    let indices: Vec<usize> = match mesh.indices() {
        Some(indices) => indices.iter().collect(),
        None => (0..points.len()).collect(),
    };
    indices
        .as_chunks::<3>()
        .0
        .iter()
        .map(|t| [points[t[0]], points[t[1]], points[t[2]]])
        .collect()
}

/// How far above a cell's floor a surface still counts as its ground (paths and rugs sit a little
/// above the grass or planks under them), and how far below.
const SURFACE_ABOVE: f32 = 0.6;
const SURFACE_BELOW: f32 = 0.35;

/// Reads a glTF level's ground, grass, trees, water and fires into a map over `grid`'s cells
/// (bake the grid's heights first).
pub fn bake_gltf(
    gltf: &Gltf,
    nodes: &Assets<GltfNode>,
    gltf_meshes: &Assets<GltfMesh>,
    meshes: &Assets<Mesh>,
    grid: &WalkGrid,
) -> GroundMap {
    let mut map = GroundMap::new(grid.min(), grid.size());
    // Flat surfaces with a ground material, bucketed by the cells they cover.
    let mut surfaces: Vec<([Vec3; 3], Ground)> = Vec::new();
    let mut grass_counts: HashMap<IVec2, f32> = HashMap::default();
    let mut canopy_counts: HashMap<IVec2, f32> = HashMap::default();
    let mut fire_points: Vec<Vec2> = Vec::new();
    for_each_primitive(gltf, nodes, gltf_meshes, meshes, |world, mesh, material, node| {
        let lower = material.to_ascii_lowercase();
        let tris = triangles(world, mesh);
        if lower.contains("grass_tall") || lower.contains("grass_short") {
            // Grass tufts: each blade's triangles count towards its cell.
            let weight = if lower.contains("tall") { 1.0 } else { 0.35 };
            for t in &tris {
                let c = (t[0] + t[1] + t[2]) / 3.0;
                *grass_counts.entry(WalkGrid::cell_at(c.xz())).or_default() += weight;
            }
            return;
        }
        let crown = ["leaf", "leaves", "pine", "needle", "canopy"]
            .iter()
            .any(|w| lower.contains(w))
            || node.contains("crown")
            || node.contains("canopy");
        if crown {
            for t in &tris {
                let c = (t[0] + t[1] + t[2]) / 3.0;
                *canopy_counts.entry(WalkGrid::cell_at(c.xz())).or_default() += 1.0;
            }
            return;
        }
        if lower.contains("fire") || lower.contains("flame") {
            fire_points.extend(tris.iter().map(|t| ((t[0] + t[1] + t[2]) / 3.0).xz()));
            return;
        }
        let Some(ground) = classify(&lower) else {
            return;
        };
        for t in tris {
            let normal = (t[1] - t[0]).cross(t[2] - t[0]).normalize_or_zero();
            if normal.y.abs() > 0.6 {
                surfaces.push((t, ground));
            }
        }
    });

    // Each cell takes the highest surface over its centre that is near its floor.
    let (min, size) = (grid.min(), grid.size());
    let mut buckets: Vec<Vec<usize>> = vec![Vec::new(); (size.x.max(0) * size.y.max(0)) as usize];
    for (i, (tri, _)) in surfaces.iter().enumerate() {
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
            let floor = grid.cell_height(cell);
            let center = cell.as_vec2() + Vec2::splat(0.5);
            let top = buckets[(z * size.x + x) as usize]
                .iter()
                .filter_map(|&i| height_on(&surfaces[i].0, center).map(|h| (h, surfaces[i].1)))
                .filter(|(h, ground)| {
                    *h <= floor + SURFACE_ABOVE && (*h >= floor - SURFACE_BELOW || *ground == Ground::Water)
                })
                .max_by(|a, b| a.0.total_cmp(&b.0));
            if let Some((_, ground)) = top {
                map.set_ground(cell, ground);
                if ground == Ground::Water {
                    map.water.push(center);
                }
            }
        }
    }

    // Grass and crowns: scaled so the thickest tenth of the cells reads as full.
    let normalize = |counts: &HashMap<IVec2, f32>, layer: &mut Vec<f32>| {
        let mut values: Vec<f32> = counts.values().copied().collect();
        values.sort_by(f32::total_cmp);
        let full = values.get(values.len() * 9 / 10).copied().unwrap_or(1.0).max(1.0);
        for (cell, count) in counts {
            let local = *cell - min;
            if local.x >= 0 && local.y >= 0 && local.x < size.x && local.y < size.y {
                layer[(local.y * size.x + local.x) as usize] = (count / full).min(1.0);
            }
        }
    };
    normalize(&grass_counts, &mut map.grass);
    normalize(&canopy_counts, &mut map.canopy);

    // Fires: one point per flame cluster.
    for point in fire_points {
        if map.fires.iter().all(|f| f.distance(point) > 1.5) {
            map.fires.push(point);
        }
    }
    let counts = map.ground.iter().fold(HashMap::<Ground, usize>::default(), |mut m, g| {
        *m.entry(*g).or_default() += 1;
        m
    });
    info!(
        "Ground: {counts:?}; {} grassy cells, {} under trees, {} fires",
        map.grass.iter().filter(|g| **g > 0.2).count(),
        map.canopy.iter().filter(|c| **c > 0.2).count(),
        map.fires.len()
    );
    map
}

/// The height where a vertical line through `point` meets a triangle, if it does.
fn height_on(tri: &[Vec3; 3], point: Vec2) -> Option<f32> {
    let [a, b, c] = tri.map(|p| p.xz());
    let denom = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
    if denom.abs() < 1e-9 {
        return None;
    }
    let wa = ((b.y - c.y) * (point.x - c.x) + (c.x - b.x) * (point.y - c.y)) / denom;
    let wb = ((c.y - a.y) * (point.x - c.x) + (a.x - c.x) * (point.y - c.y)) / denom;
    let wc = 1.0 - wa - wb;
    const EDGE: f32 = -1e-4;
    (wa >= EDGE && wb >= EDGE && wc >= EDGE).then(|| wa * tri[0].y + wb * tri[1].y + wc * tri[2].y)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn material_names_say_what_the_ground_is() {
        assert_eq!(classify("dirt"), Some(Ground::Dirt));
        assert_eq!(classify("planks"), Some(Ground::Wood));
        assert_eq!(classify("castle_stone"), Some(Ground::Stone));
        assert_eq!(classify("outer_grass"), Some(Ground::Grass));
        assert_eq!(classify("forest_floor"), Some(Ground::Grass));
        assert_eq!(classify("rug"), Some(Ground::Cloth));
        assert_eq!(classify("water"), Some(Ground::Water));
        assert_eq!(classify("roof_tiles"), Some(Ground::Stone));
        assert_eq!(classify("window_glass"), None);
    }

    #[test]
    fn the_map_answers_by_cell_and_blends_its_layers() {
        let mut map = GroundMap::new(IVec2::new(-2, -2), IVec2::new(4, 4));
        map.set_ground(IVec2::new(0, 0), Ground::Wood);
        assert_eq!(map.ground_at(IVec2::new(0, 0)), Ground::Wood);
        assert_eq!(map.ground_at(IVec2::new(9, 9)), Ground::Grass, "off the map");
        map.add_canopy(IVec2::new(0, 0), 1.0);
        let here = map.canopy_at(Vec2::new(0.5, 0.5));
        let beside = map.canopy_at(Vec2::new(1.5, 0.5));
        assert!(here > beside && beside > 0.0, "{here} {beside}");
        map.water.push(Vec2::new(3.0, 4.0));
        assert_eq!(map.water_distance(Vec2::ZERO), Some(5.0));
        assert_eq!(map.fire_distance(Vec2::ZERO), None);
    }
}
