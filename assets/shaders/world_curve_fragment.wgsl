// Fragment shader for the curved world's materials (src/world_curve.rs): Bevy's standard PBR
// forward fragment shader, plus optional SGSSAA. With SAMPLE_SHADING defined, reading
// `sample_index` makes the GPU run this shader once per MSAA sample instead of once per pixel:
// sparse-grid supersampling, which also smooths alpha-cut sprite edges and texture detail that
// plain MSAA leaves aliased.

#import bevy_pbr::{
    pbr_types,
    pbr_functions::alpha_discard,
    pbr_fragment::pbr_input_from_standard_material,
    decal::clustered::apply_decals,
    forward_io::{VertexOutput, FragmentOutput},
    pbr_functions::{apply_pbr_lighting, main_pass_post_lighting_processing},
    pbr_types::STANDARD_MATERIAL_FLAGS_UNLIT_BIT,
}

#ifdef VISIBILITY_RANGE_DITHER
#import bevy_pbr::pbr_functions::visibility_range_dither;
#endif

#ifdef OIT_ENABLED
#import bevy_core_pipeline::oit::oit_draw
#endif

// The room the view is in (src/interior.rs; CurveExtension::room_min / room_max): xyz its
// corners; room_min.w the distance at which the outside has faded to black; room_max.w how far
// the view is indoors (0 = outdoors).
@group(#{MATERIAL_BIND_GROUP}) @binding(101) var<uniform> room_min: vec4<f32>;
@group(#{MATERIAL_BIND_GROUP}) @binding(102) var<uniform> room_max: vec4<f32>;

// How much light is left at a point: 1 inside the room; just outside its walls a faint glimpse
// (OUTSIDE_GLIMPSE), fading to black with distance.
const OUTSIDE_GLIMPSE: f32 = 0.3;

fn room_light(p: vec3<f32>) -> f32 {
    let amount = room_max.w;
    if amount <= 0.0 {
        return 1.0;
    }
    let outside = length(max(max(room_min.xyz - p, p - room_max.xyz), vec3<f32>(0.0)));
    let glimpse = OUTSIDE_GLIMPSE * (1.0 - smoothstep(0.0, room_min.w, outside));
    let light = mix(1.0, glimpse, smoothstep(0.0, 0.35, outside));
    return mix(1.0, light, amount);
}

@fragment
fn fragment(
    vertex_output: VertexOutput,
    @builtin(front_facing) is_front: bool,
#ifdef SAMPLE_SHADING
    @builtin(sample_index) sample_index: u32,
#endif
) -> FragmentOutput {
#ifdef SAMPLE_SHADING
    // Only its presence matters: it switches the GPU to per-sample shading.
    _ = sample_index;
#endif

    var in = vertex_output;

#ifdef VISIBILITY_RANGE_DITHER
    visibility_range_dither(in.position, in.visibility_range_dither);
#endif

    var pbr_input = pbr_input_from_standard_material(in, is_front);
    pbr_input.material.base_color = alpha_discard(pbr_input.material, pbr_input.material.base_color);
    apply_decals(&pbr_input);

    var out: FragmentOutput;
    if (pbr_input.material.flags & STANDARD_MATERIAL_FLAGS_UNLIT_BIT) == 0u {
        out.color = apply_pbr_lighting(pbr_input);
    } else {
        out.color = pbr_input.material.base_color;
    }
    out.color = main_pass_post_lighting_processing(pbr_input, out.color);
    out.color = vec4<f32>(out.color.rgb * room_light(in.world_position.xyz), out.color.a);

#ifdef OIT_ENABLED
    let alpha_mode = pbr_input.material.flags & pbr_types::STANDARD_MATERIAL_FLAGS_ALPHA_MODE_RESERVED_BITS;
    if alpha_mode != pbr_types::STANDARD_MATERIAL_FLAGS_ALPHA_MODE_OPAQUE {
        oit_draw(in.position, out.color);
        discard;
    }
#endif

    return out;
}
