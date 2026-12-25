/**
 * The shaders of the 3D view: the game's (`assets/shaders/*.wgsl` and the parts of Bevy's lighting they use), written for WebGL.
 * What's drawn solid leaves its distance in the picture's alpha, as in the game: water and the marks of the tools look it up.
 */

/** Moves points of the bent world, and says how far the view's middle is. Works in both kinds of shader. */
export const BEND = /* glsl */ `
uniform float uBend;
vec3 lookingAlong() { return -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]); }
float focusDistance() { return cameraPosition.y / max(-lookingAlong().y, 1e-4); }
vec3 bend(vec3 p) {
  vec3 forward = lookingAlong();
  float flatness = length(forward.xz);
  if (uBend == 0.0 || flatness < 1e-4 || forward.y > -1e-4) return p;
  vec2 pivot = cameraPosition.xz + forward.xz * focusDistance();
  float d = dot(p.xz - pivot, forward.xz / flatness);
  return vec3(p.x, p.y - uBend * d * d, p.z);
}`;

/** How much of the sun reaches a point: the shadow map with soft edges. */
const SHADOW = /* glsl */ `
#if NUM_DIR_LIGHT_SHADOWS > 0
uniform sampler2DShadow directionalShadowMap[NUM_DIR_LIGHT_SHADOWS];
uniform mat4 uSunMatrix;
uniform vec2 uShadowTexel; // x: of the map, y: in units
float sunReaches(vec3 p, vec3 normal) {
  vec3 at = (uSunMatrix * vec4(p + normal * uShadowTexel.y * 1.8 + uToSun * 0.02, 1.0)).xyz;
  if (at.x <= 0.0 || at.y <= 0.0 || at.x >= 1.0 || at.y >= 1.0 || at.z >= 1.0) return 1.0;
  float t = uShadowTexel.x * 1.25;
  // Written out: a loop here makes the compiler complain.
  return 0.0
    + 0.0625 * texture(directionalShadowMap[0], at + vec3(-1.0, -1.0, 0.0) * t)
    + 0.125 * texture(directionalShadowMap[0], at + vec3(0.0, -1.0, 0.0) * t)
    + 0.0625 * texture(directionalShadowMap[0], at + vec3(1.0, -1.0, 0.0) * t)
    + 0.125 * texture(directionalShadowMap[0], at + vec3(-1.0, 0.0, 0.0) * t)
    + 0.25 * texture(directionalShadowMap[0], at + vec3(0.0, 0.0, 0.0) * t)
    + 0.125 * texture(directionalShadowMap[0], at + vec3(1.0, 0.0, 0.0) * t)
    + 0.0625 * texture(directionalShadowMap[0], at + vec3(-1.0, 1.0, 0.0) * t)
    + 0.125 * texture(directionalShadowMap[0], at + vec3(0.0, 1.0, 0.0) * t)
    + 0.0625 * texture(directionalShadowMap[0], at + vec3(1.0, 1.0, 0.0) * t);
}
#else
float sunReaches(vec3 p, vec3 normal) { return 1.0; }
#endif`;

export const LAMPS = 40;

/** Bevy's light on a rough surface: the sun, the sky and the lamps. */
const LIGHT = /* glsl */ `
uniform vec3 uToSun;
uniform vec3 uSun;
uniform vec3 uAmbient;
uniform int uLampCount;
uniform vec4 uLampAt[${LAMPS}];
uniform vec3 uLampColor[${LAMPS}];
uniform vec4 uRoomMin;
uniform vec4 uRoomMax;
uniform vec2 uFog;
uniform vec3 uFogColor;
${SHADOW}
float burley(float NdotV, float NdotL, float LdotH) {
  float f90 = 0.5 + 2.0 * LdotH * LdotH;
  return (1.0 + (f90 - 1.0) * pow(1.0 - NdotL, 5.0)) * (1.0 + (f90 - 1.0) * pow(1.0 - NdotV, 5.0)) / 3.14159265;
}
vec3 litBy(vec3 toLight, vec3 light, vec3 albedo, vec3 N, vec3 V) {
  float NdotL = clamp(dot(N, toLight), 0.0, 1.0);
  if (NdotL == 0.0) return vec3(0.0);
  float NdotV = max(dot(N, V), 0.0001);
  float LdotH = clamp(dot(toLight, normalize(toLight + V)), 0.0, 1.0);
  float shine = 0.04 * 0.5 / (3.14159265 * (NdotL + NdotV));
  return (albedo * burley(NdotV, NdotL, LdotH) + shine) * NdotL * light;
}
vec3 lampLight(vec3 p, vec3 albedo, vec3 N, vec3 V) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < uLampCount; i++) {
    vec3 to = uLampAt[i].xyz - p;
    float square = dot(to, to);
    float reach = uLampAt[i].w;
    float factor = square / (reach * reach);
    if (factor >= 1.0) continue;
    float fade = 1.0 - factor * factor;
    sum += litBy(to / sqrt(max(square, 1e-6)), uLampColor[i] * fade * fade / max(square, 0.0001), albedo, N, V);
  }
  return sum;
}
vec3 skyLight(vec3 albedo) { return (albedo * 0.4524 + 0.018) * uAmbient; }
vec3 throughAir(vec3 color, vec3 p) {
  return mix(color, uFogColor, clamp((distance(p, cameraPosition) - uFog.x) / (uFog.y - uFog.x), 0.0, 1.0));
}
// While the view is in a room, what's outside it fades to black.
float roomLight(vec3 p) {
  if (uRoomMax.w <= 0.0) return 1.0;
  float outside = length(max(max(uRoomMin.xyz - p, p - uRoomMax.xyz), vec3(0.0)));
  float glimpse = 0.3 * (1.0 - smoothstep(0.0, uRoomMin.w, outside));
  return mix(1.0, mix(1.0, glimpse, smoothstep(0.0, 0.35, outside)), uRoomMax.w);
}`;

