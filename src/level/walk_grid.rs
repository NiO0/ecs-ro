//! The walk grid: which cells can be stood on and how high their floor is (like RO's GAT).
//! Movement collides a circle against blocked cells; AI pathfinding searches the same grid.
//!
//! Each cell's floor has its own four corner heights, so neighbours can be continuous (a ramp)
//! or not (a cliff). A step to a neighbouring cell is allowed only when the heights where the two
//! cells meet differ by at most `max_step`: ramps and stairs are walkable, cliffs block.

use bevy::{ecs::system::SystemParam, prelude::*};
use pathfinding::prelude::astar;

/// Path costs: 10 per straight step, 14 per diagonal (≈ 10·√2).
const STRAIGHT_COST: u32 = 10;
const DIAGONAL_COST: u32 = 14;

/// The highest step (units) a unit can climb between neighbouring cells, unless a level says
/// otherwise.
pub const DEFAULT_MAX_STEP: f32 = 0.6;

/// Corner order of a cell's floor heights: north-west, north-east, south-west, south-east
/// (north = −Z), i.e. offsets (0,0), (1,0), (0,1), (1,1).
pub const CORNERS: [IVec2; 4] = [IVec2::new(0, 0), IVec2::new(1, 0), IVec2::new(0, 1), IVec2::new(1, 1)];

/// The walk grid as monsters see it: the same, except that the cells inside buildings (the
/// level's `interiors`) and their doorways are blocked, so monsters never spawn, wander or step
/// indoors. Built with the level.
#[derive(Resource, Clone, Debug)]
pub struct OutdoorGrid(pub WalkGrid);

/// The grid monsters move on: the level's [`OutdoorGrid`], or the plain walk grid when there's
/// none (headless tests).
#[derive(SystemParam)]
pub struct MonsterGrid<'w> {
    outdoor: Option<Res<'w, OutdoorGrid>>,
    walk: Option<Res<'w, WalkGrid>>,
}

impl MonsterGrid<'_> {
    pub fn get(&self) -> Option<&WalkGrid> {
        self.outdoor.as_deref().map(|grid| &grid.0).or(self.walk.as_deref())
    }
}

#[derive(Resource, Clone, Debug)]
pub struct WalkGrid {
    min: IVec2,
    size: IVec2,
    blocked: Vec<bool>,
    /// Floor heights at each cell's corners, in [`CORNERS`] order.
    heights: Vec<[f32; 4]>,
    pub max_step: f32,
}

impl WalkGrid {
    /// An all-walkable, flat grid covering cells `min .. min + size`.
    pub fn new(min: IVec2, size: IVec2) -> Self {
        let cells = (size.x * size.y) as usize;
        Self {
            min,
            size,
            blocked: vec![false; cells],
            heights: vec![[0.0; 4]; cells],
            max_step: DEFAULT_MAX_STEP,
        }
    }

    /// Sets a cell's floor heights (corners in [`CORNERS`] order).
    pub fn set_heights(&mut self, cell: IVec2, corners: [f32; 4]) {
        if let Some(i) = self.index(cell) {
            self.heights[i] = corners;
        }
    }

    /// A cell's corner heights (flat ground outside the grid).
    pub fn heights(&self, cell: IVec2) -> [f32; 4] {
        self.index(cell).map_or([0.0; 4], |i| self.heights[i])
    }

    /// Floor height in the middle of a cell.
    pub fn cell_height(&self, cell: IVec2) -> f32 {
        self.heights(cell).iter().sum::<f32>() / 4.0
    }

    /// Floor height under a ground position `(x, z)`, blended across its cell.
    pub fn height_at(&self, pos: Vec2) -> f32 {
        let cell = Self::cell_at(pos);
        let [nw, ne, sw, se] = self.heights(cell);
        let f = pos - cell.as_vec2();
        let north = nw + (ne - nw) * f.x;
        let south = sw + (se - sw) * f.x;
        north + (south - north) * f.y
    }

