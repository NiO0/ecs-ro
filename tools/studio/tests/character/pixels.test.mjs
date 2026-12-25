/** The pixel tools, selections, colours and moving pictures. No browser, except to look at what was written. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { countColours, findRamps, harden, hexToPixel, hueRamp, nearestMap, pixelToHex, rampMap, readPalette, reducedPalette, shadeSteps, toPixel, writeGpl } from "../../lib/character/colour.js";
import { encodeApng, encodeGif, trimmed } from "../../lib/character/moving.js";
import { INKS, Stroke, brush, ellipse, evenLine, flipped, flood, line, outline, rectangle, scaled, turnedPicture } from "../../lib/character/pixels.js";
import { boundsOf, combined, drop, edges, fromPoints, inverted, lasso, lift } from "../../lib/character/selection.js";
import { decodePng } from "../../lib/png.js";
import { browserPath, startApp } from "../browser.mjs";

const [R, G, B] = [toPixel([220, 40, 40]), toPixel([40, 200, 60]), toPixel([50, 60, 230])];
/** A picture from text: a letter per pixel. */
const picture = (...rows) => {
  const of = { ".": 0, r: R, g: G, b: B };
  return { w: rows[0].length, h: rows.length, px: Uint32Array.from(rows.join(""), (c) => of[c]) };
};
const text = ({ w, h, px }) => Array.from({ length: h }, (_, y) => [...px.subarray(y * w, (y + 1) * w)].map((p) => ({ 0: ".", [R]: "r", [G]: "g", [B]: "b" })[p] ?? "?").join(""));
const dots = (points, w, h) => {
  const px = new Uint32Array(w * h);
  for (const [x, y] of points) px[y * w + x] = R;
  return text({ w, h, px });
};
const empty = (w, h) => new Uint32Array(w * h);

test("lines, boxes and ellipses", () => {
  assert.deepEqual(dots(line(0, 0, 5, 2), 6, 3), ["rr....", "..rr..", "....rr"]);
  // The same pixels whichever end one begins at, as far as their number goes, and both ends are in it.
  for (const [x, y] of [[7, 3], [3, 7], [-6, 2], [0, 5], [0, 0]]) {
    const points = line(0, 0, x, y);
    assert.equal(points.length, Math.max(Math.abs(x), Math.abs(y)) + 1);
    assert.deepEqual([points[0], points.at(-1)], [[0, 0], [x, y]]);
  }
  // With Shift, lines come out in even steps.
  for (const [x, y] of [[10, 1], [10, 4], [9, 8], [-3, 11], [1, 12], [-20, -7], [5, 0], [0, -4], [0, 0]]) {
    const points = evenLine(0, 0, x, y);
    const runs = new Map();
    for (const [px, py] of points) runs.set(Math.abs(x) >= Math.abs(y) ? py : px, (runs.get(Math.abs(x) >= Math.abs(y) ? py : px) ?? 0) + 1);
    assert.equal(new Set(runs.values()).size, 1, `the steps to ${x},${y} are ${[...runs.values()]}`);
    assert.deepEqual(points[0].map(Math.abs), [0, 0]);
    const [ex, ey] = points.at(-1);
    assert.ok(Math.hypot(ex - x, ey - y) <= 3, `${x},${y} ends at ${ex},${ey}`);
  }
  assert.deepEqual(dots(evenLine(0, 0, 5, 2), 6, 3), ["rr....", "..rr..", "....rr"]);
  assert.deepEqual(dots(rectangle(3, 2, 0, 0, false), 4, 3), ["rrrr", "r..r", "rrrr"]);
  assert.equal(rectangle(0, 0, 3, 2, true).length, 12);
  for (const [w, h] of [[5, 5], [6, 6], [9, 4], [1, 7], [12, 3], [2, 2]]) {
    const picture = { w, h, px: new Uint32Array(w * h) };
    for (const [x, y] of ellipse(0, 0, w - 1, h - 1, true)) picture.px[y * w + x] = R;
    assert.deepEqual(text(flipped(picture, "x")), text(picture), `${w}x${h} left and right are alike`);
    assert.deepEqual(text(flipped(picture, "y")), text(picture), `${w}x${h} top and bottom are alike`);
    assert.deepEqual(boundsOf(Uint8Array.from(picture.px, Boolean), w, h), { x: 0, y: 0, w, h }, `${w}x${h} fills its box`);
  }
  for (const size of [1, 2, 3, 4, 5, 8]) assert.equal(new Set(brush(size, "square").map(String)).size, size * size);
  assert.deepEqual(dots(brush(3).map(([x, y]) => [x + 1, y + 1]), 3, 3), [".r.", "rrr", ".r."]);
});