// ---------------------------------------------------------------- solid things

export const worldVertex = /* glsl */ `
${BEND}
varying vec2 vUv;
varying vec3 vTint;
varying vec3 vWorld;
varying vec3 vNormalW;
varying float vAbove;
#ifdef SWAY
attribute float sway;
uniform float uTime;
#endif
#ifdef PICK
flat varying vec4 vPick;
uniform float uPick;
#ifdef PICK_VERTEX
attribute float pick;
#endif
#endif
void main() {
  vUv = uv;
  #ifdef USE_COLOR
  vTint = color.rgb;
  #else
  vTint = vec3(1.0);
  #endif
  mat4 world = modelMatrix;
  #ifdef USE_INSTANCING
  world = modelMatrix * instanceMatrix;
  #endif
  vec3 p = (world * vec4(position, 1.0)).xyz;
  vNormalW = normalize(mat3(world) * normal);
  // A matrix's unused corner says how high a piece stands (see things.js), for cutting tall ones off.
  vAbove = world[0][3] > 2048.0 ? p.y - (world[0][3] - 4096.0) : -1000.0;
  #ifdef SWAY
  float amount = 0.16 * sway * sway;
  float gust = 0.55 * sin(uTime * 1.4 - p.x * 0.35 - p.z * 0.22) + 0.35;
  float flutter = 0.25 * sin(uTime * 4.1 + p.x * 2.3 - p.z * 1.9);
  float push = (gust + flutter) * amount;
  p += vec3(push, 0.0, push * 0.4);
  #endif
  vWorld = p;
  #ifdef PICK
  float id = uPick;
  #ifdef USE_INSTANCING
  id += float(gl_InstanceID);
  #endif
  #ifdef PICK_VERTEX
  id += pick;
  #endif
  vPick = vec4(mod(id, 256.0), mod(floor(id / 256.0), 256.0), floor(id / 65536.0), 255.0) / 255.0;
  #endif
  gl_Position = projectionMatrix * viewMatrix * vec4(bend(p), 1.0);
}`;

/** Reads the surface's colour. `PAINTED`: numbers of a palette rather than colours. */
const SURFACE = /* glsl */ `
varying vec2 vUv;
varying vec3 vTint;
varying vec3 vWorld;
varying vec3 vNormalW;
varying float vAbove;
uniform float uCut;
uniform sampler2D uMap;
#ifdef PAINTED
uniform sampler2D uPalette;
vec3 painted(vec2 uv) {
  ivec2 size = textureSize(uMap, 0);
  ivec2 at = clamp(ivec2(floor(uv * vec2(size))), ivec2(0), size - 1);
  return texelFetch(uPalette, ivec2(int(texelFetch(uMap, at, 0).r * 255.0 + 0.5), 0), 0).rgb;
}
vec4 surface() {
  // Seen from far, a pixel covers several of the picture's: a few of them make it calm.
  vec2 dx = dFdx(vUv), dy = dFdy(vUv);
  vec2 size = vec2(textureSize(uMap, 0));
  vec3 found = vec3(0.0);
  if (max(length(dx * size), length(dy * size)) < 1.3) found = painted(vUv);
  else for (int j = 0; j < 3; j++) for (int i = 0; i < 3; i++) found += painted(vUv + dx * (float(i) - 1.0) * 0.34 + dy * (float(j) - 1.0) * 0.34) / 9.0;
  return vec4(found, 1.0);
}
#else
#ifdef FALLS
uniform float uTime;
#endif
#ifdef FALLS
vec4 surface() {
  // Whole pixels run down, so they stay crisp.
  float size = 128.0;
  return textureLod(uMap, vec2(vUv.x, (floor(vUv.y * size) + 0.5 - floor(uTime * 110.0)) / size), 0.0);
}
#elif defined(CUT)
vec4 surface() {
  // Smaller copies of a picture with holes lose their thin parts: count what's left for more.
  vec2 texel = vUv * vec2(textureSize(uMap, 0));
  vec2 a = dFdx(texel), b = dFdy(texel);
  float level = max(0.0, 0.5 * log2(max(max(dot(a, a), dot(b, b)), 1e-6)));
  vec4 found = texture2D(uMap, vUv);
  return vec4(found.rgb, found.a * (1.0 + level * 0.3));
}
#else
vec4 surface() {
  vec4 found = texture2D(uMap, vUv);
  return found;
}
#endif
#endif`;

