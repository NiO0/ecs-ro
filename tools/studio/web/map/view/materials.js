/**
 * Materials that look as the game's do, by the names the game knows them by (`src/world_curve.rs`): `sway_*` waves in the wind,
 * `*_cut` has holes and two sides, `leaf_*` and `pine*` are leaves, `waterfall*` runs, `glow_*` and `fire_cut` shine by themselves.
 */

import * as THREE from "three";
import { fileUrl } from "/shared/api.js";
import { GAME, TO_SUN, WATER_SKY, linear } from "./look.js";
import {
  LAMPS, fillFragment, fillVertex, ghostFragment, glowFragment, glowVertex, lineFragment, lineVertex, maskFragment, pickFragment, waterFragment, waterVertex, worldFragment, worldVertex,
} from "./shaders.js";

const KIT = "tools/studio/kit/";

/** A material's name without the `.001` Blender adds. */
export const plainName = (name) => name.replace(/\.\d{3}$/, "");
const isSway = (name) => name.startsWith("sway_");
const isCut = (name) => name.endsWith("_cut") || isSway(name);
const isLeaves = (name) => name.startsWith("leaf_") || name.startsWith("pine");
const isFalls = (name) => name.startsWith("waterfall");
const isUnlit = (name) => name.startsWith("glow_") || name === "fire_cut";
export const isWater = (name) => name.startsWith("water") && !isFalls(name);

export class Materials {
  constructor() {
    const light = (rgb, by) => new THREE.Vector3(...linear(rgb).map((v) => v * by));
    /** Shared by every material: changing a value changes it for all. */
    this.shared = {
      uBend: { value: 0 },
      /** Pieces are only drawn up to this high above where they stand; 0: whole. */
      uCut: { value: 0 },
      uTime: { value: 0 },
      /** 1: the ground is tinted by its height. */
      uHeights: { value: 0 },
      uToSun: { value: new THREE.Vector3(...TO_SUN) },
      uSun: { value: light(GAME.sunColor, GAME.sunIlluminance * GAME.exposure) },
      uAmbient: { value: light(GAME.ambientColor, GAME.ambientBrightness * GAME.exposure) },
      uFog: { value: new THREE.Vector2(100, 200) },
      uFogColor: { value: new THREE.Vector3(...linear(GAME.fogColor)) },
      uLampCount: { value: 0 },
      uLampAt: { value: Array.from({ length: LAMPS }, () => new THREE.Vector4()) },
      uLampColor: { value: Array.from({ length: LAMPS }, () => new THREE.Vector3()) },
      uRoomMin: { value: new THREE.Vector4(0, 0, 0, 9) },
      uRoomMax: { value: new THREE.Vector4(0, 0, 0, 0) },
      uSunMatrix: { value: new THREE.Matrix4() },
      uShadowTexel: { value: new THREE.Vector2(1 / 2048, 0.02) },
      uPicture: { value: null },
      uSize: { value: new THREE.Vector2(1, 1) },
      uSky: { value: new THREE.Vector3(...WATER_SKY) },
    };
    this.sun = { color: this.shared.uSun.value.clone(), ambient: this.shared.uAmbient.value.clone() };
    this.textures = new Map();
    this.made = new Map();
    this.loading = new Set();
    this.white = new THREE.DataTexture(new Uint8Array([180, 170, 160, 255]), 1, 1);
    this.white.colorSpace = THREE.SRGBColorSpace;
    this.white.needsUpdate = true;
  }

  /** Resolves once every picture asked for so far is there. */
  async ready() {
    while (this.loading.size) await Promise.all([...this.loading]);
  }

