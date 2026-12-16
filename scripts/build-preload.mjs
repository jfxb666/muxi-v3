import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const outfile = path.join(root, "dist", "preload", "index.js");

await build({
  entryPoints: [path.join(root, "src", "preload", "index.ts")],
  outfile,
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron"],
  logLevel: "warning",
});

// Structural guardrail (pstack /correct): Electron sandbox:true forbids relative require() in preload!
const builtCode = fs.readFileSync(outfile, "utf8");
if (/require\(["']\.\.?\//.test(builtCode)) {
  throw new Error("Sandboxed preload bundle contains forbidden relative require()!");
}
