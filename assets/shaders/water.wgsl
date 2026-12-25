// Water (src/water.rs). It is drawn after everything solid, so it can look the finished picture up:
// through the surface at the bed, and off the surface at what stands behind it. The solid
// materials leave their distance in the picture's alpha channel (see world_curve_fragment.wgsl).
//
// Everything is worked out once per texel (1/32 unit, like every texture in the game) and a few
// times a second, so ripples, foam and reflections move like drawn animation frames.

#import bevy_pbr::{
    forward_io::VertexOutput,
    lighting,
    mesh_bindings::mesh,
    mesh_types::MESH_FLAGS_SHADOW_RECEIVER_BIT,
    mesh_view_bindings::{globals, lights, view, view_transmission_texture},
    mesh_view_types::DIRECTIONAL_LIGHT_FLAGS_SHADOWS_ENABLED_BIT,
    pbr_functions::{apply_pbr_lighting, main_pass_post_lighting_processing},
    pbr_types,
    shadows,
    view_transformations::{ndc_to_uv, position_world_to_clip},
}
#import "shaders/curve.wgsl"::{bend, focus_distance, room_light}

// x: bend strength. y: unused (the shared vertex shader's wind). z: 1 = reflect what stands around,
// 0 = only the sky. Keep in sync with WaterMaterial::params.
@group(#{MATERIAL_BIND_GROUP}) @binding(100) var<uniform> params: vec4<f32>;
@group(#{MATERIAL_BIND_GROUP}) @binding(101) var<uniform> room_min: vec4<f32>;
@group(#{MATERIAL_BIND_GROUP}) @binding(102) var<uniform> room_max: vec4<f32>;
// The sky's colour, as it is seen on the water.
@group(#{MATERIAL_BIND_GROUP}) @binding(103) var<uniform> sky: vec4<f32>;
// tools/levels/textures.py::ripples: r a web of light, g and b soft noises spread evenly over
// 0..1, a a third one, as fine as a strand of water.
@group(#{MATERIAL_BIND_GROUP}) @binding(104) var ripples: texture_2d<f32>;

const PX: f32 = 32.0;
// Animation frames per second.
const FRAMES: f32 = 12.0;

// Colours (linear): the water itself where it is shallow and deep, and foam.
const SHALLOW: vec3<f32> = vec3<f32>(0.090, 0.330, 0.330);
const DEEP: vec3<f32> = vec3<f32>(0.020, 0.095, 0.200);
const FOAM: vec3<f32> = vec3<f32>(0.80, 0.88, 0.90);
// How fast red, green and blue light die away under water (per unit of depth).
const MURK: vec3<f32> = vec3<f32>(2.3, 0.95, 0.80);
// Depth shows in steps of this many units, dithered into each other.
const DEPTH_STEP: f32 = 0.16;

fn noise(texel: vec2<f32>) -> vec4<f32> {
    return textureLoad(ripples, vec2<i32>(floor(texel)) & vec2<i32>(127), 0);
}

fn hash(p: vec2<f32>) -> vec2<f32> {
    let q = fract(p * vec2<f32>(0.1031, 0.1030) + 0.137);
    let r = q + dot(q, q.yx + 33.33);
    return fract(vec2<f32>((r.x + r.y) * r.x, (r.x + r.y) * r.y) * 7.13);
}

// 0..1 in a 4 x 4 pattern, for mixing two shades texel by texel.
fn dither(texel: vec2<f32>) -> f32 {
    let p = vec2<u32>(vec2<i32>(texel) & vec2<i32>(3));
    let x = p.x ^ p.y;
    let v = ((x & 1u) << 3u) | ((p.y & 1u) << 2u) | ((x & 2u)) | ((p.y & 2u) >> 1u);
    return (f32(v) + 0.5) / 16.0;
}

// Where a point is drawn: xy in 0..1 over the view, z its distance as kept in the picture's alpha.
fn on_screen(p: vec3<f32>) -> vec3<f32> {
    let clip = position_world_to_clip(bend(p, params.x));
    return vec3<f32>(ndc_to_uv(clip.xy / clip.w), clip.w - focus_distance());
}

fn picture(uv: vec2<f32>) -> vec4<f32> {
    let at = view.viewport.xy + clamp(uv, vec2<f32>(0.0), vec2<f32>(0.9999)) * view.viewport.zw;
    return textureLoad(view_transmission_texture, vec2<i32>(at), 0);
}

// Something carried along by the current, without stretching where it bends: two copies that take
// turns, each starting over while the other one shows. `drift`: texels per second.
struct Carried {
    one: vec2<f32>,
    two: vec2<f32>,
    turn: f32,
}

const CARRY: f32 = 2.6;

fn carry(texel: vec2<f32>, drift: vec2<f32>, time: f32) -> Carried {
    let phase = time / CARRY + noise(texel / 9.0).b * 0.6;
    let a = fract(phase);
    let b = fract(phase + 0.5);
    var out: Carried;
    out.one = texel - round(drift * a * CARRY) + floor(phase) * vec2<f32>(37.0, 71.0);
    out.two = texel - round(drift * b * CARRY) + floor(phase + 0.5) * vec2<f32>(53.0, 29.0) + 64.0;
    out.turn = abs(a * 2.0 - 1.0);
    return out;
}

// Noise carried by the current and smeared along it: x broad bands, y finer ones, z single
// strands a texel or two wide.
fn streaks(c: Carried, along: vec2<f32>) -> vec3<f32> {
    var one = vec3<f32>(0.0);
    var two = vec3<f32>(0.0);
    for (var i = -3; i <= 3; i += 1) {
        let away = along * f32(i);
        one += noise(c.one + away).gba;
        two += noise(c.two + away).gba;
    }
    let mixed = mix(one, two, c.turn) / 7.0 - 0.5;
    // Mixing two noises flattens them, and so does smearing: bring the contrast back.
    let flat = sqrt(c.turn * c.turn + (1.0 - c.turn) * (1.0 - c.turn));
    return mixed / flat * vec3<f32>(1.0, 1.0, mix(1.0, 2.2, step(0.1, dot(along, along)))) + 0.5;
}

// Rings spreading on calm water, as if something touched it: 1 on a ring.
fn rings(texel: vec2<f32>, time: f32) -> f32 {
    let size = 104.0;
    let cell = floor(texel / size);
    let chance = hash(cell + 3.0);
    let beat = time / (5.0 + 4.0 * chance.y) + chance.x * 7.0;
    let spot = (cell + 0.3 + 0.4 * hash(cell + floor(beat) * 17.0)) * size;
    let age = fract(beat) * 3.2;
    if age > 1.0 {
        return 0.0;
    }
    let d = length(texel + 0.5 - spot);
    let radius = 3.0 + age * 24.0;
    let ring = step(abs(d - radius), 0.75) + step(abs(d - radius * 0.55), 0.6) * step(age, 0.6);
    return ring * ceil((1.0 - age) * 3.0) / 3.0;
}

// What the water mirrors: walks the reflected ray over the picture until it goes behind something.
// Returns the colour and how solid the reflection is (0 = nothing there but sky).
fn mirrored(from_point: vec3<f32>, way: vec3<f32>) -> vec4<f32> {
    var near = 0.0;
    var far = 0.0;
    for (var i = 1; i <= 18; i += 1) {
        far = 0.12 + 0.028 * f32(i * i) + 0.12 * f32(i);
        let at = on_screen(from_point + way * far);
        if at.y < 0.0 || at.x < 0.0 || at.x > 1.0 {
            return vec4<f32>(0.0);
        }
        let behind = at.z - picture(at.xy).a;
        if behind > 0.0 {
            // Close in on the surface it went through.
            var low = near;
            var high = far;
            for (var j = 0; j < 4; j += 1) {
                let middle = 0.5 * (low + high);
                let there = on_screen(from_point + way * middle);
                if there.z > picture(there.xy).a {
                    high = middle;
                } else {
                    low = middle;
                }
            }
            let hit = on_screen(from_point + way * high);
            let seen = picture(hit.xy);
            // Passing far behind something isn't meeting it.
            if hit.z - seen.a < 0.45 {
                return vec4<f32>(seen.rgb, 1.0 - smoothstep(7.0, 12.0, high));
            }
        }
        near = far;
    }
    return vec4<f32>(0.0);
}

@fragment
fn fragment(
    in: VertexOutput,
#ifdef SAMPLE_SHADING
    @builtin(sample_index) sample_index: u32,
#endif
) -> @location(0) vec4<f32> {
#ifdef SAMPLE_SHADING
    _ = sample_index;
#endif
    let time = floor(globals.time * FRAMES) / FRAMES;
    let texel = floor(in.world_position.xz * PX);
    let level = in.world_position.y;
    let here = vec3<f32>((texel.x + 0.5) / PX, level, (texel.y + 0.5) / PX);

    var flow = vec2<f32>(0.0);
#ifdef VERTEX_UVS_B
    flow = in.uv_b;
#endif
    var churn = 0.0;
#ifdef VERTEX_COLORS
    churn = clamp(1.0 - in.color.r, 0.0, 1.0);
#endif
    let speed = length(flow);
    let running = smoothstep(0.08, 0.5, speed);

    // ---- the surface: waves carried by the current, over a slow drift of their own
    let carried = carry(texel, flow * PX, time);
    let along = flow / max(speed, 1e-3) * 2.6 * running;
    let streak = streaks(carried, along);
    let sway = vec2<f32>(
        noise(texel * 0.5 + vec2<f32>(time * 5.0, time * 2.0)).g + noise(texel * 0.5 - vec2<f32>(time * 3.0, -time * 4.0)).b,
        noise(texel * 0.5 + vec2<f32>(-time * 4.0, time * 3.0) + 40.0).g + noise(texel * 0.5 + vec2<f32>(time * 2.0, -time * 5.0) + 90.0).b,
    ) - 1.0;
    // How the surface leans, in a few steps.
    let lean = round((sway + (streak.xy - 0.5) * running * 1.5) * 4.0) / 4.0;

    // ---- the bed, bent by the surface, and how deep it lies
    let surface = on_screen(here);
    let down = view.world_from_view[2].y;
    let own = (in.position.xy - view.viewport.xy) / view.viewport.zw;
    var bed = picture(on_screen(here + vec3<f32>(lean.x, 0.0, lean.y) * 0.07).xy);
    if bed.a < surface.z {
        bed = picture(surface.xy);
    }
    if bed.a < surface.z {
        bed = picture(own);
    }
    let deep = max(bed.a - surface.z, 0.0) * down;
    let depth = floor(deep / DEPTH_STEP + dither(texel)) * DEPTH_STEP;
    let clear = exp(-MURK * (depth + 0.04));

    // ---- light
    let to_sun = lights.directional_lights[0].direction_to_light.xyz;
    let view_z = -(surface.z + focus_distance());
    var sunlit = 0.0;
    if lights.n_directional_lights > 0u {
        sunlit = 1.0;
        if (lights.directional_lights[0].flags & DIRECTIONAL_LIGHT_FLAGS_SHADOWS_ENABLED_BIT) != 0u {
            sunlit = shadows::fetch_directional_shadow(0u, vec4<f32>(here, 1.0), vec3<f32>(0.0, 1.0, 0.0), view_z, in.position.xy);
        }
    }

    // The web of light on the bed: two webs drifting apart, bright where both are.
    let web_at = texel + lean * 2.0;
    let web = min(
        noise(web_at + vec2<f32>(time * 5.0, time * 3.0)).r,
        noise(web_at * 0.8 + vec2<f32>(-time * 4.0, time * 4.5) + 50.0).r,
    );
    let shimmer = (step(0.22, web) + step(0.42, web)) * sunlit * smoothstep(0.05, 0.3, deep) * exp(-deep * 0.9);
    bed = vec4<f32>(bed.rgb * (1.0 + 0.30 * shimmer), bed.a);

    // ---- foam: along the shore and round what stands in the water, and where it churns
    let lap = 0.05 + 0.035 * sin(time * 1.3 + noise(texel / 6.0).g * 9.0);
    let edge = deep + (streak.y - 0.5) * 0.09;
    var foam = step(edge, lap);
    // A second line that comes in with the wash and thins out.
    let wash = fract(time * 0.16 + noise(texel / 10.0).b * 1.3);
    let line = mix(0.40, 0.08, wash);
    foam = max(foam, step(abs(edge - line), 0.022) * step(noise(texel * 0.7 + 20.0).b, wash * 1.2) * (1.0 - churn));
    // Churned water: solid where it lands, breaking up into flecks that drift off.
    let froth = streak.x * 0.45 + streak.y * 0.4 + streak.z * 0.15;
    foam = max(foam, step(1.04 - churn, froth));
    // Foam has a lit top and a shaded side, like everything drawn here.
    let puff = mix(0.72, 1.0, step(0.98 - churn, froth) * step(0.40, streak.y));

    // ---- ripples: light and dark lines, long ones in the current, rings where it is calm
    let calm = 1.0 - running;
    let wavelet = min(noise(texel * vec2<f32>(0.75, 1.5) + lean + vec2<f32>(time * 3.0, time * 2.0)).r,
        noise(texel * vec2<f32>(0.9, 1.7) + vec2<f32>(-time * 4.0, time * 2.5) + 77.0).r);
    // Strands gather where the current's bands are bright, and the brightest shine.
    let strand = streak.z + (streak.x - 0.5) * 0.7 + (streak.y - 0.5) * 0.4;
    var crest = (0.55 * step(0.86, strand) + 0.75 * step(1.08, strand)) * running;
    crest += (0.6 * step(0.46, wavelet) + 0.6 * step(0.62, wavelet)) * calm;
    crest += rings(texel, time) * calm;
    let trough = step(streak.x, 0.30) * running;

    // ---- the water's own colour, lit like everything else
    let murk = 1.0 - dot(clear, vec3<f32>(0.2, 0.4, 0.4));
    let body = mix(SHALLOW, DEEP, smoothstep(0.2, 1.6, depth)) * (1.0 - 0.18 * trough);
    var lit = pbr_types::pbr_input_new();
    lit.frag_coord = in.position;
    lit.world_position = vec4<f32>(here, 1.0);
    lit.world_normal = vec3<f32>(0.0, 1.0, 0.0);
    lit.N = normalize(vec3<f32>(lean.x * 0.12, 1.0, lean.y * 0.12));
    lit.V = normalize(view.world_position - here);
    lit.flags = mesh[in.instance_index].flags;
    lit.material.base_color = vec4<f32>(mix(body * murk, FOAM * mix(1.0, puff, step(0.05, churn)), foam * 0.85), 1.0);
    lit.material.perceptual_roughness = 1.0;
    lit.material.reflectance = vec3<f32>(0.0);
    lit.material.flags |= pbr_types::STANDARD_MATERIAL_FLAGS_FOG_ENABLED_BIT;
    var color = apply_pbr_lighting(lit).rgb;
    color += bed.rgb * clear * (1.0 - 0.85 * foam);

    // ---- what it mirrors: the sky with its clouds, and whatever stands behind it
    let chunk = floor(texel / 2.0) * 2.0 + 1.0;
    let from_point = vec3<f32>(chunk.x / PX, level, chunk.y / PX);
    let tilt = normalize(vec3<f32>(lean.x * 0.045, 1.0, lean.y * 0.02));
    let look = normalize(from_point - view.world_position);
    var way = reflect(look, tilt);
    way.y = max(way.y, 0.05);
    let glance = pow(1.0 - clamp(-look.y, 0.0, 1.0), 2.0);
    let cloud = noise(chunk / 7.0 + lean * 1.5 + vec2<f32>(time * 0.35, time * 0.1)).g;
    var mirror = vec4<f32>(sky.rgb * (0.80 + 0.22 * step(0.55, cloud) + 0.22 * step(0.75, cloud)), 0.0);
    if params.z > 0.0 {
        let seen = mirrored(from_point, way);
        mirror = vec4<f32>(mix(mirror.rgb, seen.rgb, seen.a), seen.a);
    }
    let shine = mix(0.12, 0.75, glance) * mix(1.0, 1.9, mirror.a) * smoothstep(0.0, 0.25, deep) * (1.0 - foam);
    color = mix(color, mirror.rgb, clamp(shine, 0.0, 0.85));

    // ---- ripples and sparkles on top
    let gleam = sky.rgb * 0.22 + lights.directional_lights[0].color.rgb * view.exposure * 0.05 * sunlit;
    color += gleam * crest * (1.0 - foam) * smoothstep(0.03, 0.2, deep);
    let cell = floor(texel / 11.0);
    let twinkle = hash(cell + floor(time * 1.5 + hash(cell).x * 9.0) * 5.0);
    let star = abs(texel - (cell * 11.0 + 2.0 + floor(twinkle * 7.0)));
    let peak = 1.0 - abs(fract(time * 1.5 + hash(cell).x * 9.0) * 2.0 - 1.0);
    let arms = step(star.x + star.y, floor(peak * 2.4)) * step(min(star.x, star.y), 0.5);
    let bright = step(0.935, hash(cell + floor(time * 1.5 + hash(cell).x * 9.0) * 11.0).x);
    color += lights.directional_lights[0].color.rgb * view.exposure * 0.9 * arms * bright * sunlit * (1.0 - foam);

    var out = main_pass_post_lighting_processing(lit, vec4<f32>(color, 1.0));
    out = vec4<f32>(out.rgb * room_light(here, room_min, room_max), 1.0);
    return out;
}
