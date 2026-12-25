import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addInBetweens, ANIMATIONS, BONES, defaultCharacter, defaultPalette, flatten, frameList, fullPose, HANDLES, jointPositions,
  lerpPose, makeAnimation, makeRamp, mirrorPose, moveJoint, PARTS, PRESETS, renderFrame, renderSheet, VIEW_SETS,
} from '../lib/rig/index.js';

const ALL_VIEWS = ['S', 'SW', 'W', 'NW', 'N', 'NE', 'E', 'SE'];
const CLOTHES = [{ type: 'trousers' }, { type: 'boots' }, { type: 'shirt' }, { type: 'tunic' }, { type: 'belt' }, { type: 'cape' }, { type: 'gloves' }, { type: 'hair_long' }];

/** First and last used column and row, and how many pixels. */
function box({ rgba, width, height }) {
  let [x0, y0, x1, y1, count] = [width, height, -1, -1, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!rgba[(y * width + x) * 4 + 3]) continue;
      count++;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
  return { x0, y0, x1, y1, count };
}

const picture = (frame) => ({ rgba: flatten(frame), width: frame.width, height: frame.height });

function* everyFrame() {
  for (const e of frameList()) yield e;
}

test('the game gets every animation it asks for, with the right view sets', () => {
  const five = ['idle', 'walk', 'sit'];
  for (const name of ['idle', 'walk', 'sit', 'stance', 'attack', 'attack_sword', 'attack_rod', 'attack_bow', 'cast', 'hurt', 'dead']) {
    const a = ANIMATIONS[name];
    assert.ok(a, name);
    assert.equal(a.views, five.includes(name) ? 'Five' : 'Two', name);
    assert.ok(a.frames.length > 0 && a.fps > 0, name);
    if (a.hit_frame !== null) assert.ok(a.hit_frame < a.frames.length, name);
  }
  assert.equal(ANIMATIONS.walk.frames.length, 8);
  assert.equal(ANIMATIONS.stance.frames.length, 6);
});

test('poses are plain data', () => {
  for (const name in ANIMATIONS) assert.deepEqual(JSON.parse(JSON.stringify(ANIMATIONS[name])), ANIMATIONS[name], name);
  const c = defaultCharacter('man');
  assert.deepEqual(JSON.parse(JSON.stringify(c)), c);
});

test('the same input gives the same pixels, whatever was drawn before', () => {
  const options = { body: 'woman', view: 'SW', pose: ANIMATIONS.walk.frames[3], parts: CLOTHES };
  const a = renderFrame(options);
  renderFrame({ body: 'stocky', view: 'N', pose: ANIMATIONS.dead.frames[0], parts: [{ type: 'robe' }, { type: 'helmet' }] });
  const b = renderFrame(options);
  assert.deepEqual(a.layers.map((l) => l.id), b.layers.map((l) => l.id));
  a.layers.forEach((l, i) => assert.deepEqual(l.rgba, b.layers[i].rgba, l.id));
  assert.deepEqual(a.anchors, b.anchors);
});

for (const preset in PRESETS) {
  test(`${preset}: every frame fits on the canvas, with solid pixels and few colours`, () => {
    for (const e of everyFrame()) {
      const frame = renderFrame({ body: preset, pose: e.pose, view: e.view, parts: CLOTHES });
      const b = box(picture(frame));
      assert.ok(b.count > 700, `${e.key}: only ${b.count} px`);
      assert.ok(b.x0 > 0 && b.y0 > 0 && b.x1 < frame.width - 1 && b.y1 < frame.height - 1, `${e.key} touches the edge: ${JSON.stringify(b)}`);
      for (const layer of frame.layers) {
        const colours = new Set();
        for (let i = 0; i < layer.rgba.length; i += 4) {
          const alpha = layer.rgba[i + 3];
          assert.ok(alpha === 0 || alpha === 255, `${e.key} ${layer.id}: half-transparent pixel`);
          if (alpha) colours.add((layer.rgba[i] << 16) | (layer.rgba[i + 1] << 8) | layer.rgba[i + 2]);
        }
        assert.ok(colours.size <= 28, `${e.key} ${layer.id}: ${colours.size} colours`);
      }
      for (const [name, a] of Object.entries(frame.anchors)) {
        assert.ok(a.x >= 0 && a.y >= 0 && a.x < frame.width && a.y < frame.height, `${e.key}: ${name} at ${a.x}, ${a.y}`);
        assert.equal(typeof a.behind, 'boolean');
      }
    }
  });
}

