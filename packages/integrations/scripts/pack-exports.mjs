// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Inside the Kip repo the kit is used as TypeScript source (Kip runs on tsx).
// The npm package ships built JavaScript. `npm pack` and `npm publish` run
// this with "dist" before packing and "src" after, so the published
// package.json points at dist/ and the repo's keeps pointing at src/.
import { readFileSync, writeFileSync } from "node:fs";

const to = process.argv[2];
const path = new URL("../package.json", import.meta.url);
const pkg = JSON.parse(readFileSync(path, "utf8"));
const map = {
  src: { ".": "./src/index.ts", "./markdown": "./src/markdown.ts" },
  dist: {
    ".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
    "./markdown": { types: "./dist/markdown.d.ts", default: "./dist/markdown.js" },
  },
};
if (!map[to]) throw new Error("usage: pack-exports.mjs src|dist");
pkg.exports = map[to];
writeFileSync(path, JSON.stringify(pkg, null, 2) + "\n");
