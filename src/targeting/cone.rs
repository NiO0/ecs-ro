//! Targeting geometry: the controller's aiming cone, cycling through it, and the mouse's
//! point-in-sprite test. Pure functions so they can be unit-tested.

use bevy::prelude::*;

/// Whether a unit (a circle at `pos` with `radius`) touches the cone that starts at `origin`,
/// points along unit vector `dir`, opens `half_angle` radians either side and reaches `range`.
pub fn touches_cone(origin: Vec2, dir: Vec2, half_angle: f32, range: f32, pos: Vec2, radius: f32) -> bool {
    let to = pos - origin;
    let dist = to.length();
    if dist <= radius {
        return true;
    }
    if dist - radius > range {
        return false;
    }
    // A circle widens the cone by the angle it subtends.
    let widen = (radius / dist).asin();
    dir.angle_to(to).abs() <= half_angle + widen
}

/// Units touching the cone, nearest first. `units` are (entity, position, radius).
pub fn cone_candidates(
    origin: Vec2,
    dir: Vec2,
    half_angle: f32,
    range: f32,
    units: impl IntoIterator<Item = (Entity, Vec2, f32)>,
) -> Vec<Entity> {
    let mut hits: Vec<(Entity, f32)> = units
        .into_iter()
        .filter(|&(_, pos, radius)| touches_cone(origin, dir, half_angle, range, pos, radius))
        .map(|(entity, pos, _)| (entity, pos.distance_squared(origin)))
        .collect();
    hits.sort_by(|a, b| a.1.total_cmp(&b.1));
    hits.into_iter().map(|(entity, _)| entity).collect()
}

/// Steps `step` places from `current` through `candidates` (wrapping). If `current` is not
/// among them, stepping forward lands on the first and stepping back on the last.
pub fn cycle(candidates: &[Entity], current: Option<Entity>, step: i32) -> Option<Entity> {
    if candidates.is_empty() {
        return None;
    }
    let len = candidates.len() as i32;
    let index = match current.and_then(|c| candidates.iter().position(|&e| e == c)) {
        Some(i) => (i as i32 + step).rem_euclid(len),
        None if step >= 0 => 0,
        None => len - 1,
    };
    Some(candidates[index as usize])
}

/// Whether `point` lies inside the convex quad with corners in order.
pub fn point_in_quad(point: Vec2, corners: [Vec2; 4]) -> bool {
    let mut sign = 0.0;
    for i in 0..4 {
        let (a, b) = (corners[i], corners[(i + 1) % 4]);
        let cross = (b - a).perp_dot(point - a);
        if cross != 0.0 {
            if sign != 0.0 && cross.signum() != sign {
                return false;
            }
            sign = cross.signum();
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use std::f32::consts::FRAC_PI_8;

    use super::*;

    const HALF: f32 = FRAC_PI_8; // 22.5°: a 45° cone

    fn e(n: u32) -> Entity {
        Entity::from_raw_u32(n).unwrap()
    }

    #[test]
    fn cone_hits_straight_ahead_and_misses_behind() {
        let (o, d) = (Vec2::ZERO, Vec2::Y);
        assert!(touches_cone(o, d, HALF, 10.0, Vec2::new(0.0, 5.0), 0.4));
        assert!(!touches_cone(o, d, HALF, 10.0, Vec2::new(0.0, -5.0), 0.4));
        assert!(
            !touches_cone(o, d, HALF, 10.0, Vec2::new(0.0, 11.0), 0.4),
            "out of range"
        );
    }

    #[test]
    fn unit_radius_widens_the_cone() {
        // 30° off-axis at distance 5: outside the 22.5° half angle as a point...
        let pos = Vec2::from_angle(60f32.to_radians()) * 5.0;
        assert!(!touches_cone(Vec2::ZERO, Vec2::Y, HALF, 10.0, pos, 0.1));
        // ...but a big enough body pokes into the cone.
        assert!(touches_cone(Vec2::ZERO, Vec2::Y, HALF, 10.0, pos, 1.0));
    }

    #[test]
    fn candidates_are_sorted_nearest_first() {
        let units = [
            (e(1), Vec2::new(0.0, 6.0), 0.4),
            (e(2), Vec2::new(0.5, 2.0), 0.4),
            (e(3), Vec2::new(5.0, 0.0), 0.4), // 90° off: not in the cone
            (e(4), Vec2::new(-0.5, 4.0), 0.4),
        ];
        assert_eq!(
            cone_candidates(Vec2::ZERO, Vec2::Y, HALF, 10.0, units),
            vec![e(2), e(4), e(1)]
        );
    }

    #[test]
    fn cycling_wraps_both_ways() {
        let list = [e(1), e(2), e(3)];
        assert_eq!(cycle(&list, Some(e(1)), 1), Some(e(2)));
        assert_eq!(cycle(&list, Some(e(3)), 1), Some(e(1)));
        assert_eq!(cycle(&list, Some(e(1)), -1), Some(e(3)));
        assert_eq!(cycle(&list, None, 1), Some(e(1)));
        assert_eq!(cycle(&list, Some(e(9)), -1), Some(e(3)));
        assert_eq!(cycle(&[], Some(e(1)), 1), None);
    }

    #[test]
    fn point_in_quad_handles_either_winding() {
        let square = [Vec2::ZERO, Vec2::X, Vec2::ONE, Vec2::Y];
        assert!(point_in_quad(Vec2::splat(0.5), square));
        assert!(!point_in_quad(Vec2::new(1.5, 0.5), square));
        let reversed = [Vec2::Y, Vec2::ONE, Vec2::X, Vec2::ZERO];
        assert!(point_in_quad(Vec2::splat(0.5), reversed));
    }
}
