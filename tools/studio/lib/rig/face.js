// The face is stamped, not modelled: at this size every pixel of an eye is a decision. Each view has
// its own little drawing, placed where the head is and shifted when the head tilts.
import { mix } from './vec.js';
import { headPoint } from './figure.js';

/**
 * Eye drawings, for the eye on the viewer's right; the left one is mirrored.
 * Letters: L lash, D iris dark, M iris, C iris light, H catch-light, W white, w shaded white.
 * `near` / `far` are the two eyes of the three-quarter view (face turned to the viewer's left).
 */
export const EYES = {
  round: {
    name: 'Round',
    front: ['LLLL', 'HDW.', 'DMW.', 'MCw.'],
    near: ['LLLL', 'HDWL', 'DMW.', 'MCw.'],
    far: ['LLL', 'HDW', 'DMw', 'MC.'],
    side: ['LLL', 'DHW', 'DMW', 'CM.'],
  },
  sharp: {
    name: 'Sharp',
    front: ['LLLL', 'HDWL', 'DMw.'],
    near: ['LLLL', 'HDWL', 'DMw.'],
    far: ['LLL', 'HDW', 'DMw'],
    side: ['LLL', 'HDW', 'DMw'],
  },
  gentle: {
    name: 'Gentle',
    front: ['LLL.', 'HDWL', 'DMW.', 'nLL.'],
    near: ['LLL.', 'HDWL', 'DMW.', 'nLL.'],
    far: ['LLL', 'HDW', 'DMw', 'nL.'],
    side: ['LLL', 'HDW', 'DMW', '.L.'],
  },
};

const CLOSED = { front: ['....', '....', 'L..L', '.LL.'], near: ['....', '....', 'L..L', '.LL.'], far: ['...', '...', 'L.L', '.L.'], side: ['...', '...', 'L.L', '.L.'] };
const HURT = { front: ['..LL', 'LL..', '..LL'], near: ['..LL', 'LL..', '..LL'], far: ['.LL', 'L..', '.LL'], side: ['.LL', 'L..', '.LL'] };

const BROW = { front: ['bbb'], near: ['bbb'], far: ['bb'], side: ['bb'] };

// Where things go, in px from the head's middle, for a head 21.5 px high facing the viewer or the
// viewer's left. [x of the drawing's left column, y of its top row]
const PLACE = {
  front: { eye: [2, 1], brow: [3, -2], mouth: [-1, 7, 'mm'] },
  quarter: { near: [-3, 1], far: [-9, 1], browNear: [-2, -2], browFar: [-8, -2], mouth: [-5, 7, 'mm'] },
  side: { eye: [-8, 1], brow: [-7, -2], mouth: [-8, 7, 'm'] },
};

/** Which drawing a head turned by `angle` degrees shows, and whether it is flipped. */
function drawingFor(angle) {
  const turn = Math.abs(angle);
  const flip = angle > 0;
  if (turn < 22.5) return ['front', false];
  if (turn < 67.5) return ['quarter', flip];
  if (turn < 112.5) return ['side', flip];
  return [null, flip];
}

/**
 * Draws eyes, brows and mouth into the head's pixels. `set(x, y, colour)` must refuse pixels that
 * aren't visible skin.
 */
