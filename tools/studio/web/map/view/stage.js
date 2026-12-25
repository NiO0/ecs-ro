/**
 * The 3D view: draws the map as the game would, then the tools' marks over it, and finds what's under the pointer.
 *
 * A frame: the sun's shadow map (only when something changed), everything solid, water over a copy of that (it looks through itself
 * and mirrors what's behind it), then the finished picture (bloom, blur and the game's colours), the line round what's chosen, and
 * the marks. What's solid leaves its distance in the picture's alpha; water, blur and marks ask it what is in front.
 */

import * as THREE from "three";
import { CameraRig } from "./camera.js";
import { BACKDROP, GAME, TO_SUN, distanceFor, linear, whiteBalance } from "./look.js";
import { Materials } from "./materials.js";
import { blurFragment, copyFragment, downFragment, finishFragment, outlineFragment, screenVertex, upFragment } from "./shaders.js";

/** What's drawn when. */
export const LAYER = { solid: 0, water: 1 };
const SHADOW_MAP = 2048;
const BLOOM_STEPS = 6;

export class Stage {
  /** @param {HTMLElement} host fills it and follows its size */
  constructor(host) {
    this.host = host;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "stage-canvas";
    host.prepend(this.canvas);
    const renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: false, powerPreference: "high-performance", preserveDrawingBuffer: false });
    this.renderer = renderer;
    renderer.autoClear = false;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.info.autoReset = false;
    this.scene = new THREE.Scene();
    this.scene.matrixAutoUpdate = false;
    /** Marks of the tools: over the finished picture, in plain colours. */
    this.marks = new THREE.Scene();
    this.rig = new CameraRig();
    this.materials = new Materials();
    this.materials.water(this.materials.fromFile("assets/textures/water_ripples.png", { colours: false }));

    this.sun = new THREE.DirectionalLight(0xffffff, 1);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP);
    this.sun.shadow.radius = 1;
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 400;
    // For the water too: it lies in shadows as in the game. And with other lights in each pass three.js would prepare every material anew twice in every frame.
    this.sun.layers.enable(LAYER.water);
    this.scene.add(this.sun, this.sun.target);
    this.materials.shared.uSunMatrix.value = this.sun.shadow.matrix;

    this.effects = { blur: true, bloom: true, vignette: true };
    this.lamps = [];
    this.masked = { chosen: [], hover: [] };
    this.frames = new Set();
    this.time = 0;
    this.quality = 1;
    this.costs = [];
    this.stats = { frame: 0, calls: 0, triangles: 0 };
    this.needsShadows = true;
    this.lastActive = performance.now();
    this.prepareScreens();
    this.watch = new ResizeObserver(() => this.resize());
    this.watch.observe(host);
    this.resize();
    this.running = true;
    const loop = (now) => {
      if (!this.running) return;
      requestAnimationFrame(loop);
      this.tick(now);
    };
    requestAnimationFrame(loop);
  }

  dispose() {
    this.running = false;
    this.watch.disconnect();
    this.renderer.dispose();
  }

  // ---------------------------------------------------------------- the loop

  /** Something is happening: draw every frame for a while. (At rest, half of them are enough for grass and water.) */
  wake() {
    this.lastActive = performance.now();
  }

  /** Content changed. */
  dirty({ shadows = false } = {}) {
    if (shadows) this.needsShadows = true;
    this.wake();
  }

  /** Calls something before every frame, with the seconds since the last one. @returns {() => void} stops it */
  onFrame(run) {
    this.frames.add(run);
    return () => this.frames.delete(run);
  }

  tick(now) {
    const idle = now - this.lastActive > 700;
    if (idle && (this.odd = !this.odd)) return;
    const since = now - (this.last ?? now);
    this.last = now;
    if (!this.size.width || document.hidden) return;
    const dt = Math.min(0.1, since / 1000);
    this.time += dt;
    const start = performance.now();
    if (this.rig.update(dt)) this.wake();
    for (const run of [...this.frames]) run(dt);
    this.render();
    this.watchCosts(since, performance.now() - start, idle);
  }

  /** Draws fewer pixels on a computer that can't keep up. */
  watchCosts(since, own, idle) {
    this.stats.frame = own;
    if (idle || since <= 0 || since > 1000) return;
    this.costs.push(since);
    if (this.costs.length < 45) return;
    const middle = this.costs.sort((a, b) => a - b)[22];
    this.costs = [];
    const before = this.quality;
    if (middle > 40) this.quality = Math.max(0.5, this.quality - 0.25);
    if (before !== this.quality) this.resize();
  }

  resize() {
    const box = this.host.getBoundingClientRect();
    const ratio = Math.min(2, devicePixelRatio || 1) * this.quality;
    const [width, height] = [Math.max(0, Math.round(box.width * ratio)), Math.max(0, Math.round(box.height * ratio))];
    this.size = { width, height, ratio, css: [box.width, box.height] };
    if (!width || !height) return;
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(width, height, false);
    this.rig.setSize(box.width, box.height);
    this.materials.shared.uSize.value.set(width, height);
    const half = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, generateMipmaps: false };
    for (const t of Object.values(this.targets ?? {})) for (const one of [t].flat()) one.dispose();
    const make = (w, h, more = {}) => new THREE.WebGLRenderTarget(w, h, { ...half, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, ...more });
    this.targets = {
      solid: make(width, height, { depthBuffer: true, samples: 4, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }),
      wet: make(width, height),
      blurred: make(width, height),
      sharp: make(width, height),
      mask: make(width, height, { type: THREE.UnsignedByteType, depthBuffer: false }),
      down: Array.from({ length: BLOOM_STEPS }, (_, i) => make(Math.max(1, width >> (i + 1)), Math.max(1, height >> (i + 1)))),
      up: Array.from({ length: BLOOM_STEPS }, (_, i) => make(Math.max(1, width >> (i + 1)), Math.max(1, height >> (i + 1)))),
    };
    this.wake();
  }

  // ---------------------------------------------------------------- a frame

  prepareScreens() {
    this.screenScene = new THREE.Scene();
    this.screenCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.screenMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.screenMesh.frustumCulled = false;
    this.screenScene.add(this.screenMesh);
    const pass = (fragmentShader, uniforms, more = {}) =>
      new THREE.ShaderMaterial({ vertexShader: screenVertex, fragmentShader, uniforms: Object.fromEntries(Object.entries(uniforms).map(([k, value]) => [k, { value }])), depthTest: false, depthWrite: false, ...more });
    const tones = new THREE.Data3DTexture(new Uint8Array(48 ** 3 * 4), 48, 48, 48);
    tones.minFilter = tones.magFilter = THREE.LinearFilter;
    tones.wrapS = tones.wrapT = tones.wrapR = THREE.ClampToEdgeWrapping;
    tones.unpackAlignment = 4;
    tones.needsUpdate = true;
    this.passes = {
      copy: pass(copyFragment, { uPicture: null }),
      down: pass(downFragment, { uPicture: null }),
      up: pass(upFragment, { uPicture: null, uOver: null, uShare: 0.6 }),
      blur: pass(blurFragment, { uPicture: null, uDistances: null, uWay: new THREE.Vector2(), uFocus: 0, uFocusFrom: 0, uBlur: 0, uLimits: new THREE.Vector2(GAME.sharpZone, GAME.maxBlur) }),
      finish: pass(finishFragment, {
        uPicture: null, uBloom: null, uBloomShare: GAME.bloom, uTones: tones, uBalance: new THREE.Matrix3().fromArray(whiteBalance(GAME.temperature)), uGrade: new THREE.Vector2(GAME.saturation, GAME.contrast), uVignette: 0,
      }),
      outline: pass(outlineFragment, { uMaskMap: null, uChosen: new THREE.Vector3(1, 0.8, 0.38), uHover: new THREE.Vector3(1, 0.96, 0.86), uWide: 2 }, { transparent: true }),
    };
    // Tony McMapface by Tomasz Stachowiak (MIT/Apache-2.0), the table Bevy uses, laid out as a strip of 48 squares.
    this.tones = (async () => {
      const image = await createImageBitmap(await (await fetch(new URL("tony_mc_mapface.png", import.meta.url))).blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
      const canvas = new OffscreenCanvas(image.width, image.height);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(image, 0, 0);
      const { data } = ctx.getImageData(0, 0, image.width, image.height);
      const out = tones.image.data;
      for (let b = 0; b < 48; b++) for (let g = 0; g < 48; g++) out.set(data.subarray((g * 48 * 48 + b * 48) * 4, (g * 48 * 48 + b * 48 + 48) * 4), (b * 48 * 48 + g * 48) * 4);
      tones.needsUpdate = true;
      this.wake();
    })();
  }

  screen(name, target, uniforms) {
    const material = this.passes[name];
    for (const [k, v] of Object.entries(uniforms)) material.uniforms[k].value = v;
    this.screenMesh.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.screenScene, this.screenCamera);
  }

  render() {
    const { renderer, rig, targets, materials } = this;
    const { camera } = rig;
    const { shared } = materials;
    renderer.info.reset();
    shared.uTime.value = this.time;
    shared.uBend.value = rig.now.curve * (1 - shared.uRoomMax.value.w);
    // The game's haze starts a little behind the player; seen from high up while building, it would only be in the way.
    if (rig.mode === "game") shared.uFog.value.set(rig.distance + GAME.fogStart, rig.distance + GAME.fogEnd);
    else shared.uFog.value.set(rig.distance + 60, rig.distance + 420);
    this.placeSun();
    this.placeLamps();

    renderer.setClearColor(0, 1);
    renderer.setRenderTarget(targets.solid);
    // The empty sky is as far away as can be, for water's reflections.
    const [r, g, b] = linear(rig.mode === "game" ? GAME.clearColor : BACKDROP).map((v) => v * (1 - shared.uRoomMax.value.w));
    const gl = renderer.getContext();
    renderer.state.buffers.color.setMask(true);
    renderer.state.buffers.depth.setMask(true);
    gl.clearBufferfv(gl.COLOR, 0, [r, g, b, 1000]);
    gl.clearBufferfv(gl.DEPTH, 0, [1]);
    camera.layers.set(LAYER.solid);
    renderer.shadowMap.needsUpdate = this.needsShadows;
    this.needsShadows = false;
    renderer.render(this.scene, camera);
    this.stats.calls = renderer.info.render.calls;
    this.stats.triangles = renderer.info.render.triangles;

    this.screen("copy", targets.wet, { uPicture: targets.solid.texture });
    shared.uPicture.value = targets.solid.texture;
    camera.layers.set(LAYER.water);
    renderer.render(this.scene, camera);
    camera.layers.set(LAYER.solid);

    let picture = targets.wet;
    const game = rig.mode === "game";
    if (this.effects.blur && game) {
      const lens = 0.01866 / 2 / Math.tan((rig.now.fov * Math.PI) / 360);
      const focus = rig.distance;
      const forward = new THREE.Vector3();
      camera.getWorldDirection(forward);
      const uniforms = {
        uDistances: targets.solid.texture, uFocus: focus, uFocusFrom: camera.position.y / Math.max(-forward.y, 1e-4),
        uBlur: ((lens * lens) / (0.01866 * GAME.fStops) / Math.max(focus - lens, 1e-6)) * this.size.height, uLimits: this.passes.blur.uniforms.uLimits.value.set(GAME.sharpZone, GAME.maxBlur * this.size.ratio),
      };
      const way = this.passes.blur.uniforms.uWay.value;
      this.screen("blur", targets.blurred, { ...uniforms, uPicture: picture.texture, uWay: way.set(1 / this.size.width, 0) });
      this.screen("blur", targets.sharp, { ...uniforms, uPicture: targets.blurred.texture, uWay: way.set(0, 1 / this.size.height) });
      picture = targets.sharp;
    }
    if (this.effects.bloom) {
      let from = picture;
      for (const to of targets.down) {
        this.screen("down", to, { uPicture: from.texture });
        from = to;
      }
      for (let i = BLOOM_STEPS - 2; i >= 0; i--) {
        this.screen("up", targets.up[i], { uPicture: from.texture, uOver: targets.down[i].texture, uShare: 0.55 });
        from = targets.up[i];
      }
    }
    this.screen("finish", null, {
      uPicture: picture.texture, uBloom: targets.up[0].texture, uBloomShare: this.effects.bloom ? GAME.bloom : 0, uVignette: this.effects.vignette && game ? GAME.vignette : 0,
    });
    this.drawOutline();
    renderer.setRenderTarget(null);
    renderer.render(this.marks, camera);
  }

  /** Fits the shadow map to what's in view, in whole steps of its pixels, so that edges don't crawl. */
  placeSun() {
    const { rig, sun, materials } = this;
    const { now } = rig;
    const aspect = rig.camera.aspect;
    const pitch = (Math.min(now.pitch, 89) * Math.PI) / 180;
    // How far the ground in view reaches from the middle, with room for what throws shadows into it.
    const deep = Math.min(now.height / Math.max(0.3, Math.sin(pitch)), now.height * 2.2);
    const reach = Math.min(150, Math.ceil((Math.hypot((now.height * aspect) / 2, deep / 2) * (rig.mode === "build" ? 1.35 : 1.1) + 7) / 4) * 4);
    const texel = (reach * 2) / SHADOW_MAP;
    const step = texel * 64;
    const [sx, sy, sz] = TO_SUN;
    // Sideways and up as the sun sees it.
    const long = Math.hypot(sx, sz);
    const [rx, rz] = [sz / long, -sx / long];
    const [ux, uy, uz] = [-sx * sy / long, long, (-sz * sy) / long];
    const a = Math.round((now.x * rx + now.z * rz) / step) * step;
    const b = Math.round((now.x * ux + now.y * uy + now.z * uz) / step) * step;
    const c = now.x * sx + now.y * sy + now.z * sz;
    const key = `${reach} ${a} ${b} ${Math.round(c / 20)}`;
    if (key === this.sunKey) return;
    this.sunKey = key;
    const depth = Math.round(c / 20) * 20;
    const middle = [rx * a + ux * b + sx * depth, uy * b + sy * depth, rz * a + uz * b + sz * depth];
    sun.target.position.set(...middle);
    sun.position.set(middle[0] + sx * 180, middle[1] + sy * 180, middle[2] + sz * 180);
    sun.updateMatrixWorld();
    sun.target.updateMatrixWorld();
    Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach });
    sun.shadow.camera.updateProjectionMatrix();
    materials.shared.uShadowTexel.value.set(1 / SHADOW_MAP, texel);
    this.needsShadows = true;
  }

  /** The lamps nearest to the middle of the view shine; there's room for forty. `lamps`: `{at, color, intensity, range}` */
  placeLamps() {
    const { shared } = this.materials;
    const { now } = this.rig;
    let list = this.lamps;
    const room = shared.uLampAt.value.length;
    if (list.length > room) list = [...list].sort((a, b) => Math.hypot(a.at[0] - now.x, a.at[2] - now.z) - Math.hypot(b.at[0] - now.x, b.at[2] - now.z)).slice(0, room);
    shared.uLampCount.value = list.length;
    list.forEach(({ at, color, intensity, range }, i) => {
      shared.uLampAt.value[i].set(...at, Math.max(range, 0.01));
      shared.uLampColor.value[i].set(...linear(color)).multiplyScalar((intensity / (4 * Math.PI)) * GAME.exposure);
    });
  }

  // ---------------------------------------------------------------- things in the scene

  /** Readies a mesh: who casts shadows, and with what. */
  prepare(mesh, { shadow = true } = {}) {
    mesh.castShadow = shadow && Boolean(mesh.material.userData.casts);
    mesh.receiveShadow = true;
    if (mesh.castShadow) mesh.customDepthMaterial = this.materials.shadow(mesh.material);
    // On the bent world things aren't where three.js believes them to be.
    mesh.frustumCulled = false;
    return mesh;
  }

  // ---------------------------------------------------------------- what's chosen

  /** @param {THREE.Mesh[]} chosen @param {THREE.Mesh[]} hover meshes of the scene, or copies of them that aren't in it */
  outline(chosen, hover) {
    this.masked = { chosen, hover };
    this.wake();
  }

  drawOutline() {
    const { chosen, hover } = this.masked;
    if (!chosen.length && !hover.length) return;
    const { renderer, targets, materials } = this;
    renderer.setRenderTarget(targets.mask);
    renderer.setClearColor(0, 0);
    renderer.clear(true, false, false);
    this.maskScene ??= Object.assign(new THREE.Scene(), { matrixAutoUpdate: false });
    for (const [meshes, colour] of [[hover, [0, 1, 0, 1]], [chosen, [1, 0, 0, 1]]]) {
      if (!meshes.length) continue;
      const kept = meshes.map((mesh) => {
        const before = [mesh, mesh.material, mesh.parent, mesh.layers.mask];
        const mask = materials.variant(mesh.material, "mask");
        if (mask) {
          mask.uniforms.uMask.value.set(...colour);
          mask.depthTest = false;
          mask.depthWrite = false;
          mesh.material = mask;
        }
        mesh.parent = this.maskScene;
        mesh.layers.mask = 1;
        return before;
      });
      this.maskScene.children = meshes;
      renderer.render(this.maskScene, this.rig.camera);
      this.maskScene.children = [];
      for (const [mesh, material, parent, layers] of kept) Object.assign(mesh, { material, parent }), (mesh.layers.mask = layers);
    }
    this.screen("outline", null, { uMaskMap: targets.mask.texture, uWide: 2 * this.size.ratio });
  }

  // ---------------------------------------------------------------- finding things

  /** Where a place on the screen is, from -1 to 1. @param {number} x @param {number} y in CSS pixels, from the page's corner */
  toView(x, y) {
    const box = this.canvas.getBoundingClientRect();
    return [((x - box.left) / box.width) * 2 - 1, 1 - ((y - box.top) / box.height) * 2];
  }

  /** The corners of the window on flat ground, for the small map. @returns {[number, number][]} */
  viewOnGround() {
    const { camera, now } = this.rig;
    const from = camera.position;
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([vx, vy]) => {
      const way = new THREE.Vector3(vx, vy, 0.5).unproject(camera).sub(from).normalize();
      // Over the horizon it ends somewhere far away.
      const t = Math.min(way.y < -1e-3 ? (now.y - from.y) / way.y : Infinity, 400);
      return [from.x + way.x * t, from.z + way.z * t];
    });
  }

  /** Where a point of the world is on the page. @returns {{x: number, y: number, seen: boolean, scale: number}} `scale`: pixels a unit has there */
  toPage(x, y, z) {
    const { camera } = this.rig;
    const p = new THREE.Vector3(x, y - this.drop(x, z), z).project(camera);
    const box = this.canvas.getBoundingClientRect();
    const distance = camera.position.distanceTo(new THREE.Vector3(x, y, z));
    return { x: box.left + ((p.x + 1) / 2) * box.width, y: box.top + ((1 - p.y) / 2) * box.height, seen: p.z < 1 && Math.abs(p.x) < 1.1 && Math.abs(p.y) < 1.1, scale: box.height / (2 * distance * Math.tan((camera.fov * Math.PI) / 360)) };
  }

  /** The way figures stand: upright, and stretched as in the game so that they look as tall from any height; seen from right above they lie. */
  figureUp() {
    const e = this.rig.camera.matrixWorld.elements;
    const level = Math.hypot(e[8], e[10]);
    if (this.rig.mode === "top") return level > 1e-3 ? [-e[8] / level, 0, -e[10] / level] : [0, 0, -1];
    return [0, 1 / Math.max(level, 0.25), 0];
  }

  /** How far the bent world has dropped at a place. */
  drop(x, z) {
    const { camera } = this.rig;
    const bend = this.materials.shared.uBend.value;
    if (!bend) return 0;
    const e = camera.matrixWorld.elements;
    const forward = [-e[8], -e[9], -e[10]];
    const flat = Math.hypot(forward[0], forward[2]);
    if (flat < 1e-4 || forward[1] > -1e-4) return 0;
    const t = camera.position.y / -forward[1];
    const d = ((x - camera.position.x - forward[0] * t) * forward[0] + (z - camera.position.z - forward[2] * t) * forward[2]) / flat;
    return bend * d * d;
  }

  /**
   * The point of the ground under a place on the page.
   * @param {(x: number, z: number) => number} height the ground's height at a point @param {{low?: number, high?: number}} [range]
   * @returns {{x: number, y: number, z: number} | null}
   */
  groundUnder(pageX, pageY, height, { low = -45, high = 45 } = {}) {
    const [vx, vy] = this.toView(pageX, pageY);
    const { camera } = this.rig;
    const from = camera.position;
    const way = new THREE.Vector3(vx, vy, 0.5).unproject(camera).sub(from).normalize();
    if (way.y > -1e-3) return null;
    const at = (t) => [from.x + way.x * t, from.y + way.y * t, from.z + way.z * t];
    /** How far a point of the ray is above the ground, on the bent world. */
    const above = (t) => {
      const [x, y, z] = at(t);
      return y + this.drop(x, z) - height(x, z);
    };
    let t = Math.max(0, (high - from.y) / way.y);
    const end = (low - from.y) / way.y;
    const step = 0.2 / Math.max(0.35, Math.hypot(way.x, way.z));
    let before = t;
    for (; t < end; t += Math.max(step, Math.min(above(t) * 0.35, 6))) {
      if (above(t) > 0) {
        before = t;
        continue;
      }
      let after = t;
      for (let i = 0; i < 18; i++) {
        const middle = (before + after) / 2;
        if (above(middle) > 0) before = middle;
        else after = middle;
      }
      const [x, y, z] = at(before);
      return { x, y: y + this.drop(x, z), z };
    }
    // Past the ground's end: on the plane at 0, so that brushes can still come near.
    const flat = -from.y / way.y;
    const [x, , z] = at(flat);
    return { x, y: 0, z };
  }

  /** The point of a level plane under a place on the page. */
  planeUnder(pageX, pageY, level) {
    return this.groundUnder(pageX, pageY, () => level, { low: level - 1 });
  }

  /**
   * What's drawn at a place on the page: every mesh with `userData.picks(index)` can be found.
   * @returns {{thing: any, mesh: THREE.Mesh} | null}
   */
  pick(pageX, pageY) {
    const { renderer, rig, materials } = this;
    const { camera } = rig;
    const [vx, vy] = this.toView(pageX, pageY);
    if (Math.abs(vx) > 1 || Math.abs(vy) > 1) return null;
    this.pickTarget ??= new THREE.WebGLRenderTarget(1, 1, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
    const [w, h] = this.size.css;
    camera.setViewOffset(w, h, ((vx + 1) / 2) * w - 0.5, ((1 - vy) / 2) * h - 0.5, 1, 1);
    const kept = [];
    const list = [];
    let next = 1;
    this.scene.traverseVisible((mesh) => {
      if (!mesh.isMesh || mesh.layers.mask !== 1) return;
      const variant = materials.variant(mesh.material, "pick");
      kept.push([mesh, mesh.material, mesh.onBeforeRender]);
      if (!variant || mesh.userData.unpickable) {
        mesh.visible = false;
        return;
      }
      const base = mesh.userData.picks ? next : 0;
      if (base) {
        const count = mesh.userData.pickCount?.() ?? mesh.count ?? 1;
        list.push([next, next + count, mesh]);
        next += count;
      }
      mesh.material = variant;
      const last = mesh.onBeforeRender;
      mesh.onBeforeRender = (...args) => {
        last.apply(mesh, args);
        // Ground hides what's behind it, and is no thing itself.
        variant.uniforms.uPick.value = base;
        variant.uniformsNeedUpdate = true;
      };
    });
    // Instances of what can't be picked would count on from 0.
    renderer.setRenderTarget(this.pickTarget);
    renderer.setClearColor(0, 0);
    renderer.clear();
    const shadows = renderer.shadowMap.needsUpdate;
    renderer.shadowMap.needsUpdate = false;
    renderer.render(this.scene, camera);
    renderer.shadowMap.needsUpdate = shadows;
    camera.clearViewOffset();
    for (const [mesh, material, before] of kept) Object.assign(mesh, { material, onBeforeRender: before, visible: true });
    const pixel = new Uint8Array(4);
    renderer.readRenderTargetPixels(this.pickTarget, 0, 0, 1, 1, pixel);
    renderer.setRenderTarget(null);
    if (!pixel[3]) return null;
    const id = pixel[0] + pixel[1] * 256 + pixel[2] * 65536;
    const found = list.find(([from, to]) => id >= from && id < to);
    if (!found) return null;
    const thing = found[2].userData.picks(id - found[0]);
    return thing ? { thing, mesh: found[2] } : null;
  }

  /** The picture as it is now, for a file or a thumbnail. */
  async snapshot(width, height) {
    this.render();
    const canvas = new OffscreenCanvas(width, height);
    const { width: w, height: h } = this.size;
    const scale = Math.max(width / w, height / h);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(this.canvas, (width - w * scale) / 2, (height - h * scale) / 2, w * scale, h * scale);
    return canvas.convertToBlob({ type: "image/png" });
  }
}

export { distanceFor };
