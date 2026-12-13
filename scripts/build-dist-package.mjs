// The dist build is plain ESM, but the package is CommonJS for the tools that run from
// source. A package.json inside dist/ tells node to load the compiled files as ESM, so
// `node dist/bin/calendar-axi.js` works without changing how the rest of the repo loads.

import { writeFileSync } from "node:fs";

writeFileSync("dist/package.json", `${JSON.stringify({ type: "module" })}\n`);