  /** A picture as a texture, once for everyone. @param {string} key @param {() => Promise<Blob>} load */
  texture(key, load, { cut = false, clamp = false, colours = true } = {}) {
    const known = this.textures.get(key);
    if (known) return known;
    const holder = { value: this.white };
    this.textures.set(key, holder);
    const job = (async () => {
      const image = await createImageBitmap(await load(), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
      const texture = new THREE.Texture(image);
      texture.flipY = false;
      texture.colorSpace = colours ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = colours ? THREE.NearestMipmapLinearFilter : THREE.NearestFilter;
      texture.generateMipmaps = colours;
      texture.anisotropy = 1;
      texture.wrapS = texture.wrapT = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
      texture.needsUpdate = true;
      holder.value = texture;
      holder.cut = cut;
    })()
      .catch((e) => console.warn(`The texture ${key} can't be shown: ${e.message}`))
      .finally(() => this.loading.delete(job));
    this.loading.add(job);
    return holder;
  }

  /** One of `art/textures`, another file of the project, or one of the kit, which comes with Studio. */
  fromFile(path, options) {
    return this.texture(path, async () => {
      const reply = await fetch(path.startsWith(KIT) ? `/kit/${path.slice(KIT.length)}` : fileUrl(path));
      if (!reply.ok) throw new Error(`there is no ${path}`);
      return reply.blob();
    }, options);
  }

  /**
   * The material a name stands for.
   * @param {string} name @param {{value: THREE.Texture}} map @param {string} [key] tells apart materials of the same name with other pictures
   */
  world(name, map, key = "") {
    const plain = plainName(name);
    const id = `${plain}|${key}`;
    if (this.made.has(id)) return this.made.get(id);
    const defines = {};
    if (isCut(plain)) defines.CUT = 1;
    if (isSway(plain)) defines.SWAY = 1;
    if (isLeaves(plain)) defines.LEAVES = 1;
    if (isFalls(plain)) defines.FALLS = 1;
    if (isUnlit(plain)) defines.UNLIT = 1;
    const material = this.solid(defines, { uMap: map }, isCut(plain));
    // Grass casts no shadow in the game: the shadow wouldn't sway.
    material.userData.casts = !isSway(plain) && !isUnlit(plain);
    material.userData.name = plain;
    this.made.set(id, material);
    return material;
  }

  /** The ground's own picture, as numbers of a palette. */
  painted(map, palette) {
    const material = this.solid({ PAINTED: 1 }, { uMap: { value: map }, uPalette: { value: palette } }, false);
    material.userData.casts = true;
    return material;
  }

  /** People and monsters: upright pictures lit like the ground. */
  sprite(map) {
    return this.solid({ CUT: 1, SPRITE: 1 }, { uMap: map }, true, true);
  }

  solid(defines, uniforms, twoSided, sprite = false) {
    const own = { ...THREE.UniformsUtils.clone(THREE.UniformsLib.lights), ...this.shared, ...uniforms };
    const material = new THREE.ShaderMaterial({
      defines, uniforms: own, vertexShader: worldVertex, fragmentShader: worldFragment, lights: !defines.UNLIT, vertexColors: !sprite,
      side: twoSided ? THREE.DoubleSide : THREE.FrontSide,
    });
    // Bevy's shadows are cast by the sides that are drawn.
    material.shadowSide = twoSided ? THREE.DoubleSide : THREE.FrontSide;
    material.userData = { defines, uniforms, twoSided, casts: false, variants: new Map() };
    return material;
  }

  /** The same shape and holes with another fragment shader. `kind`: "pick", "mask" or "ghost"; "faded" is the same, see-through (`blendAlpha`). */
  variant(material, kind) {
    const { defines, uniforms, twoSided, variants } = material.userData;
    if (!variants) return null;
    if (kind === "faded" && !variants.has(kind)) {
      const made = this.solid(defines, uniforms, twoSided);
      // The picture's alpha says how far away things are, so how solid this is can't be said there.
      Object.assign(made, {
        transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.ConstantAlphaFactor, blendDst: THREE.OneMinusConstantAlphaFactor,
        blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
      });
      variants.set(kind, made);
    }
    if (!variants.has(kind)) {
      const more = { pick: { uPick: { value: 0 } }, mask: { uMask: { value: new THREE.Vector4(1, 0, 0, 1) } }, ghost: { uGhost: { value: new THREE.Vector4(0.4, 0.8, 1, 0.25) } } }[kind];
      const made = new THREE.ShaderMaterial({
        defines: { ...defines, ...(kind === "pick" ? { PICK: 1, ...(defines.SPRITE ? { PICK_VERTEX: 1 } : {}) } : {}) },
        uniforms: { ...this.shared, ...uniforms, ...more },
        vertexShader: worldVertex,
        fragmentShader: { pick: pickFragment, mask: maskFragment, ghost: ghostFragment }[kind],
        vertexColors: material.vertexColors,
        side: twoSided ? THREE.DoubleSide : THREE.FrontSide,
        transparent: kind === "ghost",
      });
      variants.set(kind, made);
    }
    return variants.get(kind);
  }

  /** For the shadow map. */
  shadow(material) {
    const { variants, defines, uniforms, twoSided } = material.userData;
    if (!variants.has("shadow")) {
      const depth = new THREE.MeshDepthMaterial({ side: twoSided ? THREE.DoubleSide : THREE.FrontSide });
      if (defines.CUT) {
        depth.alphaTest = 0.5;
        depth.map = uniforms.uMap.value;
        // The picture may still be on its way.
        this.ready().then(() => ((depth.map = uniforms.uMap.value), (depth.needsUpdate = true)));
      }
      depth.onBeforeCompile = (shader) => {
        shader.uniforms.uCut = this.shared.uCut;
        shader.vertexShader = shader.vertexShader.replace("void main() {", "varying float vAbove;\nvoid main() {").replace("#include <project_vertex>", `
          mat4 placed = mat4(1.0);
          vAbove = -1000.0;
          #ifdef USE_INSTANCING
          placed = instanceMatrix;
          if (placed[0][3] > 2048.0) vAbove = (placed * vec4(transformed, 1.0)).y - (placed[0][3] - 4096.0);
          placed[0][3] = 0.0;
          #endif
          vec4 mvPosition = modelViewMatrix * placed * vec4(transformed, 1.0);
          gl_Position = projectionMatrix * mvPosition;`);
        shader.fragmentShader = shader.fragmentShader.replace("void main() {", "varying float vAbove;\nuniform float uCut;\nvoid main() {\nif (uCut > 0.0 && vAbove > uCut) discard;");
      };
      variants.set("shadow", depth);
    }
    return variants.get("shadow");
  }

  water(ripples) {
    return (this.waterMaterial ??= new THREE.ShaderMaterial({
      uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.lights), ...this.shared, uRipples: ripples },
      vertexShader: waterVertex, fragmentShader: waterFragment, lights: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    }));
  }

  /** Light added to what's behind it, or (`shade`) darkness over it. What's behind keeps its distance in the alpha. */
  glow(rgb, alpha, { radial = false, shade = false } = {}) {
    return new THREE.ShaderMaterial({
      defines: radial ? { RADIAL: 1 } : {},
      uniforms: { uBend: this.shared.uBend, uColor: { value: new THREE.Vector4(...rgb, alpha) } },
      vertexShader: glowVertex, fragmentShader: glowFragment, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: shade, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: shade ? THREE.OneMinusSrcAlphaFactor : THREE.OneFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
  }

  /** Lines of `width` pixels. `behind`: how much of them shows through solid things. */
  lines(width, behind = 0.25) {
    return new THREE.ShaderMaterial({
      uniforms: { uBend: this.shared.uBend, uPicture: this.shared.uPicture, uSize: this.shared.uSize, uWidth: { value: width }, uBehind: { value: behind } },
      vertexShader: lineVertex, fragmentShader: lineFragment, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    });
  }

  fills(behind = 0) {
    return new THREE.ShaderMaterial({
      uniforms: { uBend: this.shared.uBend, uPicture: this.shared.uPicture, uBehind: { value: behind } },
      vertexShader: fillVertex, fragmentShader: fillFragment, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    });
  }
}