/** Colours for heights while blocking out: blue below 0, orange to violet above. No ground has those. At 0 it keeps its own. */
const HEIGHTS = /* glsl */ `
uniform float uHeights;
vec3 byHeight(vec3 albedo, float y) {
  if (abs(y) < 0.02) return albedo;
  vec3 tint = y < 0.0
    ? mix(vec3(0.16, 0.48, 0.80), vec3(0.03, 0.10, 0.42), clamp(-y / 5.0, 0.0, 1.0))
    : y < 1.5 ? mix(vec3(0.95, 0.66, 0.22), vec3(0.92, 0.40, 0.08), y / 1.5)
    : y < 3.0 ? mix(vec3(0.92, 0.40, 0.08), vec3(0.78, 0.10, 0.08), (y - 1.5) / 1.5)
    : y < 6.0 ? mix(vec3(0.78, 0.10, 0.08), vec3(0.45, 0.05, 0.35), (y - 3.0) / 3.0)
    : mix(vec3(0.45, 0.05, 0.35), vec3(0.45, 0.40, 0.90), clamp((y - 6.0) / 6.0, 0.0, 1.0));
  // The ground's own drawing shows through as light and dark.
  float light = dot(albedo, vec3(0.3, 0.55, 0.15));
  return mix(albedo, tint * (0.55 + light * 2.2), 0.72 * min(1.0, abs(y) / 0.3) * uHeights);
}`;

export const worldFragment = /* glsl */ `
${BEND}
${SURFACE}
#ifdef PAINTED
${HEIGHTS}
#endif
#ifndef UNLIT
${LIGHT}
#else
uniform vec2 uFog;
uniform vec3 uFogColor;
#endif
void main() {
  if (uCut > 0.0 && vAbove > uCut) discard;
  vec4 found = surface();
  #ifdef CUT
  if (found.a < 0.5) discard;
  #endif
  vec3 albedo = found.rgb * vTint;
  #ifdef PAINTED
  albedo = byHeight(albedo, vWorld.y);
  #endif
  #ifndef CUT
  // The inside of a wall that was cut off.
  if (!gl_FrontFacing) albedo = vec3(0.09, 0.07, 0.08);
  #endif
  #ifdef UNLIT
  vec3 color = mix(albedo, uFogColor, clamp((distance(vWorld, cameraPosition) - uFog.x) / (uFog.y - uFog.x), 0.0, 1.0));
  #else
  vec3 N = normalize(vNormalW);
  vec3 V = normalize(cameraPosition - vWorld);
  float reaches;
  #ifdef LEAVES
  // Leaves are lit as one soft mass, and shaded only by what stands further off than their own crown.
  N = normalize(N + uToSun * 0.2);
  vec3 beyond = vWorld + uToSun * 5.0;
  vec3 across = normalize(cross(uToSun, vec3(0.31, 0.0, 0.95))) * 0.7;
  vec3 along = cross(uToSun, across);
  reaches = 0.25 * (sunReaches(beyond + across, N) + sunReaches(beyond - across, N) + sunReaches(beyond + along, N) + sunReaches(beyond - along, N));
  reaches = 1.0 - (1.0 - reaches) * 0.65;
  #else
  reaches = sunReaches(vWorld, N);
  #endif
  vec3 color = skyLight(albedo) + litBy(uToSun, uSun * reaches, albedo, N, V) + lampLight(vWorld, albedo, N, V);
  color = throughAir(color, vWorld) * roomLight(vWorld);
  #endif
  gl_FragColor = vec4(color, 1.0 / gl_FragCoord.w - focusDistance());
}`;