test("filling goes as far as the colour, or everywhere, but never out of the selection", () => {
  const p = picture("rr.r", "r..r", "...r", "rr.r");
  assert.equal(flood(p.px, 4, 4, 0, 0).length, 3);
  assert.equal(flood(p.px, 4, 4, 0, 0, { all: true }).length, 9);
  assert.equal(flood(p.px, 4, 4, 9, 0).length, 0);
  const allowed = fromPoints([[0, 0], [1, 0], [3, 3]], 4, 4);
  assert.deepEqual(flood(p.px, 4, 4, 0, 0, { allowed }).map(String).sort(), ["0,0", "1,0"]);
  assert.equal(flood(p.px, 4, 4, 0, 0, { all: true, allowed }).length, 3);
  const corners = picture("r.", ".r");
  assert.equal(flood(corners.px, 2, 2, 0, 0).length, 1);
  assert.equal(flood(corners.px, 2, 2, 0, 0, { diagonal: true }).length, 2);
});

test("a stroke: thin corners, mirror, selection, and it never changes what was there", () => {
  const before = empty(6, 4);
  const thin = new Stroke(before, 6, 4, { ink: INKS.paint(R), perfect: true });
  for (const [x, y] of [[0, 0], [1, 0], [1, 1], [2, 1], [2, 2], [3, 2]]) thin.to(x, y);
  assert.deepEqual(text({ w: 6, h: 4, px: thin.px }), ["r.....", ".r....", "..rr..", "......"], "stairs become a diagonal");
  const thick = new Stroke(before, 6, 4, { ink: INKS.paint(R) });
  for (const [x, y] of [[0, 0], [1, 0], [1, 1]]) thick.to(x, y);
  assert.deepEqual(text({ w: 6, h: 4, px: thick.px }).slice(0, 2), ["rr....", ".r...."]);

  const mirrored = new Stroke(before, 6, 4, { ink: INKS.paint(G), mirror: 3 });
  mirrored.to(1, 1);
  mirrored.to(0, 2);
  assert.deepEqual(text({ w: 6, h: 4, px: mirrored.px }), ["......", ".g..g.", "g....g", "......"]);

  const allowed = fromPoints(rectangle(0, 0, 2, 3, true), 6, 4);
  const inside = new Stroke(before, 6, 4, { ink: INKS.paint(B), size: 3, shape: "square", allowed });
  inside.to(2, 1);
  assert.deepEqual(text({ w: 6, h: 4, px: inside.px }), [".bb...", ".bb...", ".bb...", "......"]);
  // A shape that's dragged out leaves nothing of its earlier sizes.
  inside.set([[0, 3]]);
  inside.set([[1, 0]]);
  assert.deepEqual(text({ w: 6, h: 4, px: inside.px }), ["bbb...", "bbb...", "......", "......"]);
  assert.ok(before.every((p) => p === 0));
});

test("the inks: chess board, replacing, and steps along a ramp", () => {
  const p = picture("rrgg");
  const draw = (ink) => {
    const s = new Stroke(p.px, 4, 1, { ink });
    s.to(0, 0);
    s.to(3, 0);
    s.to(0, 0);
    return text({ w: 4, h: 1, px: s.px })[0];
  };
  assert.equal(draw(INKS.dither(B)), "brbg");
  assert.equal(draw(INKS.dither(B, 0)), "b.b.");
  assert.equal(draw(INKS.replace(R, B)), "bbgg");
  assert.equal(draw(INKS.erase()), "....");
  const { lighter, darker } = shadeSteps([{ colours: [R, G, B].map(pixelToHex) }]);
  assert.equal(draw(INKS.shade(lighter)), "ggbb", "going over it twice in one stroke is still one step");
  assert.equal(draw(INKS.shade(darker)), "rrrr");
});

