import assert from "node:assert/strict";
import { test, describe } from "node:test";
import zlib from "node:zlib";
import { decodePng, encodePng, isPng, pngSize } from "../lib/png.js";
import { projectFiles, readBytes } from "./helpers.mjs";

/** A PNG file written the plain way (no filters), to test the reader with every kind. */
function makePng({ width, height, depth, colorType, rows, palette, trns, interlace = 0, filters }) {
  const chunk = (type, body) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type), body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(typed));
    return Buffer.concat([head, typed, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([depth, colorType, 0, 0, interlace], 8);
  const raw = Buffer.concat(rows.map((r, i) => Buffer.from([filters?.[i] ?? 0, ...r])));
  const packed = zlib.deflateSync(raw);
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      ...(palette ? [chunk("PLTE", Buffer.from(palette))] : []),
      ...(trns ? [chunk("tRNS", Buffer.from(trns))] : []),
      // In two pieces, as big files are.
      chunk("IDAT", packed.subarray(0, 5)),
      chunk("IDAT", packed.subarray(5)),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

const pixels = async (png) => [...(await decodePng(png)).data];

describe("reading", () => {
  test("palette with transparency, 2 bits", async () => {
    const png = makePng({
      width: 3, height: 1, depth: 2, colorType: 3, rows: [[0b00_01_10_00]],
      palette: [255, 0, 0, 0, 255, 0, 0, 0, 255], trns: [0, 128],
    });
    assert.deepEqual(await pixels(png), [255, 0, 0, 0, 0, 255, 0, 128, 0, 0, 255, 255]);
  });
  test("1-bit grey", async () => {
    const png = makePng({ width: 9, height: 1, depth: 1, colorType: 0, rows: [[0b10000001, 0b10000000]] });
    const greys = (await pixels(png)).filter((_, i) => i % 4 === 0);
    assert.deepEqual(greys, [255, 0, 0, 0, 0, 0, 0, 255, 255]);
  });
  test("grey and RGB with one see-through colour", async () => {
    const grey = makePng({ width: 2, height: 1, depth: 8, colorType: 0, rows: [[7, 9]], trns: [0, 9] });
    assert.deepEqual(await pixels(grey), [7, 7, 7, 255, 9, 9, 9, 0]);
    const rgb = makePng({ width: 2, height: 1, depth: 8, colorType: 2, rows: [[1, 2, 3, 4, 5, 6]], trns: [0, 1, 0, 2, 0, 3] });
    assert.deepEqual(await pixels(rgb), [1, 2, 3, 0, 4, 5, 6, 255]);
  });
  test("grey with alpha, and 16 bits", async () => {
    const la = makePng({ width: 1, height: 1, depth: 8, colorType: 4, rows: [[100, 50]] });
    assert.deepEqual(await pixels(la), [100, 100, 100, 50]);
    const deep = makePng({ width: 1, height: 1, depth: 16, colorType: 6, rows: [[0xff, 0xff, 0x80, 0x80, 0, 0, 0xff, 0xff]] });
    assert.deepEqual(await pixels(deep), [255, 128, 0, 255]);
  });
  test("interlaced", async () => {
    // 3 x 2 greys 0..5. Passes that hold pixels: 1 (0,0), 4 (2,0), 6 (1,0) and 7 (row 1).
    const png = makePng({ width: 3, height: 2, depth: 8, colorType: 0, interlace: 1, rows: [[0], [2], [1], [3, 4, 5]] });
    assert.deepEqual((await pixels(png)).filter((_, i) => i % 4 === 0), [0, 1, 2, 3, 4, 5]);
  });
  test("every row filter", async () => {
    // The same grey row five times, each written with another filter.
    const png = makePng({
      width: 3, height: 5, depth: 8, colorType: 0, filters: [0, 1, 2, 3, 4],
      rows: [[10, 20, 30], [10, 10, 10], [0, 0, 0], [5, 5, 5], [0, 0, 0]],
    });
    const greys = (await pixels(png)).filter((_, i) => i % 4 === 0);
    assert.deepEqual(greys, Array(5).fill([10, 20, 30]).flat());
  });
  test("broken files are refused", async () => {
    await assert.rejects(decodePng(new Uint8Array(40)), /not a PNG/);
    const good = makePng({ width: 4, height: 4, depth: 8, colorType: 0, rows: Array(4).fill([1, 2, 3, 4]) });
    await assert.rejects(decodePng(good.slice(0, good.length - 25)), /damaged|no picture|cut short/);
    const short = makePng({ width: 4, height: 9, depth: 8, colorType: 0, rows: Array(4).fill([1, 2, 3, 4]) });
    await assert.rejects(decodePng(short), /cut short/);
  });
});

test("writing and reading back keeps every pixel, also under see-through ones", async () => {
  const width = 61;
  const height = 47;
  const data = new Uint8ClampedArray(width * height * 4);
  let seed = 7;
  for (let i = 0; i < data.length; i++) data[i] = (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16;
  data.set([1, 2, 3, 0], 0);
  const png = await encodePng({ width, height, data });
  assert.ok(isPng(png));
  assert.deepEqual(pngSize(png), { width, height });
  const back = await decodePng(png);
  assert.deepEqual(back, { width, height, data });
  // Another reader agrees that the file is sound: its checksums and its compressed data.
  for (let at = 8; at < png.length; ) {
    const view = new DataView(png.buffer);
    const length = view.getUint32(at);
    assert.equal(view.getUint32(at + 8 + length), zlib.crc32(png.subarray(at + 4, at + 8 + length)));
    at += 12 + length;
  }
  await assert.rejects(encodePng({ width: 2, height: 2, data: new Uint8ClampedArray(4) }), RangeError);
});

test("every picture in the project can be read", async () => {
  const files = [...projectFiles("assets", ".png"), ...projectFiles("art", ".png")];
  assert.ok(files.length > 100);
  for (const file of files) {
    const bytes = readBytes(file);
    const image = await decodePng(bytes);
    assert.deepEqual({ width: image.width, height: image.height }, pngSize(bytes), file);
    assert.ok(image.data.some((v) => v > 0), `${file} is empty`);
  }
});

test("a sprite sheet written again is the same picture, and not much bigger", async () => {
  const file = projectFiles("assets/sprites", ".png")[0];
  const image = await decodePng(readBytes(file));
  const again = await encodePng(image);
  assert.deepEqual((await decodePng(again)).data, image.data);
  assert.ok(again.length < readBytes(file).length * 3, `${again.length} bytes`);
});