/** Which thing is where: its number instead of its colour. */
export const pickFragment = /* glsl */ `
${SURFACE}
flat varying vec4 vPick;
void main() {
  if (uCut > 0.0 && vAbove > uCut) discard;
  #ifdef CUT
  if (surface().a < 0.5) discard;
  #endif
  gl_FragColor = vPick;
}`;

/** Just that it's there, for the line drawn round what's chosen. */
export const maskFragment = /* glsl */ `
${SURFACE}
uniform vec4 uMask;
void main() {
  if (uCut > 0.0 && vAbove > uCut) discard;
  #ifdef CUT
  if (surface().a < 0.5) discard;
  #endif
  gl_FragColor = uMask;
}`;

/** A piece that isn't there yet: see-through, in the colour that says whether it fits. */
export const ghostFragment = /* glsl */ `
${SURFACE}
uniform vec4 uGhost;
void main() {
  vec4 found = surface();
  #ifdef CUT
  if (found.a < 0.5) discard;
  #endif
  vec3 N = normalize(vNormalW);
  vec3 color = found.rgb * vTint * (0.75 + 0.35 * clamp(dot(N, normalize(vec3(-0.35, 0.78, 0.5))), 0.0, 1.0));
  color = pow(color, vec3(1.0 / 2.2));
  gl_FragColor = vec4(mix(color, uGhost.rgb, uGhost.a), 0.8);
}`;

// ---------------------------------------------------------------- glows: warps, soft shadows

export const glowVertex = /* glsl */ `
${BEND}
varying vec2 vUv;
void main() {
  vUv = uv;
  vec4 p = modelMatrix * vec4(position, 1.0);
  #ifdef USE_INSTANCING
  p = modelMatrix * instanceMatrix * vec4(position, 1.0);
  #endif
  gl_Position = projectionMatrix * viewMatrix * vec4(bend(p.xyz), 1.0);
}`;
/** `RADIAL`: fading out from the middle. What's behind keeps its distance in the alpha. */
export const glowFragment = /* glsl */ `
uniform vec4 uColor;
varying vec2 vUv;
void main() {
  float a = uColor.a;
  #ifdef RADIAL
  float r = clamp(1.0 - length(vUv - 0.5) * 2.0, 0.0, 1.0);
  a *= r * r * (3.0 - 2.0 * r);
  #endif
  gl_FragColor = vec4(uColor.rgb, a);
}`;

// ---------------------------------------------------------------- water

export const waterVertex = /* glsl */ `
${BEND}
attribute vec2 flow;
attribute vec3 churn;
varying vec3 vWorld;
varying vec2 vFlow;
varying float vChurn;
void main() {
  mat4 world = modelMatrix;
  #ifdef USE_INSTANCING
  world = modelMatrix * instanceMatrix;
  #endif
  vec3 p = (world * vec4(position, 1.0)).xyz;
  vWorld = p;
  vFlow = flow;
  vChurn = clamp(1.0 - churn.r, 0.0, 1.0);
  gl_Position = projectionMatrix * viewMatrix * vec4(bend(p), 1.0);
}`;

