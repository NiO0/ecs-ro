/** Shared by the tests: the project's files, and a way to see what an edit changed. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The project's root folder. */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** Every file under `dir` (from the root) ending in `ext`, as project paths. */
export function projectFiles(dir, ext) {
  const full = path.join(ROOT, dir);
  if (!fs.existsSync(full)) return [];
  return fs
    .readdirSync(full, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(ext))
    .map((e) => path.relative(ROOT, path.join(e.parentPath, e.name)).replaceAll("\\", "/"))
    .sort();
}

export const readText = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
export const readBytes = (file) => new Uint8Array(fs.readFileSync(path.join(ROOT, file)));

/** The lines an edit took away and the ones it put in: `["-old", "+new"]`. */
export function changedLines(before, after) {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) endA--, endB--;
  const kept = [];
  // A plain longest-common-subsequence over the middle.
  const m = a.slice(start, endA);
  const n = b.slice(start, endB);
  const table = Array.from({ length: m.length + 1 }, () => new Uint32Array(n.length + 1));
  for (let i = m.length - 1; i >= 0; i--) {
    for (let j = n.length - 1; j >= 0; j--) {
      table[i][j] = m[i] === n[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < m.length || j < n.length) {
    if (i < m.length && j < n.length && m[i] === n[j]) i++, j++;
    else if (i < m.length && (j === n.length || table[i + 1][j] >= table[i][j + 1])) kept.push(`-${m[i++]}`);
    else kept.push(`+${n[j++]}`);
  }
  return kept;
}

/**
 * A copy of the project in a new temporary folder, for tests that write: its content (`assets/`, `art/`
 * without the Blender files) and what the catalog reads from `src/`. Sounds are left out unless asked for.
 * Never give a test the real project to write to.
 * @param {{audio?: boolean, art?: boolean}} [options]
 * @returns {{root: string, remove: () => void}}
 */
export function makeProject({ audio = false, art = true } = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "studio-test-")));
  const copy = (dir, filter = () => true) =>
    fs.cpSync(path.join(ROOT, dir), path.join(root, dir), { recursive: true, filter: (from) => filter(from.replaceAll("\\", "/")) });
  copy("assets", (f) => audio || !/\.(wav|ogg|mp3)$/.test(f) || f.includes("/bgm/"));
  if (art) copy("art", (f) => !/\.blend1?$/.test(f));
  for (const file of ["src/skills/defs.rs", "src/progression/tables.rs", "src/npc/marker.rs"]) copy(file);
  return { root, remove: () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
}

/**
 * A file of `tests/fixtures/`: copies of content as it once was, for tests that expect an exact text. The real content
 * is the user's to change, so tests may only expect of it what must always hold (it opens, and writes back the same).
 */
export const fixture = (name) => fs.readFileSync(path.join(ROOT, "tools/studio/tests/fixtures", name), "utf8").replaceAll("\r\n", "\n");
export const hasFixture = (name) => fs.existsSync(path.join(ROOT, "tools/studio/tests/fixtures", name));
