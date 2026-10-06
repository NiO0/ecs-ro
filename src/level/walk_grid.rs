//! The walk grid: which cells can be stood on (like RO's GAT). Movement collides a circle
//! against blocked cells; AI pathfinding searches the same grid.

use bevy::prelude::*;
use pathfinding::prelude::astar;

/// Path costs: 10 per straight step, 14 per diagonal (≈ 10·√2).
const STRAIGHT_COST: u32 = 10;
const DIAGONAL_COST: u32 = 14;

#[derive(Resource, Clone, Debug)]
pub struct WalkGrid {
    min: IVec2,
    size: IVec2,
    blocked: Vec<bool>,
}

impl WalkGrid {
    /// An all-walkable grid covering cells `min .. min + size`.
    pub fn new(min: IVec2, size: IVec2) -> Self {
        Self {
            min,
            size,
            blocked: vec![false; (size.x * size.y) as usize],
        }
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

    /// True if a circle at `center` overlaps no blocked or out-of-bounds cell. Touching is allowed.
    pub fn circle_is_free(&self, center: Vec2, radius: f32) -> bool {
        let lo = Self::cell_at(center - radius);
        let hi = Self::cell_at(center + radius);
        for z in lo.y..=hi.y {
            for x in lo.x..=hi.x {
                let cell = IVec2::new(x, z);
                if self.is_walkable(cell) {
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
    /// and stopping flush against an obstacle rather than short of it.
    pub fn slide(&self, pos: Vec2, delta: Vec2, radius: f32) -> Vec2 {
        let mut pos = pos;
        for axis in [Vec2::X, Vec2::Y] {
            let step = delta * axis;
            if step != Vec2::ZERO {
                pos += self.furthest_free_step(pos, step, radius);
            }
        }
        pos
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
                if !self.is_walkable(next) {
                    return None;
                }
                if d.x != 0 && d.y != 0 {
                    let clear = self.is_walkable(cell + IVec2::new(d.x, 0))
                        && self.is_walkable(cell + IVec2::new(0, d.y));
                    clear.then_some((next, DIAGONAL_COST))
                } else {
                    Some((next, STRAIGHT_COST))
                }
            })
    }

    fn furthest_free_step(&self, from: Vec2, step: Vec2, radius: f32) -> Vec2 {
        if self.circle_is_free(from + step, radius) {
            return step;
        }
        let (mut free, mut blocked) = (0.0, 1.0);
        for _ in 0..10 {
            let mid = (free + blocked) / 2.0;
            if self.circle_is_free(from + step * mid, radius) {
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

#[cfg(test)]
mod tests {
    use super::*;

    const R: f32 = 0.35;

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
        assert_eq!(grid.find_path(IVec2::ZERO, IVec2::new(5, 5), 100), None, "enclosed cell");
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