export const waterFragment = /* glsl */ `
${BEND}
${LIGHT}
uniform float uTime;
uniform mat4 projectionMatrix;
uniform sampler2D uPicture;
uniform vec2 uSize;
uniform sampler2D uRipples;
uniform vec3 uSky;
varying vec3 vWorld;
varying vec2 vFlow;
varying float vChurn;

const float PX = 32.0;
const vec3 SHALLOW = vec3(0.090, 0.330, 0.330);
const vec3 DEEP = vec3(0.020, 0.095, 0.200);
const vec3 FOAM = vec3(0.80, 0.88, 0.90);
const vec3 MURK = vec3(2.3, 0.95, 0.80);
const float DEPTH_STEP = 0.16;

vec4 noise(vec2 texel) { return texelFetch(uRipples, ivec2(floor(texel)) & ivec2(127), 0); }
vec2 hash2(vec2 p) {
  vec2 q = fract(p * vec2(0.1031, 0.1030) + 0.137);
  vec2 r = q + dot(q, q.yx + 33.33);
  return fract(vec2((r.x + r.y) * r.x, (r.x + r.y) * r.y) * 7.13);
}
float dither(vec2 texel) {
  uvec2 p = uvec2(ivec2(texel) & ivec2(3));
  uint x = p.x ^ p.y;
  uint v = ((x & 1u) << 3u) | ((p.y & 1u) << 2u) | (x & 2u) | ((p.y & 2u) >> 1u);
  return (float(v) + 0.5) / 16.0;
}
vec3 onScreen(vec3 p) {
  vec4 clip = projectionMatrix * viewMatrix * vec4(bend(p), 1.0);
  return vec3(clip.xy / clip.w * 0.5 + 0.5, clip.w - focusDistance());
}
vec4 picture(vec2 uv) { return texelFetch(uPicture, ivec2(clamp(uv, vec2(0.0), vec2(0.9999)) * uSize), 0); }

const float CARRY = 2.6;
struct Carried { vec2 one; vec2 two; float turn; };
Carried carry(vec2 texel, vec2 drift, float time) {
  float phase = time / CARRY + noise(texel / 9.0).b * 0.6;
  float a = fract(phase);
  float b = fract(phase + 0.5);
  Carried o;
  o.one = texel - round(drift * a * CARRY) + floor(phase) * vec2(37.0, 71.0);
  o.two = texel - round(drift * b * CARRY) + floor(phase + 0.5) * vec2(53.0, 29.0) + 64.0;
  o.turn = abs(a * 2.0 - 1.0);
  return o;
}
vec3 streaks(Carried c, vec2 along) {
  vec3 one = vec3(0.0), two = vec3(0.0);
  for (int i = -3; i <= 3; i++) {
    vec2 away = along * float(i);
    one += noise(c.one + away).gba;
    two += noise(c.two + away).gba;
  }
  vec3 mixed = mix(one, two, c.turn) / 7.0 - 0.5;
  float flatter = sqrt(c.turn * c.turn + (1.0 - c.turn) * (1.0 - c.turn));
  return mixed / flatter * vec3(1.0, 1.0, mix(1.0, 2.2, step(0.1, dot(along, along)))) + 0.5;
}
float rings(vec2 texel, float time) {
  float size = 104.0;
  vec2 cell = floor(texel / size);
  vec2 chance = hash2(cell + 3.0);
  float beat = time / (5.0 + 4.0 * chance.y) + chance.x * 7.0;
  vec2 spot = (cell + 0.3 + 0.4 * hash2(cell + floor(beat) * 17.0)) * size;
  float age = fract(beat) * 3.2;
  if (age > 1.0) return 0.0;
  float d = length(texel + 0.5 - spot);
  float radius = 3.0 + age * 24.0;
  float ring = step(abs(d - radius), 0.75) + step(abs(d - radius * 0.55), 0.6) * step(age, 0.6);
  return ring * ceil((1.0 - age) * 3.0) / 3.0;
}
vec4 mirrored(vec3 fromPoint, vec3 way) {
  float near = 0.0, far = 0.0;
  for (int i = 1; i <= 18; i++) {
    far = 0.12 + 0.028 * float(i * i) + 0.12 * float(i);
    vec3 at = onScreen(fromPoint + way * far);
    if (at.y > 1.0 || at.x < 0.0 || at.x > 1.0) return vec4(0.0);
    if (at.z - picture(at.xy).a > 0.0) {
      float low = near, high = far;
      for (int j = 0; j < 4; j++) {
        float middle = 0.5 * (low + high);
        vec3 there = onScreen(fromPoint + way * middle);
        if (there.z > picture(there.xy).a) high = middle; else low = middle;
      }
      vec3 hit = onScreen(fromPoint + way * high);
      vec4 seen = picture(hit.xy);
      if (hit.z - seen.a < 0.45) return vec4(seen.rgb, 1.0 - smoothstep(7.0, 12.0, high));
    }
    near = far;
  }
  return vec4(0.0);
}

void main() {
  float time = floor(uTime * 12.0) / 12.0;
  vec2 texel = floor(vWorld.xz * PX);
  float level = vWorld.y;
  vec3 here = vec3((texel.x + 0.5) / PX, level, (texel.y + 0.5) / PX);
  // Nothing solid was drawn here by this pass, so what's in front has to be asked of the picture.
  float ownDistance = 1.0 / gl_FragCoord.w - focusDistance();
  if (texelFetch(uPicture, ivec2(gl_FragCoord.xy), 0).a < ownDistance - 0.02) discard;

  vec2 flow = vFlow;
  float churn = vChurn;
  float speed = length(flow);
  float running = smoothstep(0.08, 0.5, speed);
  Carried carried = carry(texel, flow * PX, time);
  vec2 along = flow / max(speed, 1e-3) * 2.6 * running;
  vec3 streak = streaks(carried, along);
  vec2 sway = vec2(
    noise(texel * 0.5 + vec2(time * 5.0, time * 2.0)).g + noise(texel * 0.5 - vec2(time * 3.0, -time * 4.0)).b,
    noise(texel * 0.5 + vec2(-time * 4.0, time * 3.0) + 40.0).g + noise(texel * 0.5 + vec2(time * 2.0, -time * 5.0) + 90.0).b) - 1.0;
  vec2 lean = round((sway + (streak.xy - 0.5) * running * 1.5) * 4.0) / 4.0;

  vec3 onTop = onScreen(here);
  float down = -lookingAlong().y;
  vec4 bed = picture(onScreen(here + vec3(lean.x, 0.0, lean.y) * 0.07).xy);
  if (bed.a < onTop.z) bed = picture(onTop.xy);
  if (bed.a < onTop.z) bed = texelFetch(uPicture, ivec2(gl_FragCoord.xy), 0);
  float deep = max(bed.a - onTop.z, 0.0) * down;
  float depth = floor(deep / DEPTH_STEP + dither(texel)) * DEPTH_STEP;
  vec3 clear = exp(-MURK * (depth + 0.04));

  float sunlit = sunReaches(here, vec3(0.0, 1.0, 0.0));
  vec2 webAt = texel + lean * 2.0;
  float web = min(noise(webAt + vec2(time * 5.0, time * 3.0)).r, noise(webAt * 0.8 + vec2(-time * 4.0, time * 4.5) + 50.0).r);
  float shimmer = (step(0.22, web) + step(0.42, web)) * sunlit * smoothstep(0.05, 0.3, deep) * exp(-deep * 0.9);
  bed.rgb *= 1.0 + 0.30 * shimmer;

  float lap = 0.05 + 0.035 * sin(time * 1.3 + noise(texel / 6.0).g * 9.0);
  float edge = deep + (streak.y - 0.5) * 0.09;
  float foam = step(edge, lap);
  float wash = fract(time * 0.16 + noise(texel / 10.0).b * 1.3);
  float line = mix(0.40, 0.08, wash);
  foam = max(foam, step(abs(edge - line), 0.022) * step(noise(texel * 0.7 + 20.0).b, wash * 1.2) * (1.0 - churn));
  float froth = streak.x * 0.45 + streak.y * 0.4 + streak.z * 0.15;
  foam = max(foam, step(1.04 - churn, froth));
  float puff = mix(0.72, 1.0, step(0.98 - churn, froth) * step(0.40, streak.y));

  float calm = 1.0 - running;
  float wavelet = min(noise(texel * vec2(0.75, 1.5) + lean + vec2(time * 3.0, time * 2.0)).r, noise(texel * vec2(0.9, 1.7) + vec2(-time * 4.0, time * 2.5) + 77.0).r);
  float strand = streak.z + (streak.x - 0.5) * 0.7 + (streak.y - 0.5) * 0.4;
  float crest = (0.55 * step(0.86, strand) + 0.75 * step(1.08, strand)) * running;
  crest += (0.6 * step(0.46, wavelet) + 0.6 * step(0.62, wavelet)) * calm;
  crest += rings(texel, time) * calm;
  float trough = step(streak.x, 0.30) * running;

  float murk = 1.0 - dot(clear, vec3(0.2, 0.4, 0.4));
  vec3 body = mix(SHALLOW, DEEP, smoothstep(0.2, 1.6, depth)) * (1.0 - 0.18 * trough);
  vec3 albedo = mix(body * murk, FOAM * mix(1.0, puff, step(0.05, churn)), foam * 0.85);
  vec3 N = normalize(vec3(lean.x * 0.12, 1.0, lean.y * 0.12));
  vec3 V = normalize(cameraPosition - here);
  vec3 color = albedo * 0.4524 * uAmbient + litBy(uToSun, uSun * sunlit, albedo, N, V) + lampLight(here, albedo, N, V);
  color += bed.rgb * clear * (1.0 - 0.85 * foam);

  vec2 chunk = floor(texel / 2.0) * 2.0 + 1.0;
  vec3 fromPoint = vec3(chunk.x / PX, level, chunk.y / PX);
  vec3 tilt = normalize(vec3(lean.x * 0.045, 1.0, lean.y * 0.02));
  vec3 look = normalize(fromPoint - cameraPosition);
  vec3 way = reflect(look, tilt);
  way.y = max(way.y, 0.05);
  float glance = pow(1.0 - clamp(-look.y, 0.0, 1.0), 2.0);
  float cloud = noise(chunk / 7.0 + lean * 1.5 + vec2(time * 0.35, time * 0.1)).g;
  vec4 mirror = vec4(uSky * (0.80 + 0.22 * step(0.55, cloud) + 0.22 * step(0.75, cloud)), 0.0);
  vec4 seen = mirrored(fromPoint, way);
  mirror = vec4(mix(mirror.rgb, seen.rgb, seen.a), seen.a);
  float shine = mix(0.12, 0.75, glance) * mix(1.0, 1.9, mirror.a) * smoothstep(0.0, 0.25, deep) * (1.0 - foam);
  color = mix(color, mirror.rgb, clamp(shine, 0.0, 0.85));

  vec3 gleam = uSky * 0.22 + uSun * 0.05 * sunlit;
  color += gleam * crest * (1.0 - foam) * smoothstep(0.03, 0.2, deep);
  vec2 cell = floor(texel / 11.0);
  vec2 twinkle = hash2(cell + floor(time * 1.5 + hash2(cell).x * 9.0) * 5.0);
  vec2 star = abs(texel - (cell * 11.0 + 2.0 + floor(twinkle * 7.0)));
  float peak = 1.0 - abs(fract(time * 1.5 + hash2(cell).x * 9.0) * 2.0 - 1.0);
  float arms = step(star.x + star.y, floor(peak * 2.4)) * step(min(star.x, star.y), 0.5);
  float bright = step(0.935, hash2(cell + floor(time * 1.5 + hash2(cell).x * 9.0) * 11.0).x);
  color += uSun * 0.9 * arms * bright * sunlit * (1.0 - foam);

  gl_FragColor = vec4(throughAir(color, here) * roomLight(here), ownDistance);
}`;