    /// Whether a unit can step from one cell onto a neighbouring one: the floors must meet
    /// within `max_step` along their shared edge (or corner, diagonally).
    pub fn can_step(&self, from: IVec2, to: IVec2) -> bool {
        let (a, b) = (self.heights(from), self.heights(to));
        let d = to - from;
        let mut shared = false;
        for (i, corner) in CORNERS.iter().enumerate() {
            // The same point seen from `to`.
            let there = *corner - d;
            if let Some(j) = CORNERS.iter().position(|c| *c == there) {
                shared = true;
                if (a[i] - b[j]).abs() > self.max_step {
                    return false;
                }
            }
        }
        // Not neighbours: compare the middles.
        shared || (self.cell_height(from) - self.cell_height(to)).abs() <= self.max_step
    }

    /// Whether a unit standing on `from` can move onto `to` (walkable and not too high a step).
    pub fn passable(&self, from: IVec2, to: IVec2) -> bool {
        self.is_walkable(to) && (from == to || self.can_step(from, to))
    }

    pub fn min(&self) -> IVec2 {
        self.min
    }

    pub fn size(&self) -> IVec2 {
        self.size
    }

    fn index(&self, cell: IVec2) -> Option<usize> {
        let local = cell - self.min;
        let inside = local.x >= 0 && local.y >= 0 && local.x < self.size.x && local.y < self.size.y;
        inside.then(|| (local.y * self.size.x + local.x) as usize)
    }

    /// Cells outside the grid are never walkable.
    pub fn is_walkable(&self, cell: IVec2) -> bool {
        self.index(cell).is_some_and(|i| !self.blocked[i])
    }

    pub fn block(&mut self, cell: IVec2) {
        if let Some(i) = self.index(cell) {
            self.blocked[i] = true;
        }
    }

    pub fn block_rect(&mut self, min: IVec2, size: IVec2) {
        for z in min.y..min.y + size.y {
            for x in min.x..min.x + size.x {
                self.block(IVec2::new(x, z));
            }
        }
    }

