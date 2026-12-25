// `node --test tools/studio/tests/` runs a folder's index.js (Node 22 and later no longer look through
// the folder themselves), so this brings in every test file here and in the folders below.
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const files = fs.readdirSync(__dirname, { recursive: true }).filter((f) => f.endsWith(".test.mjs"));
module.exports = Promise.all(files.sort().map((file) => import(pathToFileURL(path.join(__dirname, file)).href)));