// ---------------------------------------------------------------- the finished picture

export const screenVertex = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

export const copyFragment = /* glsl */ `
uniform sampler2D uPicture;
void main() { gl_FragColor = texelFetch(uPicture, ivec2(gl_FragCoord.xy), 0); }`;

/** Halves a picture, for bloom. */
export const downFragment = /* glsl */ `
uniform sampler2D uPicture;
varying vec2 vUv;
void main() {
  vec2 t = 1.0 / vec2(textureSize(uPicture, 0));
  vec3 sum = texture2D(uPicture, vUv).rgb * 0.25;
  sum += 0.125 * (texture2D(uPicture, vUv + t * vec2(-1, -1)).rgb + texture2D(uPicture, vUv + t * vec2(1, -1)).rgb + texture2D(uPicture, vUv + t * vec2(-1, 1)).rgb + texture2D(uPicture, vUv + t).rgb);
  sum += 0.0625 * (texture2D(uPicture, vUv + t * vec2(-2, 0)).rgb + texture2D(uPicture, vUv + t * vec2(2, 0)).rgb + texture2D(uPicture, vUv + t * vec2(0, -2)).rgb + texture2D(uPicture, vUv + t * vec2(0, 2)).rgb);
  gl_FragColor = vec4(min(sum, vec3(64.0)), 1.0);
}`;
/** Doubles one again, over the next bigger one. */
export const upFragment = /* glsl */ `
uniform sampler2D uPicture;
uniform sampler2D uOver;
uniform float uShare;
varying vec2 vUv;
void main() {
  vec2 t = 1.0 / vec2(textureSize(uPicture, 0));
  vec3 sum = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) sum += texture2D(uPicture, vUv + t * vec2(x, y)).rgb * float((2 - abs(x)) * (2 - abs(y))) / 16.0;
  gl_FragColor = vec4(mix(texture2D(uOver, vUv).rgb, sum, uShare), 1.0);
}`;