    pub fn blocked_cells(&self) -> impl Iterator<Item = IVec2> + '_ {
        self.blocked.iter().enumerate().filter(|(_, b)| **b).map(|(i, _)| {
            let i = i as i32;
            self.min + IVec2::new(i % self.size.x, i / self.size.x)
        })
    }

    /// The cell containing a ground position `(x, z)`.
    pub fn cell_at(pos: Vec2) -> IVec2 {
        pos.floor().as_ivec2()
    }

    /// True if a circle at `center`, belonging to a unit standing on `from`, overlaps no cell it
    /// can't step onto (blocked, out of bounds, or a cliff up or down). Touching is allowed.
    pub fn circle_is_free(&self, from: IVec2, center: Vec2, radius: f32) -> bool {
        let lo = Self::cell_at(center - radius);
        let hi = Self::cell_at(center + radius);
        for z in lo.y..=hi.y {
            for x in lo.x..=hi.x {
                let cell = IVec2::new(x, z);
                if self.passable(from, cell) {
                    continue;
                }
                let cell_min = cell.as_vec2();
                let closest = center.clamp(cell_min, cell_min + Vec2::ONE);
                if closest.distance_squared(center) < radius * radius {
                    return false;
                }
            }
        }
        true
    }

    /// Moves a circle by `delta`, resolving X and Z separately so it slides along walls,
    /// and stopping flush against an obstacle rather than short of it. Walking straight at a wall
    /// right beside an opening (a doorway entered a little off-centre) eases sideways into the
    /// opening instead of stopping dead on its frame.
    pub fn slide(&self, pos: Vec2, delta: Vec2, radius: f32) -> Vec2 {
        let start = pos;
        let mut pos = pos;
        for axis in [Vec2::X, Vec2::Y] {
            let step = delta * axis;
            if step != Vec2::ZERO {
                pos += self.furthest_free_step(Self::cell_at(pos), pos, step, radius);
            }
        }
        for (axis, side) in [(Vec2::X, Vec2::Y), (Vec2::Y, Vec2::X)] {
            let wanted = delta.dot(axis);
            let stopped = (pos - start).dot(axis).abs() < wanted.abs() * 0.5;
            if wanted == 0.0 || delta.dot(side) != 0.0 || !stopped {
                continue;
            }
            if let Some(offset) = self.opening_beside(pos, axis * wanted, side, radius) {
                // Drift towards it at walking speed.
                let shift = side * offset.signum() * offset.abs().min(wanted.abs());
                pos += self.furthest_free_step(Self::cell_at(pos), pos, shift, radius);
            }
        }
        pos
    }

    /// The smallest sideways shift (along `side`, either way, at most [`DOOR_ASSIST`]) from
    /// which `step` would get through, if any.
    fn opening_beside(&self, pos: Vec2, step: Vec2, side: Vec2, radius: f32) -> Option<f32> {
        let cell = Self::cell_at(pos);
        (1..=9)
            .map(|i| i as f32 * DOOR_ASSIST / 9.0)
            .flat_map(|offset| [offset, -offset])
            .find(|&offset| {
                let probe = pos + side * offset;
                self.circle_is_free(cell, probe, radius) && self.circle_is_free(cell, probe + step, radius)
            })
    }

    /// Shortest 8-way path of cells from `from` to `to` (both included), or `None` if `to`
    /// is unreachable or the path would cost more than `max_steps` straight steps.
    /// Diagonal steps never cut a blocked corner.
    pub fn find_path(&self, from: IVec2, to: IVec2, max_steps: u32) -> Option<Vec<IVec2>> {
        if !self.is_walkable(to) {
            return None;
        }
        let (path, cost) = astar(
            &from,
            |&cell| self.neighbours(cell),
            |&cell| octile_distance(cell, to),
            |&cell| cell == to,
        )?;
        (cost <= max_steps * STRAIGHT_COST).then_some(path)
    }

    fn neighbours(&self, cell: IVec2) -> impl Iterator<Item = (IVec2, u32)> + '_ {
        (-1..=1)
            .flat_map(|dz| (-1..=1).map(move |dx| IVec2::new(dx, dz)))
            .filter(|d| *d != IVec2::ZERO)
            .filter_map(move |d| {
                let next = cell + d;
                if !self.passable(cell, next) {
                    return None;
                }
                // Climbing costs a little extra, so flat detours win over hills when close.
                let climb = (self.cell_height(next) - self.cell_height(cell)).abs();
                let climb_cost = (climb * STRAIGHT_COST as f32) as u32;
                if d.x != 0 && d.y != 0 {
                    let clear = self.passable(cell, cell + IVec2::new(d.x, 0))
                        && self.passable(cell, cell + IVec2::new(0, d.y));
                    clear.then_some((next, DIAGONAL_COST + climb_cost))
                } else {
                    Some((next, STRAIGHT_COST + climb_cost))
                }
            })
    }

    fn furthest_free_step(&self, cell: IVec2, from: Vec2, step: Vec2, radius: f32) -> Vec2 {
        if self.circle_is_free(cell, from + step, radius) {
            return step;
        }
        let (mut free, mut blocked) = (0.0, 1.0);
        for _ in 0..10 {
            let mid = (free + blocked) / 2.0;
            if self.circle_is_free(cell, from + step * mid, radius) {
                free = mid;
            } else {
                blocked = mid;
            }
        }
        step * free
    }
}

fn octile_distance(a: IVec2, b: IVec2) -> u32 {
    let d = (a - b).abs();
    let (short, long) = (d.x.min(d.y) as u32, d.x.max(d.y) as u32);
    DIAGONAL_COST * short + STRAIGHT_COST * (long - short)
}

/// How far sideways [`WalkGrid::slide`] looks for an opening when walking straight at a wall.
const DOOR_ASSIST: f32 = 0.45;

#[cfg(test)]
mod tests {
    use super::*;

    const R: f32 = 0.35;

    #[test]
    fn eases_into_a_doorway_entered_off_centre() {
        // A wall along z = 0 with a one-cell doorway at x = 0 (0..1).
        let grid = grid_with(&[(-3, 0), (-2, 0), (-1, 0), (1, 0), (2, 0), (3, 0)]);
        // Walking north, a little left of the doorway's middle: the frame would stop us dead.
        let mut pos = Vec2::new(0.25, 1.8);
        for _ in 0..40 {
            pos = grid.slide(pos, Vec2::new(0.0, -0.1), R);
        }
        assert!(pos.y < 0.0, "stuck at {pos}");
        assert!((pos.x - 0.5).abs() <= 0.5 - R + 1e-3, "{pos}");
    }

