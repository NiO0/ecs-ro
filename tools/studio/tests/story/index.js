// Lets `node --test tools/studio/tests/story/` run the tests of this folder (see ../index.js).
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const files = fs.readdirSync(__dirname).filter((f) => f.endsWith(".test.mjs"));
module.exports = Promise.all(files.sort().map((file) => import(pathToFileURL(path.join(__dirname, file)).href)));