test('held items and hats stay on the canvas in the animations made for them', () => {
  // Drawn on a bigger canvas, so what would be cut off can be counted. The tall body is the known
  // exception: a staff held up may lose a few pixels, see README.md.
  const canvas = { width: 256, height: 256, ground: [128, 180] };
  const own = ['attack', 'attack_sword', 'attack_rod', 'attack_bow', 'cast'];
  const uses = { sword: ['attack', 'attack_sword'], dagger: ['attack', 'attack_sword'], rod: ['attack', 'attack_rod', 'cast'], bow: ['attack_bow'], shield: own, hat: own, helmet: own };
  for (const type in uses) {
    for (const body in PRESETS) {
      for (const e of everyFrame()) {
        if (['idle', 'walk'].includes(e.animation) || (own.includes(e.animation) && !uses[type].includes(e.animation))) continue;
        const b = box(picture(renderFrame({ body, pose: e.pose, view: e.view, canvas, parts: [{ type }] })));
        const over = Math.max(64 - b.x0, 64 - b.y0, b.x1 - 191, b.y1 - 191);
        assert.ok(over <= (body === 'tall' ? 4 : body === 'stocky' ? 1 : 0), `${type} ${body} ${e.key}: ${over} px outside`);
      }
    }
  }
});

test('anchors are whole pixels, and say which hand is in front', () => {
  for (const e of everyFrame()) {
    const { anchors } = renderFrame({ pose: e.pose, view: e.view });
    for (const k of ['neck', 'head', 'handR', 'handL']) assert.ok(Number.isInteger(anchors[k].x) && Number.isInteger(anchors[k].y), `${e.key} ${k}`);
  }
  const at = (view) => renderFrame({ pose: ANIMATIONS.idle.frames[0], view }).anchors;
  assert.deepEqual([at('S').handR.behind, at('S').handL.behind], [false, false], 'from the front both hands are in front');
  assert.deepEqual([at('W').handR.behind, at('W').handL.behind], [true, false], 'facing west the right hand is on the far side');
  assert.deepEqual([at('E').handR.behind, at('E').handL.behind], [true, false], 'east is the mirror image, as the game draws it');
});

test('standing bodies stand on the ground line in every view, at the height asked for', () => {
  for (const preset in PRESETS) {
    for (const view of ALL_VIEWS) {
      const frame = renderFrame({ body: preset, view, pose: ANIMATIONS.idle.frames[0] });
      const b = box(picture(frame));
      assert.ok(Math.abs(b.y1 - 115) <= 1, `${preset} ${view}: feet end at row ${b.y1}`);
      if (view === 'S') assert.ok(Math.abs(b.y1 - b.y0 + 1 - PRESETS[preset].height) <= 3, `${preset}: ${b.y1 - b.y0 + 1} px tall`);
    }
  }
});

test('feet stay planted while breathing, and nothing below the waist flickers', () => {
  const rows = (frame) => flatten(frame).subarray(100 * 128 * 4);
  const first = rows(renderFrame({ view: 'SW', pose: ANIMATIONS.idle.frames[0] }));
  for (const pose of ANIMATIONS.idle.frames) assert.deepEqual(rows(renderFrame({ view: 'SW', pose })), first);
});

test('a planted foot slides back evenly in the walk', () => {
  // From the side, the ankle of the standing leg moves the same distance each frame.
  const xs = [1, 2, 3].map((i) => jointPositions({ pose: ANIMATIONS.walk.frames[i], view: 'W' }).ankleR.x);
  assert.ok(Math.abs(xs[1] - xs[0] - (xs[2] - xs[1])) <= 1, String(xs));
  assert.ok(xs[1] > xs[0]);
});

test('the canvas size and the ground point can change', () => {
  const canvas = { width: 160, height: 144, ground: [70, 130] };
  const small = renderFrame({ view: 'S', pose: ANIMATIONS.idle.frames[0] });
  const large = renderFrame({ view: 'S', pose: ANIMATIONS.idle.frames[0], canvas });
  const [a, b] = [box(picture(small)), box(picture(large))];
  assert.equal(large.layers[0].rgba.length, 160 * 144 * 4);
  assert.deepEqual([b.x0 - a.x0, b.y0 - a.y0, b.count], [6, 14, a.count]);
});

test('the east side is the exact mirror image of the west side', () => {
  for (const [west, east] of [['SW', 'SE'], ['W', 'E'], ['NW', 'NE']]) {
    const options = { pose: ANIMATIONS.attack_sword.frames[2], parts: [...CLOTHES, { type: 'sword' }] };
    const a = renderFrame({ ...options, view: west });
    const b = renderFrame({ ...options, view: east });
    assert.equal(b.view, east);
    assert.equal(b.mirrored, true);
    const [p, q] = [flatten(a), flatten(b)];
    for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) assert.equal(p[(y * 128 + x) * 4], q[(y * 128 + 127 - x) * 4]);
    assert.equal(b.anchors.handR.x, 128 - a.anchors.handR.x);
    assert.equal(b.anchors.handR.behind, a.anchors.handR.behind);
  }
});