    #[test]
    fn a_plain_wall_still_stops_you() {
        let grid = grid_with(&[(-3, 0), (-2, 0), (-1, 0), (0, 0), (1, 0), (2, 0), (3, 0)]);
        let mut pos = Vec2::new(0.25, 1.8);
        for _ in 0..40 {
            pos = grid.slide(pos, Vec2::new(0.0, -0.1), R);
        }
        assert!((pos - Vec2::new(0.25, 1.0 + R)).length() < 1e-3, "{pos}");
    }

    #[test]
    fn path_goes_around_a_wall() {
        let mut grid = grid_with(&[]);
        grid.block_rect(IVec2::new(0, -3), IVec2::new(1, 7)); // wall x = 0, z = -3..=3
        let path = grid.find_path(IVec2::new(-2, 0), IVec2::new(2, 0), 100).unwrap();
        assert_eq!(path.first(), Some(&IVec2::new(-2, 0)));
        assert_eq!(path.last(), Some(&IVec2::new(2, 0)));
        assert!(path.iter().all(|&c| grid.is_walkable(c)));
        assert!(path.iter().any(|c| c.y.abs() >= 4), "must detour past the wall end");
    }

    #[test]
    fn path_never_cuts_corners() {
        let grid = grid_with(&[(0, 0), (1, 1)]);
        let path = grid.find_path(IVec2::new(1, 0), IVec2::new(0, 1), 100).unwrap();
        assert!(path.len() > 2, "went straight through the diagonal gap: {path:?}");
        for pair in path.windows(2) {
            let d = pair[1] - pair[0];
            if d.x != 0 && d.y != 0 {
                assert!(grid.is_walkable(pair[0] + IVec2::new(d.x, 0)));
                assert!(grid.is_walkable(pair[0] + IVec2::new(0, d.y)));
            }
        }
    }

    #[test]
    fn unreachable_or_too_long_paths_fail() {
        let mut grid = grid_with(&[]);
        grid.block_rect(IVec2::new(4, 4), IVec2::new(3, 1));
        grid.block_rect(IVec2::new(4, 6), IVec2::new(3, 1));
        grid.block_rect(IVec2::new(4, 5), IVec2::new(1, 1));
        grid.block_rect(IVec2::new(6, 5), IVec2::new(1, 1));
        assert_eq!(
            grid.find_path(IVec2::ZERO, IVec2::new(5, 5), 100),
            None,
            "enclosed cell"
        );
        assert_eq!(grid.find_path(IVec2::ZERO, IVec2::new(9, 0), 5), None, "over budget");
        assert!(grid.find_path(IVec2::ZERO, IVec2::new(9, 0), 9).is_some());
    }

    fn grid_with(blocked: &[(i32, i32)]) -> WalkGrid {
        let mut grid = WalkGrid::new(IVec2::new(-10, -10), IVec2::new(20, 20));
        for &(x, z) in blocked {
            grid.block(IVec2::new(x, z));
        }
        grid
    }

    #[test]
    fn out_of_bounds_is_blocked() {
        let grid = grid_with(&[]);
        assert!(grid.is_walkable(IVec2::new(-10, 9)));
        assert!(!grid.is_walkable(IVec2::new(-11, 0)));
        assert!(!grid.is_walkable(IVec2::new(0, 10)));
    }

    #[test]
    fn blocked_cells_round_trip() {
        let grid = grid_with(&[(3, -2), (-10, 9)]);
        let mut cells: Vec<_> = grid.blocked_cells().collect();
        cells.sort_by_key(|c| (c.x, c.y));
        assert_eq!(cells, vec![IVec2::new(-10, 9), IVec2::new(3, -2)]);
    }

    #[test]
    fn stops_flush_against_a_wall() {
        let grid = grid_with(&[(2, 0)]);
        let end = grid.slide(Vec2::new(1.0, 0.5), Vec2::new(1.0, 0.0), R);
        assert!((end.x - (2.0 - R)).abs() < 1e-3, "end = {end}");
    }

    #[test]
    fn slides_along_a_wall_when_moving_diagonally() {
        // A wall along x = 2; moving NE into it keeps the Z component.
        let grid = grid_with(&[(2, -1), (2, 0), (2, 1)]);
        let start = Vec2::new(2.0 - R, 0.5);
        let end = grid.slide(start, Vec2::new(0.1, -0.1), R);
        assert!((end.x - start.x).abs() < 1e-3);
        assert!((end.y - (start.y - 0.1)).abs() < 1e-5);
    }

