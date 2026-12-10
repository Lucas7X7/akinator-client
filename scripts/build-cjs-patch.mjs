// Post-process the CommonJS build:
// 1. got-scraping is ESM-only (its package.json exports only the "import"
//    condition), so the `require("got-scraping")` that tsc emits for the
//    dynamic import must be turned back into a native `import()`.
// 2. Mark dist/cjs as CommonJS (the root package.json is "type": "module").
import { readFileSync, writeFileSync } from "node:fs";

const file = "dist/cjs/client.js";
let code = readFileSync(file, "utf8");

const shim = 'await Promise.resolve().then(() => __importStar(require("got-scraping")))';
if (!code.includes(shim)) {
  throw new Error(`build-cjs-patch: expected dynamic-import shim not found in ${file}`);
}
code = code.replace(shim, 'await import("got-scraping")');
writeFileSync(file, code);

writeFileSync("dist/cjs/package.json", JSON.stringify({ type: "commonjs" }));
console.log("CJS build patched: native dynamic import preserved, type=commonjs marker written");