test('a symmetric pose seen from the front has a symmetric outline', () => {
  const p = flatten(renderFrame({ view: 'S', pose: ANIMATIONS.idle.frames[0] }));
  let odd = 0;
  for (let y = 0; y < 128; y++) for (let x = 0; x < 64; x++) if (p[(y * 128 + x) * 4 + 3] !== p[(y * 128 + 127 - x) * 4 + 3]) odd++;
  assert.ok(odd <= 6, `${odd} pixels differ`);
});

test('the base body does not depend on what is worn, so costumes can share it', () => {
  for (const view of ['S', 'NW']) {
    const pose = ANIMATIONS.walk.frames[2];
    const bare = renderFrame({ view, pose });
    const dressed = renderFrame({ view, pose, parts: CLOTHES });
    for (const id of ['body', 'head']) assert.deepEqual(dressed.layers.find((l) => l.id === id).rgba, bare.layers.find((l) => l.id === id).rgba);
  }
});

test('capes and long hair are split behind and in front of the body', () => {
  const layers = (view) => renderFrame({ view, pose: ANIMATIONS.idle.frames[0], parts: [{ type: 'cape' }, { type: 'hair_long' }] }).layers;
  const front = layers('S');
  assert.ok(front.find((l) => l.id === 'cape:back').z < front.find((l) => l.id === 'body').z);
  assert.ok(front.some((l) => l.id === 'hair_long:back') && front.some((l) => l.id === 'hair_long'));
  const size = (view, id) => box({ rgba: layers(view).find((l) => l.id === id)?.rgba ?? new Uint8Array(0), width: 128, height: 128 }).count;
  assert.ok(size('N', 'cape') > 500, 'from behind the cape covers the back');
  const zs = front.map((l) => l.z);
  assert.deepEqual(zs, [...zs].sort((a, b) => a - b));
});

test('every part draws something in every view, in its own colours', () => {
  for (const type in PARTS) {
    for (const view of VIEW_SETS.Five) {
      const pose = type === 'bow' ? ANIMATIONS.attack_bow.frames[3] : ANIMATIONS.idle.frames[0];
      const { layers } = renderFrame({ view, pose, parts: [{ type }] });
      const own = layers.filter((l) => l.part === type);
      assert.ok(own.length > 0, `${type} ${view}`);
      assert.ok(own.reduce((n, l) => n + box({ rgba: l.rgba, width: 128, height: 128 }).count, 0) >= 10, `${type} ${view}`);
    }
  }
  const red = renderFrame({ parts: [{ type: 'tunic', colors: { main: '#ff0000' } }] });
  const blue = renderFrame({ parts: [{ type: 'tunic', colors: { main: '#0000ff' } }] });
  assert.notDeepEqual(red.layers.at(-1).rgba, blue.layers.at(-1).rgba);
});

test('two parts of one type can be worn with their own ids', () => {
  const { layers } = renderFrame({ parts: [{ type: 'dagger', id: 'main' }, { type: 'dagger', id: 'off', params: { hand: 'L' } }], pose: ANIMATIONS.stance.frames[0], view: 'SW' });
  assert.ok(layers.some((l) => l.part === 'main') && layers.some((l) => l.part === 'off'));
});

test('no orphan pixels: the outline has no loose bits', () => {
  for (const e of everyFrame()) {
    const { rgba, width, height } = picture(renderFrame({ pose: e.pose, view: e.view, parts: [{ type: 'tunic' }, { type: 'trousers' }, { type: 'boots' }] }));
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        if (!rgba[(y * width + x) * 4 + 3]) continue;
        let near = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && rgba[((y + dy) * width + x + dx) * 4 + 3]) near++;
        assert.ok(near > 1, `${e.key}: loose pixel at ${x}, ${y}`);
      }
    }
  }
});

test('ramps go from dark to light around the colour given', () => {
  const light = ([r, g, b]) => 0.3 * r + 0.59 * g + 0.11 * b;
  for (const colour of ['#f0b48c', '#202020', '#f8f8f8', '#2040c0', '#ffee00', '#808080']) {
    const r = makeRamp(colour);
    const tones = r.tones.map(light);
    for (let i = 1; i < tones.length; i++) assert.ok(tones[i] >= tones[i - 1], `${colour}: ${tones}`);
    assert.ok(light(r.line) < tones[2]);
  }
  assert.throws(() => makeRamp('nonsense'));
  assert.ok(defaultPalette({ hair: '#ffffff' }).hair.tones[2].every((v) => v === 255));
});

