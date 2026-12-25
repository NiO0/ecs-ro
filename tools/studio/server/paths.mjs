/**
 * Which files Studio may touch. Every path a request names comes through here.
 *
 * A path is project-relative with forward slashes. The rules are strict on purpose: anything that
 * Windows could read as another place (`..`, a drive, `file.txt:stream`, `NUL`, `ASSETS~1`, names ending in
 * a dot or space) is refused, and so are links, wherever they lead.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { HttpError } from "./errors.mjs";

/** Folders that may be read, and the ones of them that may be written. */
export const READABLE = ["assets", "art", "tools/studio"];
export const WRITABLE = ["assets", "art"];

const FORBIDDEN = /[\u0000-\u001f\u007f<>:"|?*\\]/;
/** Names that mean a device, whatever their folder or ending. */
const DEVICE = /^(con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])\s*(\.|$)/i;

const refuse = (why) => new HttpError(403, why);

/** Splits a path into its parts, if each is a plain file or folder name. */
export function plainParts(given) {
  if (typeof given !== "string" || !given || given.length > 1000) throw refuse("That isn't a path in the project.");
  const parts = given.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === ".." || /[. ]$/.test(part) || FORBIDDEN.test(part) || DEVICE.test(part) || !part.isWellFormed()) {
      throw refuse(`"${given.slice(0, 200)}" isn't a path in the project.`);
    }
  }
  return parts;
}

/** Whether `rel` is one of the folders or in one. */
const within = (rel, folders) => folders.some((f) => rel === f || rel.startsWith(`${f}/`));

/**
 * The full path of a project path, if a request may use it.
 * @param {string} root the project's real path (without links)
 * @param {string} given
 * @param {"read" | "write"} access
 * @returns {Promise<{rel: string, full: string}>} `rel` spelled as on the disk
 */
export async function resolveProjectPath(root, given, access) {
  const parts = plainParts(given);
  const allowed = access === "write" ? WRITABLE : READABLE;
  if (!within(parts.join("/"), allowed)) {
    throw refuse(`Studio may ${access === "write" ? "only write" : "only read"} files under ${allowed.join("/, ")}/.`);
  }
  if (access === "write" && parts.length < 2) throw refuse("That is a folder.");
  const real = await realParts(root, parts);
  // Spelled the way the disk spells it, so one file never has two names.
  if (!within(real.join("/"), allowed)) throw refuse(`"${given}" leads out of the folders Studio may use.`);
  return { rel: real.join("/"), full: path.join(root, ...real) };
}

/**
 * The parts as the disk has them, for as far as they exist. Links and 8.3 short names show up as a
 * different real path, and are refused.
 */
export async function realParts(root, parts) {
  let known = parts.length;
  for (;;) {
    const wanted = path.join(root, ...parts.slice(0, known));
    try {
      const real = await fs.realpath(wanted);
      if (real.toLowerCase() !== wanted.toLowerCase()) throw refuse(`"${parts.join("/")}" goes through a link, which Studio doesn't follow.`);
      const spelled = known ? path.relative(root, real).split(path.sep) : [];
      return [...spelled, ...parts.slice(known)];
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (e.code !== "ENOENT" && e.code !== "ENOTDIR") throw refuse(`"${parts.join("/")}" can't be opened (${e.code}).`);
      // A link to something that's gone is still a link.
      if (await fs.lstat(wanted).then(() => true, () => false)) throw refuse(`"${parts.join("/")}" goes through a broken link.`);
      if (known === 0) throw new HttpError(500, "The project's folder is gone.");
      known--;
    }
  }
}

/** Reads the path out of a URL's part, once decoded. `..` is refused, not resolved. */
export function decodePath(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    throw refuse("That address isn't written right.");
  }
}
