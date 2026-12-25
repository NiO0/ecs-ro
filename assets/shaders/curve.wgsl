// Shared by every material on the curved world (src/world_curve.rs, src/water.rs).

#import bevy_pbr::mesh_view_bindings::view

// Where the view looks at the ground: its distance from the camera, along the view.
fn focus_distance() -> f32 {
    return view.world_position.y / max(view.world_from_view[2].y, 1e-4);
}

// Drops a point by strength * d², d = its distance along the view from the point the camera
// looks at on the ground. Keep in sync with WorldCurve::bend.
fn bend(p: vec3<f32>, strength: f32) -> vec3<f32> {
    let forward = -view.world_from_view[2].xyz;
    let flat = vec2<f32>(forward.x, forward.z);
    if strength == 0.0 || length(flat) < 1e-4 || forward.y > -1e-4 {
        return p;
    }
    let pivot = view.world_position.xz + flat * focus_distance();
    let d = dot(p.xz - pivot, normalize(flat));
    return vec3<f32>(p.x, p.y - strength * d * d, p.z);
}

// How much light is left at a point while the view is in a room (src/interior.rs): 1 inside the
// room; just outside its walls a faint glimpse (OUTSIDE_GLIMPSE), fading to black with distance.
// room_min, room_max: xyz the room's corners; room_min.w the distance at which the outside has
// faded to black; room_max.w how far the view is indoors (0 = outdoors).
const OUTSIDE_GLIMPSE: f32 = 0.3;

fn room_light(p: vec3<f32>, room_min: vec4<f32>, room_max: vec4<f32>) -> f32 {
    let amount = room_max.w;
    if amount <= 0.0 {
        return 1.0;
    }
    let outside = length(max(max(room_min.xyz - p, p - room_max.xyz), vec3<f32>(0.0)));
    let glimpse = OUTSIDE_GLIMPSE * (1.0 - smoothstep(0.0, room_min.w, outside));
    let light = mix(1.0, glimpse, smoothstep(0.0, 0.35, outside));
    return mix(1.0, light, amount);
}