    #[test]
    fn cannot_squeeze_through_a_diagonal_gap() {
        // Two blocks touching only at the corner (1, 1).
        let grid = grid_with(&[(0, 0), (1, 1)]);
        let mut pos = Vec2::new(1.5, 0.5);
        for _ in 0..100 {
            pos = grid.slide(pos, Vec2::new(-0.05, 0.05), R);
        }
        assert!(pos.x > 1.0 && pos.y < 1.0, "slipped through to {pos}");
    }

    /// A 3-cell-wide plateau 2 units high at x = 0..3, z = -5..0, with a ramp descending south
    /// from its edge over z = 0..4 along x = 1 (one cell wide).
    fn hill() -> WalkGrid {
        let mut grid = grid_with(&[]);
        for z in -5..0 {
            for x in 0..3 {
                grid.set_heights(IVec2::new(x, z), [2.0; 4]);
            }
        }
        for z in 0..4 {
            let top = 2.0 - 0.5 * z as f32;
            grid.set_heights(IVec2::new(1, z), [top, top, top - 0.5, top - 0.5]);
        }
        grid
    }

    #[test]
    fn heights_blend_across_a_ramp() {
        let grid = hill();
        assert!((grid.height_at(Vec2::new(1.5, 0.0)) - 2.0).abs() < 1e-5);
        assert!((grid.height_at(Vec2::new(1.5, 2.5)) - 0.75).abs() < 1e-5);
        assert!((grid.height_at(Vec2::new(1.5, 1.0)) - 1.5).abs() < 1e-5);
        assert_eq!(grid.height_at(Vec2::new(5.5, 5.5)), 0.0);
    }

    #[test]
    fn ramps_connect_and_cliffs_block() {
        let grid = hill();
        assert!(
            grid.can_step(IVec2::new(1, 0), IVec2::new(1, -1)),
            "ramp top to plateau"
        );
        assert!(grid.can_step(IVec2::new(1, 3), IVec2::new(1, 4)), "ramp foot to ground");
        assert!(
            !grid.can_step(IVec2::new(0, 0), IVec2::new(0, -1)),
            "ground to plateau is a cliff"
        );
        assert!(
            !grid.can_step(IVec2::new(1, 0), IVec2::new(0, 0)),
            "off the side of the ramp's top"
        );
        assert!(
            grid.can_step(IVec2::new(1, 3), IVec2::new(0, 3)),
            "off the side of the ramp's foot"
        );
    }

    #[test]
    fn paths_climb_by_the_ramp() {
        let grid = hill();
        let path = grid.find_path(IVec2::new(-2, 2), IVec2::new(1, -3), 100).unwrap();
        assert!(
            path.iter().any(|c| c.x == 1 && (0..4).contains(&c.y)),
            "never used the ramp: {path:?}"
        );
        for pair in path.windows(2) {
            assert!(grid.can_step(pair[0], pair[1]), "climbed a cliff: {pair:?}");
        }
    }

    #[test]
    fn walking_into_a_cliff_stops_at_its_foot() {
        let grid = hill();
        // Walking north at x = 0.5 from the ground towards the plateau's south face (z = 0).
        let mut pos = Vec2::new(0.5, 2.0);
        for _ in 0..50 {
            pos = grid.slide(pos, Vec2::new(0.0, -0.1), R);
        }
        assert!((pos.y - R).abs() < 1e-3, "should stop flush with the cliff, got {pos}");
        // Up the ramp instead, onto the plateau.
        let mut pos = Vec2::new(1.5, 3.9);
        for _ in 0..80 {
            pos = grid.slide(pos, Vec2::new(0.0, -0.1), R);
        }
        assert!(pos.y < -1.0, "should reach the plateau, got {pos}");
    }

    #[test]
    fn walks_down_a_one_cell_corridor() {
        let mut grid = grid_with(&[]);
        grid.block_rect(IVec2::new(0, -1), IVec2::new(6, 1));
        grid.block_rect(IVec2::new(0, 1), IVec2::new(6, 1));
        let mut pos = Vec2::new(-1.0, 0.5);
        for _ in 0..100 {
            pos = grid.slide(pos, Vec2::new(0.1, 0.0), R);
        }
        assert!(pos.x > 6.0, "stuck at {pos}");
    }
}
