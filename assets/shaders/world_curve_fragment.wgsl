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
    mesh_view_bindings::{globals, lights, view},
    mesh_view_types::DIRECTIONAL_LIGHT_FLAGS_SHADOWS_ENABLED_BIT,
    mesh_types::MESH_FLAGS_SHADOW_RECEIVER_BIT,
    pbr_types::PbrInput,
    pbr_functions,
    lighting,
    shadows,
}

#import "shaders/curve.wgsl"::{focus_distance, room_light}

#ifdef VISIBILITY_RANGE_DITHER
#import bevy_pbr::pbr_functions::visibility_range_dither;
#endif

#ifdef OIT_ENABLED
#import bevy_core_pipeline::oit::oit_draw
#endif

// x: bend strength. z: falling water, as pixels per texture repeat (0 = not water); w: how fast it
// falls (pixels per second). Keep in sync with CurveExtension::params.
@group(#{MATERIAL_BIND_GROUP}) @binding(100) var<uniform> curve_params: vec4<f32>;

// Where a waterfall's texture is read: whole texels run down, so the pixels stay crisp.
fn falling_uv(uv: vec2<f32>) -> vec2<f32> {
    let size = curve_params.z;
    let texel = floor(uv * size);
    return vec2<f32>(uv.x, (texel.y + 0.5 - floor(globals.time * curve_params.w)) / size);
}

// Tree crowns, bushes and hedges. x: how far towards the sun a leaf looks for what shades it
// (units; 0 = not foliage); y: how far the sunlight wraps round to the shaded side.
// Keep in sync with CurveExtension::foliage.
@group(#{MATERIAL_BIND_GROUP}) @binding(103) var<uniform> foliage: vec4<f32>;

// The shade that falls on leaves: how much of the sunlight it takes (some filters through), and
// how wide its edge is blurred (units).
const LEAF_SHADE: f32 = 0.65;
const LEAF_SHADE_BLUR: f32 = 0.7;

// Lights leaves as one soft mass. Every leaf card would throw a hard shadow on the cards behind
// it, so leaves only take the sun's shadow from things further off than their own crown (houses,
// cliffs); the crown's own shade is in its normals and vertex colours.
fn foliage_lighting(pbr_input: PbrInput) -> vec4<f32> {
    var in = pbr_input;
    let sun = &lights.directional_lights[0];
    let to_sun = (*sun).direction_to_light.xyz;
    in.N = normalize(in.N + to_sun * foliage.y);
    let shaded = lights.n_directional_lights > 0u
        && (in.flags & MESH_FLAGS_SHADOW_RECEIVER_BIT) != 0u
        && ((*sun).flags & DIRECTIONAL_LIGHT_FLAGS_SHADOWS_ENABLED_BIT) != 0u;
    in.flags &= ~MESH_FLAGS_SHADOW_RECEIVER_BIT;
    var color = apply_pbr_lighting(in);
    if !shaded {
        return color;
    }

    let view_z = dot(vec4<f32>(
        view.view_from_world[0].z,
        view.view_from_world[1].z,
        view.view_from_world[2].z,
        view.view_from_world[3].z,
    ), in.world_position);
    let beyond = in.world_position + vec4<f32>(to_sun * foliage.x, 0.0);
    let across = normalize(cross(to_sun, vec3<f32>(0.31, 0.0, 0.95))) * LEAF_SHADE_BLUR;
    let along = cross(to_sun, across);
    var spots = array<vec3<f32>, 4>(across, -across, along, -along);
    var shadow = 0.0;
    for (var i = 0u; i < 4u; i += 1u) {
        let spot = beyond + vec4<f32>(spots[i], 0.0);
        shadow += 0.25 * shadows::fetch_directional_shadow(0u, spot, in.world_normal, view_z, in.frag_coord.xy);
    }
    if shadow >= 1.0 {
        return color;
    }

    // In shadow: take back sunlight that was just added.
    let base = in.material.base_color.rgb;
    let rough = in.material.perceptual_roughness;
    var surface: lighting::LightingInput;
    surface.layers[0].NdotV = max(dot(in.N, in.V), 0.0001);
    surface.layers[0].N = in.N;
    surface.layers[0].R = reflect(-in.V, in.N);
    surface.layers[0].perceptual_roughness = rough;
    surface.layers[0].roughness = lighting::perceptualRoughnessToRoughness(rough);
    surface.P = in.world_position.xyz;
    surface.V = in.V;
    surface.diffuse_color = pbr_functions::calculate_diffuse_color(base, in.material.metallic, 0.0, 0.0);
    surface.metallic = in.material.metallic;
    surface.F0_dielectric = pbr_functions::calculate_F0_dielectric(in.material.reflectance);
    surface.F0_metallic = base;
    surface.F_ab = lighting::F_AB(rough, surface.layers[0].NdotV);
    let sunlight = lighting::directional_light(0u, &surface, true) * view.exposure;
    return vec4<f32>(max(color.rgb - sunlight * (1.0 - shadow) * LEAF_SHADE, vec3<f32>(0.0)), color.a);
}

// The room the view is in (src/interior.rs; CurveExtension::room_min / room_max): xyz its
// corners; room_min.w the distance at which the outside has faded to black; room_max.w how far
// the view is indoors (0 = outdoors).
@group(#{MATERIAL_BIND_GROUP}) @binding(101) var<uniform> room_min: vec4<f32>;
@group(#{MATERIAL_BIND_GROUP}) @binding(102) var<uniform> room_max: vec4<f32>;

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

#ifdef VERTEX_UVS_A
    if curve_params.z > 0.0 {
        in.uv = falling_uv(in.uv);
    }
#endif

#ifdef VISIBILITY_RANGE_DITHER
    visibility_range_dither(in.position, in.visibility_range_dither);
#endif

    var pbr_input = pbr_input_from_standard_material(in, is_front);
    pbr_input.material.base_color = alpha_discard(pbr_input.material, pbr_input.material.base_color);
    apply_decals(&pbr_input);

    var out: FragmentOutput;
    if (pbr_input.material.flags & STANDARD_MATERIAL_FLAGS_UNLIT_BIT) == 0u {
        if foliage.x > 0.0 {
            out.color = foliage_lighting(pbr_input);
        } else {
            out.color = apply_pbr_lighting(pbr_input);
        }
    } else {
        out.color = pbr_input.material.base_color;
    }
    out.color = main_pass_post_lighting_processing(pbr_input, out.color);
    out.color = vec4<f32>(out.color.rgb * room_light(in.world_position.xyz, room_min, room_max), out.color.a);

    // Solid things leave their distance in the picture's alpha (nothing else reads it), measured from
    // where the view meets the ground so a half float keeps it fine: water looks it up to
    // know how deep its bed lies and what it mirrors (water.wgsl).
    let mode = pbr_input.material.flags & pbr_types::STANDARD_MATERIAL_FLAGS_ALPHA_MODE_RESERVED_BITS;
    if mode == pbr_types::STANDARD_MATERIAL_FLAGS_ALPHA_MODE_OPAQUE || mode == pbr_types::STANDARD_MATERIAL_FLAGS_ALPHA_MODE_MASK {
        out.color.a = 1.0 / in.position.w - focus_distance();
    }

#ifdef OIT_ENABLED
    let alpha_mode = pbr_input.material.flags & pbr_types::STANDARD_MATERIAL_FLAGS_ALPHA_MODE_RESERVED_BITS;
    if alpha_mode != pbr_types::STANDARD_MATERIAL_FLAGS_ALPHA_MODE_OPAQUE {
        oit_draw(in.position, out.color);
        discard;
    }
#endif

    return out;
}