export function stampFace(ctx, palette, set) {
  const { m, F, J, pose, view } = ctx;
  const { skin, eyes, hair } = palette;
  const f = F.head;
  // Turn the canvas in quarter steps until the head is upright, so a lying face stays a clean drawing.
  const lean = Math.atan2(f[1][0], -f[1][1]);
  const quarter = Math.round(lean / (Math.PI / 2));
  const [qc, qs] = [Math.round(Math.cos(-quarter * Math.PI / 2)), Math.round(Math.sin(-quarter * Math.PI / 2))];
  const upright = (v) => [qc * v[0] - qs * v[1], qs * v[0] + qc * v[1], v[2]];
  const forward = upright(f[2]);
  if (quarter && forward[2] < 0.12) return;
  // Undo the camera's tilt to get the turn round the vertical.
  const [sp, cp] = [view.sinPitch, view.cosPitch];
  const depth = quarter ? Math.max(forward[2], 0) : forward[1] * sp + forward[2] * cp;
  const angle = (Math.atan2(forward[0], depth) * 180) / Math.PI;
  const [drawing, flip] = drawingFor(angle);
  if (!drawing) return;

  const size = m.head / 21.5;
  const c = J.head;
  // How far the head's lean moves a point of the face from where the upright drawing has it.
  const neutral = Math.round(angle / 45) * 45 * (Math.PI / 180);
  const shiftOf = (p) => {
    const v = upright(headPoint(ctx, p).map((x, i) => x - c[i]));
    const h = m.head;
    const [x, y, z] = [p[0] * h, p[1] * h, p[2] * h];
    const nx = Math.cos(neutral) * x + Math.sin(neutral) * z;
    const nz = -Math.sin(neutral) * x + Math.cos(neutral) * z;
    return [v[0] - nx, v[1] - (nz * sp - y * cp)];
  };

  const white = [252, 250, 246];
  const ink = {
    L: mix(eyes.line, skin.line, 0.45).map(Math.round),
    D: eyes.tones[0], M: eyes.tones[2], C: eyes.tones[3], H: white, W: white,
    w: mix(white, eyes.tones[1], 0.25).map(Math.round),
    b: hair.tones[0], m: skin.tones[0], n: skin.tones[1], o: skin.line,
  };
  const stamp = (rows, x, y, mirror, p) => {
    const s = shiftOf(p);
    const width = rows[0].length;
    // Kept as offsets from the head's middle, so left and right mirror exactly.
    const ox = Math.round(x * size) + Math.round(flip ? -s[0] : s[0]);
    const oy = Math.round(y * size) + Math.round(s[1]);
    rows.forEach((row, r) => {
      for (let i = 0; i < width; i++) {
        const ch = row[i];
        if (ch === '.' || !ink[ch]) continue;
        const col = mirror ? -ox - 1 - i : ox + i;
        const px = (flip ? -col - 1 : col) + 0.5;
        const py = oy + r + 0.5;
        // Back to the canvas from the upright frame.
        const cx = qc * px + qs * py;
        const cy = -qs * px + qc * py;
        set(Math.floor(c[0] + cx), Math.floor(c[1] + cy), ink[ch]);
      }
    });
  };

  const style = EYES[m.body.eyes] ?? EYES.round;
  const face = quarter ? 'closed' : pose.face;
  const set4 = face === 'closed' ? CLOSED : face === 'hurt' ? HURT : style;
  const drop = set4 === HURT ? 1 : style !== EYES.round && style.front.length < 4 ? 1 : 0;
  const mouth = face === 'shout' ? ['oo', 'mm'] : null;
  // Points of the face the lean is measured at, in head heights.
  const eyeAt = (s) => [s * 0.2, -0.12, 0.42];
  const mouthAt = [0, -0.36, 0.4];
  if (drawing === 'front') {
    const p = PLACE.front;
    for (const mirror of [false, true]) {
      const at = eyeAt(mirror ? -1 : 1);
      stamp(set4.front, p.eye[0], p.eye[1] + drop, mirror, at);
      stamp(BROW.front, p.brow[0], p.brow[1] + drop, mirror, at);
    }
    stamp(mouth ?? [p.mouth[2]], p.mouth[0], p.mouth[1], false, mouthAt);
  } else if (drawing === 'quarter') {
    const p = PLACE.quarter;
    const s = flip ? -1 : 1;
    stamp(set4.near, p.near[0], p.near[1] + drop, false, eyeAt(s));
    stamp(set4.far, p.far[0], p.far[1] + drop, false, eyeAt(-s));
    stamp(BROW.near, p.browNear[0], p.browNear[1] + drop, false, eyeAt(s));
    stamp(BROW.far, p.browFar[0], p.browFar[1] + drop, false, eyeAt(-s));
    stamp(mouth ?? [p.mouth[2]], p.mouth[0], p.mouth[1], false, mouthAt);
  } else {
    const p = PLACE.side;
    const s = flip ? -1 : 1;
    stamp(set4.side, p.eye[0], p.eye[1] + drop, false, eyeAt(s));
    stamp(BROW.side, p.brow[0], p.brow[1] + drop, false, eyeAt(s));
    stamp(mouth ?? [p.mouth[2]], p.mouth[0], p.mouth[1], false, mouthAt);
  }
}