test("turning, flipping and sizing pictures", () => {
  const p = picture("rg.", "b..");
  assert.deepEqual(text(turnedPicture(p, 1)), ["br", ".g", ".."]);
  assert.deepEqual(text(turnedPicture(turnedPicture(p, 1), -1)), text(p));
  assert.deepEqual(text(flipped(p, "x")), [".gr", "..b"]);
  assert.deepEqual(text(flipped(p, "y")), ["b..", "rg."]);
  assert.deepEqual(text(scaled(p, 6, 4)), ["rrgg..", "rrgg..", "bb....", "bb...."]);
  assert.deepEqual(text(scaled(scaled(p, 6, 4), 3, 2)), text(p));
  assert.equal(outline(picture("...", ".r.", "...").px, 3, 3).length, 4);
  assert.equal(outline(picture("...", ".r.", "...").px, 3, 3, { diagonal: true }).length, 8);
});

test("selections: by hand, together, and moving what's in them", () => {
  const box = fromPoints(rectangle(1, 1, 2, 2, true), 4, 4);
  // The points of a quick hand are far apart.
  const around = lasso([[1, 1], [3, 1], [3, 3], [1, 3]], 4, 4);
  assert.equal(around.reduce((a, b) => a + b), 9, "inside and the line itself");
  assert.equal(combined(box, around, "add").reduce((a, b) => a + b), 9);
  assert.equal(combined(around, box, "subtract").reduce((a, b) => a + b), 5);
  assert.equal(combined(around, box, "intersect").reduce((a, b) => a + b), 4);
  assert.equal(combined(box, box, "subtract"), null, "an empty selection is none at all");
  assert.equal(inverted(box).reduce((a, b) => a + b), 12);
  assert.deepEqual(boundsOf(box, 4, 4), { x: 1, y: 1, w: 2, h: 2 });
  assert.equal(edges(box, 4, 4).reduce((n, [x0, y0, x1, y1]) => n + Math.abs(x1 - x0) + Math.abs(y1 - y0), 0), 8, "the way around it");

  const p = picture("rg..", "b...", "...r");
  const { under, piece } = lift(p.px, fromPoints(rectangle(0, 0, 1, 1, true), 4, 3), 4, 3);
  assert.deepEqual(text({ w: 4, h: 3, px: under }), ["....", "....", "...r"]);
  const down = drop(under, { ...piece, x: 2, y: 1 }, 4, 3);
  assert.deepEqual(text({ w: 4, h: 3, px: down.px }), ["....", "..rg", "..br"], "its empty pixel leaves what's under it");
  assert.equal(down.mask.reduce((a, b) => a + b), 4);
  const outside = drop(under, { ...piece, x: 3, y: -1 }, 4, 3);
  assert.deepEqual(text({ w: 4, h: 3, px: outside.px })[0], "...b", "what's over the edge isn't drawn");
  assert.equal(lift(empty(4, 3), null, 4, 3), null);
});

