// The curved world (src/world_curve.rs): Bevy's standard mesh vertex shader, except that the
// clip-space position is computed from a bent copy of the world position. `world_position`
// itself stays flat, so lighting and shadows match the unbent shadow maps.

#import bevy_pbr::{
    mesh_bindings::mesh,
    mesh_functions,
    skinning,
    morph::{morph_position, morph_normal, morph_tangent},
    forward_io::{Vertex, VertexOutput},
    view_transformations::position_world_to_clip,
    mesh_view_bindings::{view, globals},
}

// x: strength (units dropped per unit² of distance along the view). y: wind sway (see sway()).
// z, w: moving water (see world_curve_fragment.wgsl).
// Keep in sync with CurveExtension::params.
@group(#{MATERIAL_BIND_GROUP}) @binding(100) var<uniform> curve_params: vec4<f32>;

// Drops a point by strength * d², d = its distance along the view from the point the camera
// looks at on the ground. Keep in sync with WorldCurve::bend.
fn bend(p: vec3<f32>) -> vec3<f32> {
    let strength = curve_params.x;
    let forward = -view.world_from_view[2].xyz;
    let flat = vec2<f32>(forward.x, forward.z);
    if strength == 0.0 || length(flat) < 1e-4 || forward.y > -1e-4 {
        return p;
    }
    let eye = view.world_position;
    let t = eye.y / -forward.y;
    let pivot = eye.xz + flat * t;
    let d = dot(p.xz - pivot, normalize(flat));
    return vec3<f32>(p.x, p.y - strength * d * d, p.z);
}

// Wind on grass: a point `height` units above its blade's base swings by
// curve_params.y * height², so bases stay planted and tips wave. Slow gusts roll across the
// field (the phase follows the position) with a quicker flutter on top.
fn sway(p: vec3<f32>, height: f32) -> vec3<f32> {
    let amount = curve_params.y * height * height;
    if amount == 0.0 {
        return p;
    }
    let t = globals.time;
    let gust = 0.55 * sin(t * 1.4 - p.x * 0.35 - p.z * 0.22) + 0.35;
    let flutter = 0.25 * sin(t * 4.1 + p.x * 2.3 - p.z * 1.9);
    let push = (gust + flutter) * amount;
    return p + vec3<f32>(push, 0.0, push * 0.4);
}

#ifdef MORPH_TARGETS
fn morph_vertex(vertex_in: Vertex, instance_index: u32) -> Vertex {
    var vertex = vertex_in;
    let first_vertex = mesh[instance_index].first_vertex_index;
    let vertex_index = vertex.index - first_vertex;

    let weight_count = bevy_pbr::morph::layer_count(instance_index);
    for (var i: u32 = 0u; i < weight_count; i ++) {
        let weight = bevy_pbr::morph::weight_at(i, instance_index);
        if weight == 0.0 {
            continue;
        }
        vertex.position += weight * morph_position(vertex_index, i, instance_index);
#ifdef VERTEX_NORMALS
        vertex.normal += weight * morph_normal(vertex_index, i, instance_index);
#endif
#ifdef VERTEX_TANGENTS
        vertex.tangent += vec4(weight * morph_tangent(vertex_index, i, instance_index), 0.0);
#endif
    }
    return vertex;
}
#endif

@vertex
fn vertex(vertex_no_morph: Vertex) -> VertexOutput {
    var out: VertexOutput;

#ifdef MORPH_TARGETS
    var vertex = morph_vertex(vertex_no_morph, vertex_no_morph.instance_index);
#else
    var vertex = vertex_no_morph;
#endif

    let mesh_world_from_local = mesh_functions::get_world_from_local(vertex_no_morph.instance_index);

#ifdef SKINNED
    var world_from_local = skinning::skin_model(
        vertex.joint_indices,
        vertex.joint_weights,
        vertex_no_morph.instance_index
    );
#else
    var world_from_local = mesh_world_from_local;
#endif

#ifdef VERTEX_NORMALS
#ifdef SKINNED
    out.world_normal = skinning::skin_normals(world_from_local, vertex.normal);
#else
    out.world_normal = mesh_functions::mesh_normal_local_to_world(
        vertex.normal,
        vertex_no_morph.instance_index
    );
#endif
#endif

#ifdef VERTEX_POSITIONS
    out.world_position = mesh_functions::mesh_position_local_to_world(world_from_local, vec4<f32>(vertex.position, 1.0));
#ifdef VERTEX_UVS_B
    out.world_position = vec4<f32>(sway(out.world_position.xyz, vertex.uv_b.x), out.world_position.w);
#endif
    out.position = position_world_to_clip(bend(out.world_position.xyz));
#endif

#ifdef VERTEX_UVS_A
    out.uv = vertex.uv;
#endif
#ifdef VERTEX_UVS_B
    out.uv_b = vertex.uv_b;
#endif

#ifdef VERTEX_TANGENTS
    out.world_tangent = mesh_functions::mesh_tangent_local_to_world(
        world_from_local,
        vertex.tangent,
        vertex_no_morph.instance_index
    );
#endif

#ifdef VERTEX_COLORS
    out.color = vertex.color;
#endif

#ifdef VERTEX_OUTPUT_INSTANCE_INDEX
    out.instance_index = vertex_no_morph.instance_index;
#endif

#ifdef VISIBILITY_RANGE_DITHER
    out.visibility_range_dither = mesh_functions::get_visibility_range_dither_level(
        vertex_no_morph.instance_index, mesh_world_from_local[3]);
#endif

    return out;
}