test('mirroring a pose twice gives it back', () => {
  for (const name in ANIMATIONS) for (const pose of ANIMATIONS[name].frames) assert.deepEqual(mirrorPose(mirrorPose(pose)), pose, name);
  const m = mirrorPose({ handR: [0.1, 0.2, 0.3], root: [0.1, 0, 0] });
  assert.deepEqual([m.handL, m.root], [[0.1, 0.2, 0.3], [-0.1, 0, 0]]);
});

test('in-between frames', () => {
  const a = fullPose({ handR: [0, 0, 0] });
  const b = fullPose({ handR: [1, 0, 0], face: 'hurt' });
  assert.deepEqual(lerpPose(a, b, 0.5).handR, [0.5, 0, 0]);
  assert.deepEqual(lerpPose(a, b, 0), a);
  assert.deepEqual(lerpPose(a, b, 1), b);
  const longer = addInBetweens(ANIMATIONS.attack_sword, 1, 2);
  assert.equal(longer.frames.length, 8);
  assert.equal(longer.hit_frame, 5);
  assert.equal(ANIMATIONS.attack_sword.frames.length, 6, 'the original is untouched');
  const wave = makeAnimation('wave', [a, b], { count: 5, views: 'One' });
  assert.deepEqual(wave.frames[4], b);
  assert.equal(frameList({ animations: { wave } }).length, 5);
});

test('dragging a joint brings it to the mouse', () => {
  for (const view of ['S', 'SW', 'NE']) {
    const pose = ANIMATIONS.stance.frames[0];
    for (const joint of HANDLES) {
      const from = jointPositions({ pose, view })[joint];
      const to = [from.x + 3, from.y - (joint.startsWith('knee') || joint.startsWith('elbow') ? 0 : 3)];
      const moved = moveJoint({ pose, view, joint, to });
      const now = jointPositions({ pose: moved, view })[joint];
      const before = Math.hypot(from.x - to[0], from.y - to[1]);
      const after = Math.hypot(now.x - to[0], now.y - to[1]);
      assert.ok(after <= Math.max(before, 2.3), `${joint} in ${view}: ${before.toFixed(1)} → ${after.toFixed(1)} px away`);
      if (joint.startsWith('wrist') || joint.startsWith('ankle')) assert.ok(after <= 2.3, `${joint} in ${view}: ${after.toFixed(1)} px away`);
    }
  }
  const names = Object.keys(jointPositions({}));
  for (const [a, b] of BONES) assert.ok(names.includes(a) && names.includes(b), `${a}-${b}`);
});

test('a sheet has a cell for every frame and keys for every anchor', () => {
  const character = { ...defaultCharacter('child'), parts: [{ type: 'dress' }, { type: 'hair_twintails' }] };
  const sheet = renderSheet(character, { only: ['idle', 'hurt'] });
  assert.equal(sheet.rows.length, 7);
  assert.equal(sheet.columns, 4);
  assert.deepEqual([sheet.width, sheet.height], [512, 896]);
  assert.equal(sheet.anchors.hurt[1].length, 2);
  assert.ok(sheet.layers.some((l) => l.id === 'body') && sheet.layers.some((l) => l.id === 'dress'));
  const one = renderFrame({ body: character.body, palette: character.palette, parts: character.parts, view: 'NW', pose: ANIMATIONS.hurt.frames[1] });
  const flat = renderSheet(character, { only: ['hurt'], flat: true }).layers[0].rgba;
  const cell = flatten(one);
  for (let y = 0; y < 128; y += 7) assert.deepEqual(flat.subarray(((128 + y) * 256 + 128) * 4, ((128 + y) * 256 + 256) * 4), cell.subarray(y * 128 * 4, (y + 1) * 128 * 4));
});

test('mistakes are named', () => {
  assert.throws(() => renderFrame({ body: 'giant' }), /giant/);
  assert.throws(() => renderFrame({ parts: [{ type: 'sock' }] }), /sock/);
  assert.throws(() => renderFrame({ view: 'UP' }), /UP/);
});

test('fast enough to follow a slider', () => {
  const character = { ...defaultCharacter('man'), parts: [...CLOTHES, { type: 'pauldrons' }, { type: 'sword' }] };
  for (let i = 0; i < 20; i++) renderFrame({ ...character, pose: ANIMATIONS.walk.frames[i % 8], view: 'SW' });
  const start = performance.now();
  const n = frameList().length;
  renderSheet(character, { flat: true });
  const each = (performance.now() - start) / n;
  assert.ok(each < 40, `${each.toFixed(1)} ms per frame`);
});