test("colours: ramps, palettes, and fewer of them", () => {
  assert.equal(pixelToHex(hexToPixel("#1a2b3c")), "#1a2b3c");
  const soft = Uint32Array.from([0x20ffffff, 0xa0123456, R, 0]);
  assert.equal(harden(soft), 2);
  assert.deepEqual([...soft], [0, 0xff123456, R, 0]);

  const light = (hex) => {
    const p = hexToPixel(hex);
    return 0.3 * (p & 255) + 0.59 * ((p >> 8) & 255) + 0.11 * ((p >> 16) & 255);
  };
  for (const colour of ["#4a7dcf", "#b0552f", "#808080", "#101010", "#f4f4f4"]) {
    const ramp = hueRamp(colour, { count: 6 });
    assert.equal(ramp.length, 6);
    for (let i = 1; i < 6; i++) assert.ok(light(ramp[i]) > light(ramp[i - 1]), `${colour} gets lighter: ${ramp}`);
  }
  const [blue, brown] = [hueRamp("#4a7dcf"), hueRamp("#b0552f")];
  const found = findRamps(new Map([...blue, ...brown].map((c, i) => [hexToPixel(c), 100 - i])));
  assert.deepEqual(found.map((r) => r.colours), [blue, brown], "each ramp is found whole");
  const map = rampMap(blue, brown);
  assert.deepEqual(blue.map((c) => pixelToHex(map.get(hexToPixel(c)))), brown);
  const short = rampMap(blue, [brown[0], brown[4]]);
  assert.deepEqual([pixelToHex(short.get(hexToPixel(blue[0]))), pixelToHex(short.get(hexToPixel(blue[4])))], [brown[0], brown[4]]);

  const gpl = writeGpl("Dawn", blue);
  assert.deepEqual(readPalette(gpl), { name: "Dawn", colours: blue });
  assert.deepEqual(readPalette("1A2B3C\r\nffffff\r\n1a2b3c\r\n", "mine"), { name: "mine", colours: ["#1a2b3c", "#ffffff"] });
  assert.throws(() => readPalette("hello there"), /no colours/);

  const used = new Map([[R, 500], [toPixel([221, 41, 41]), 400], [G, 90], [B, 80]]);
  assert.deepEqual(reducedPalette(used, 3).sort(), [R, G, B].map(pixelToHex).sort(), "a near twin gives way to another colour");
  assert.equal(nearestMap(used.keys(), [R, G].map(pixelToHex)).get(toPixel([221, 41, 41])), R);
  assert.equal(countColours([picture("rrg."), null]).get(R), 2);
});

// ---- Moving pictures ---------------------------------------------------------------------------------------

/** Reads a GIF as its description says, to check the writer against something that doesn't share its mistakes. */
function readGif(bytes) {
  const u16 = (at) => bytes[at] | (bytes[at + 1] << 8);
  assert.equal(String.fromCharCode(...bytes.subarray(0, 6)), "GIF89a");
  const [w, h, size] = [u16(6), u16(8), 2 << (bytes[10] & 7)];
  const table = Array.from({ length: size }, (_, i) => toPixel([...bytes.subarray(13 + i * 3, 16 + i * 3)]));
  const frames = [];
  let at = 13 + size * 3;
  let delay = 0;
  const blocks = () => {
    const all = [];
    while (bytes[at]) {
      all.push(...bytes.subarray(at + 1, at + 1 + bytes[at]));
      at += bytes[at] + 1;
    }
    at++;
    return all;
  };
  while (bytes[at] !== 0x3b) {
    if (bytes[at] === 0x21) {
      if (bytes[at + 1] === 0xf9) delay = u16(at + 4) * 10;
      at += 2;
      blocks();
      continue;
    }
    assert.equal(bytes[at], 0x2c);
    at += 10;
    const bits = bytes[at++];
    const data = blocks();
    const [clear, px] = [1 << bits, []];
    let [hold, held, width, words, last, i] = [0, 0, bits + 1, [], null, 0];
    for (;;) {
      while (held < width) {
        hold |= data[i++] << held;
        held += 8;
      }
      const code = hold & ((1 << width) - 1);
      hold >>>= width;
      held -= width;
      if (code === clear + 1) break;
      if (code === clear) {
        words = Array.from({ length: clear + 2 }, (_, n) => [n]);
        [width, last] = [bits + 1, null];
        continue;
      }
      assert.ok(code < words.length || (last && code === words.length), `code ${code} of ${words.length}`);
      const word = words[code] ?? [...last, last[0]];
      px.push(...word);
      if (last && words.length < 4096) words.push([...last, word[0]]);
      if (words.length === 1 << width && width < 12) width++;
      last = word;
    }
    frames.push({ delay, px: Uint32Array.from(px, (n) => (n ? table[n] : 0)) });
  }
  return { w, h, frames };
}

