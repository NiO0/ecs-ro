// The example script must never throw away what somebody did to Greenhollow.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { writeExample } from "../../examples/greenhollow.mjs";

test("the example leaves a changed Greenhollow alone unless told to overwrite it", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "studio-example-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "art/maps/greenhollow.map.json");
  const read = () => fs.readFile(file, "utf8");
  const text = "{\n  \"example\": 1\n}\n";

  assert.equal(await writeExample(root, text), "written");
  assert.equal(await writeExample(root, text), "same");
  await fs.writeFile(file, text.replaceAll("\n", "\r\n"));
  assert.equal(await writeExample(root, text), "same", "other line ends are no change");

  await fs.writeFile(file, "somebody's work");
  assert.equal(await writeExample(root, text), "changed");
  assert.equal(await read(), "somebody's work");
  assert.equal(await writeExample(root, text, { overwrite: true }), "written");
  assert.equal(await read(), text);
});
