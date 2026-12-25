/**
 * Makes a copy of the game and Studio to share: a folder that works on any Windows PC without installing anything.
 *
 *     node tools/package.mjs              builds the game and writes dist/ECS-RO.zip
 *     node tools/package.mjs --no-build   packs the game that was built for sharing last time
 *
 * The game is built once more in `target/share`: with Microsoft's runtime inside, which not every PC has, and without
 * this PC's folder names in it. Node goes along, so Studio starts by itself.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NAME = "ECS-RO";
const DIST = path.join(ROOT, "dist");
const OUT = path.join(DIST, NAME);
const ZIP = path.join(DIST, `${NAME}.zip`);
const EXE = "target/share/release/ecs_ro.exe";

/** What goes along, and what of it stays here. */
const PARTS = ["assets", "art", "tools/studio", "tools/levels", "tools/blender", "studio.cmd"];
const NOT = [/^tools\/studio\/tests\//, /^tools\/blender\/tests\//];

const README = `ECS RO: the game, and Studio, the tools it is made with

Unzip the whole folder first. Starting something from inside the .zip doesn't work.

PLAY THE GAME
  Double-click ecs_ro.exe.
  Windows may say it doesn't know the program: choose "More info", then "Run anyway".
  Walk with W A S D or by clicking the ground. The other keys stand at the bottom of the screen.
  F11 goes to the next map.

BUILD MAPS
  Double-click studio.cmd, then choose Map Builder. It opens in your browser and runs on this PC only.
  Keep the black window open while you work; closing it stops Studio.
  Ctrl+S saves the map and puts it in the game, F5 plays it. The question mark shows all the keys.
  tools\\studio\\README.md explains the rest.
  Blender (https://www.blender.org) is only needed to change the models of houses, trees and other pieces.

WHERE THINGS ARE
  Your maps are in art\\maps and assets\\levels.
  Your character is saved in %APPDATA%\\ecs_ro, not in this folder.
`;

const run = (command, args, options) => execFileSync(command, args, { cwd: ROOT, stdio: "inherit", ...options });

if (process.platform !== "win32") throw new Error("This makes a copy for Windows, so it has to run there.");

if (!process.argv.includes("--no-build")) {
  const flags = ["-Ctarget-feature=+crt-static", `--remap-path-prefix=${ROOT}=ecs_ro`, `--remap-path-prefix=${os.homedir()}=home`];
  // This separator, not a space: folder names may have spaces.
  run("cargo", ["build", "--release", ...(process.env.JOBS ? ["-j", process.env.JOBS] : []), "--target-dir", "target/share"], { env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join("\x1f") } });
}
if (!fs.existsSync(path.join(ROOT, EXE))) throw new Error("The game hasn't been built for sharing yet: run this without --no-build.");

fs.rmSync(OUT, { recursive: true, force: true });
fs.rmSync(ZIP, { force: true });
// What git knows or would take: no caches, no safe copies.
const files = String(execFileSync("git", ["ls-files", "-z", "-c", "-o", "--exclude-standard", "--", ...PARTS], { cwd: ROOT, maxBuffer: 1 << 26 }))
  .split("\0")
  .filter((file) => file && !NOT.some((not) => not.test(file)) && fs.existsSync(path.join(ROOT, file)));
for (const file of files) {
  fs.mkdirSync(path.dirname(path.join(OUT, file)), { recursive: true });
  fs.copyFileSync(path.join(ROOT, file), path.join(OUT, file));
}
fs.copyFileSync(path.join(ROOT, EXE), path.join(OUT, "ecs_ro.exe"));
fs.mkdirSync(path.join(OUT, "tools/node"), { recursive: true });
fs.copyFileSync(process.execPath, path.join(OUT, "tools/node/node.exe"));
fs.copyFileSync(path.join(ROOT, "tools/node-LICENSE.txt"), path.join(OUT, "tools/node/LICENSE.txt"));
fs.writeFileSync(path.join(OUT, "READ ME FIRST.txt"), README.replaceAll("\n", "\r\n"));

// Windows' own tar writes .zip files.
run(path.join(process.env.SystemRoot, "System32/tar.exe"), ["-a", "-c", "-f", ZIP, "-C", DIST, NAME]);
console.log(`${path.relative(ROOT, ZIP)}: ${files.length} files, ${Math.round(fs.statSync(ZIP).size / 1e6)} MB`);