/** The blur in front of and behind the player: `uWay` across, then down. */
export const blurFragment = /* glsl */ `
uniform sampler2D uPicture;
uniform sampler2D uDistances;
uniform vec2 uWay;
uniform float uFocus;
uniform float uFocusFrom;
uniform float uBlur;
uniform vec2 uLimits; // the sharp zone, the widest blur in pixels
varying vec2 vUv;
void main() {
  vec4 own = texture2D(uPicture, vUv);
  float depth = texelFetch(uDistances, ivec2(gl_FragCoord.xy), 0).a + uFocusFrom;
  float outside = max(abs(depth - uFocus) - uLimits.x, 0.0);
  float size = clamp(uBlur * outside / max(depth, 1.0), 0.0, uLimits.y);
  if (size < 0.6) { gl_FragColor = own; return; }
  float sigma = size * 0.25;
  float reach = ceil(sigma * 2.5);
  vec3 sum = own.rgb;
  float all = 1.0;
  for (float i = 1.0; i <= 8.0; i += 1.0) {
    if (i > reach) break;
    float w = exp(-0.5 * i * i / (sigma * sigma));
    sum += w * (textureLod(uPicture, vUv + uWay * i, 0.0).rgb + textureLod(uPicture, vUv - uWay * i, 0.0).rgb);
    all += 2.0 * w;
  }
  gl_FragColor = vec4(sum / all, own.a);
}`;