/** Frames with many colours and no pattern, so the compression runs through all its sizes. */
const noise = (w, h, count, colours) => {
  let seed = 7;
  const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 16;
  const palette = Array.from({ length: colours }, (_, i) => toPixel([i % 256, (i * 7) % 256, (i * 31 + (i >> 8)) % 256]));
  return { width: w, height: h, delays: Array.from({ length: count }, (_, i) => 80 + i * 10), frames: Array.from({ length: count }, () => Uint32Array.from({ length: w * h }, () => (next() % 5 ? palette[next() % colours] : 0))) };
};

test("a GIF holds every frame exactly, for as long as it lasts", () => {
  for (const movie of [noise(9, 5, 3, 3), noise(120, 90, 2, 40), noise(150, 110, 2, 255), { width: 40, height: 40, delays: [100], frames: [empty(40, 40)] }]) {
    const { w, h, frames } = readGif(encodeGif(movie));
    assert.deepEqual([w, h, frames.length], [movie.width, movie.height, movie.frames.length]);
    frames.forEach((f, i) => {
      assert.equal(f.delay, movie.delays[i]);
      assert.deepEqual(f.px, movie.frames[i], `frame ${i + 1} of ${w}x${h}`);
    });
  }
  // More colours than a GIF can hold: near ones are used, and nothing that's drawn turns see-through.
  const many = noise(100, 80, 1, 600);
  const [frame] = readGif(encodeGif(many)).frames;
  assert.ok(frame.px.every((p, i) => Boolean(p) === Boolean(many.frames[0][i])));
});

test("a moving picture is cut to what's drawn", () => {
  const p = picture(".....", "..r..", ".....", ".....");
  const cut = trimmed({ width: 5, height: 4, frames: [p.px, empty(5, 4)], delays: [100, 100] }, { scale: 2, margin: 0 });
  assert.deepEqual([cut.width, cut.height, cut.frames.length], [2, 2, 2]);
  assert.deepEqual([...cut.frames[0]], [R, R, R, R]);
});

test("the browser shows the GIF and the APNG as they were drawn", { skip: !browserPath() && "no Edge or Chrome" }, async (t) => {
  const movie = noise(60, 44, 3, 200);
  const apng = await encodeApng(movie);
  // Programs that don't know APNG see the first frame.
  assert.deepEqual(new Uint32Array((await decodePng(apng)).data.buffer.slice(0)), movie.frames[0]);
  const app = await startApp();
  t.after(() => app.close());
  const page = await app.open("/");
  for (const [type, bytes] of [["image/gif", encodeGif(movie)], ["image/png", apng]]) {
    const seen = await page.eval(
      async (type, base64) => {
        const decoder = new ImageDecoder({ type, data: Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)) });
        await decoder.tracks.ready;
        const { frameCount, repetitionCount } = decoder.tracks.selectedTrack;
        const frames = [];
        for (let i = 0; i < frameCount; i++) {
          const { image } = await decoder.decode({ frameIndex: i });
          const canvas = new OffscreenCanvas(image.displayWidth, image.displayHeight);
          const ctx = canvas.getContext("2d");
          ctx.drawImage(image, 0, 0);
          frames.push({ ms: image.duration / 1000, px: [...new Uint32Array(ctx.getImageData(0, 0, canvas.width, canvas.height).data.buffer)] });
        }
        return { frames, forever: repetitionCount === Infinity || repetitionCount === null };
      },
      type,
      Buffer.from(bytes).toString("base64"),
    );
    assert.equal(seen.frames.length, 3, type);
    seen.frames.forEach((f, i) => {
      assert.equal(f.ms, movie.delays[i], `${type}: how long frame ${i + 1} lasts`);
      assert.deepEqual(Uint32Array.from(f.px), movie.frames[i], `${type} frame ${i + 1}`);
    });
  }
});