/** Light to colours as the game does it: bloom, vignette, white balance, saturation and contrast, then Tony McMapface's table. */
export const finishFragment = /* glsl */ `
precision highp sampler3D;
uniform sampler2D uPicture;
uniform sampler2D uBloom;
uniform float uBloomShare;
uniform sampler3D uTones;
uniform mat3 uBalance;
uniform vec2 uGrade; // saturation, contrast
uniform float uVignette;
uniform float uEdges;
varying vec2 vUv;
vec3 tones(vec3 light) {
  vec3 color = mix(light, texture2D(uBloom, vUv).rgb, uBloomShare);
  float away = length(vUv - 0.5) / 0.85;
  color *= 1.0 - (1.0 - pow(clamp(1.0 - away * away, 0.0, 1.0), 5.0)) * uVignette;
  color = max(uBalance * max(color, vec3(0.0)), vec3(0.0));
  float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
  color = luma + uGrade.x * (color - luma);
  color = max(0.5 + (color - 0.5) * uGrade.y, vec3(0.0));
  return texture(uTones, color / (color + 1.0) * (47.0 / 48.0) + 0.5 / 48.0).rgb;
}
void main() { gl_FragColor = vec4(tones(texture2D(uPicture, vUv).rgb), 1.0); }`;

/** A line round what's chosen (red channel) and what the pointer is on (green). */
export const outlineFragment = /* glsl */ `
uniform sampler2D uMaskMap;
uniform vec3 uChosen;
uniform vec3 uHover;
uniform float uWide;
varying vec2 vUv;
void main() {
  vec2 t = uWide / vec2(textureSize(uMaskMap, 0));
  vec4 own = texture2D(uMaskMap, vUv);
  vec4 most = vec4(0.0);
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 0.5235988;
    most = max(most, texture2D(uMaskMap, vUv + vec2(cos(a), sin(a)) * t));
  }
  float chosen = most.r * (1.0 - own.r);
  float hover = most.g * (1.0 - own.g) * (1.0 - chosen);
  float inside = own.r * 0.10 + own.g * 0.07;
  float a = max(max(chosen, hover * 0.85), inside);
  if (a < 0.01) discard;
  gl_FragColor = vec4(chosen > 0.4 || own.r > 0.5 ? uChosen : uHover, a);
}`;

// ---------------------------------------------------------------- marks on the map

/** Lines of the same width however far they are. Each is a thin box of two points: `from`, `to`, with their colour. */
export const lineVertex = /* glsl */ `
${BEND}
attribute vec3 from;
attribute vec3 to;
attribute vec4 tint;
uniform vec2 uSize;
uniform float uWidth;
varying vec4 vColor;
varying vec2 vEdge;
void main() {
  vec4 a = projectionMatrix * viewMatrix * vec4(bend(from), 1.0);
  vec4 b = projectionMatrix * viewMatrix * vec4(bend(to), 1.0);
  vec2 way = (b.xy / b.w - a.xy / a.w) * uSize;
  way = length(way) < 1e-5 ? vec2(1.0, 0.0) : normalize(way);
  vec4 p = mix(a, b, position.x);
  vec2 off = (vec2(-way.y, way.x) * position.y + way * (position.x * 2.0 - 1.0) * 0.5) * (uWidth + 1.0);
  p.xy += off / uSize * p.w;
  vColor = tint;
  vEdge = vec2(position.y * (uWidth + 1.0), uWidth);
  gl_Position = p;
}`;
/** Marks that something solid hides are still seen faintly. */
const HIDDEN = /* glsl */ `
uniform sampler2D uPicture;
uniform float uBehind;
float shown(float slack) {
  float distance = 1.0 / gl_FragCoord.w - focusDistance();
  float solid = texelFetch(uPicture, ivec2(gl_FragCoord.xy), 0).a;
  return solid + slack < distance ? uBehind : 1.0;
}`;
export const lineFragment = /* glsl */ `
${BEND}
${HIDDEN}
varying vec4 vColor;
varying vec2 vEdge;
void main() {
  float a = vColor.a * clamp(vEdge.y * 0.5 + 0.5 - abs(vEdge.x) * 0.5, 0.0, 1.0) * shown(0.25);
  if (a < 0.01) discard;
  gl_FragColor = vec4(vColor.rgb, a);
}`;
export const fillVertex = /* glsl */ `
${BEND}
attribute vec4 tint;
varying vec4 vColor;
void main() {
  vColor = tint;
  gl_Position = projectionMatrix * viewMatrix * vec4(bend((modelMatrix * vec4(position, 1.0)).xyz), 1.0);
}`;
export const fillFragment = /* glsl */ `
${BEND}
${HIDDEN}
varying vec4 vColor;
void main() {
  float a = vColor.a * shown(0.25);
  if (a < 0.01) discard;
  gl_FragColor = vec4(vColor.rgb, a);
}`;
