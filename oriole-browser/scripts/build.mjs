// Bundles the app's code (TypeScript) into dist/main.js and dist/preload.js for Electron. Electron itself stays outside the bundle.
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const common = { bundle: true, platform: "node", format: "cjs", target: "node20", sourcemap: false, external: ["electron"], logLevel: "info" };

await build({ ...common, entryPoints: [path.join(root, "src/main.ts")], outfile: path.join(root, "dist/main.js") });
await build({ ...common, entryPoints: [path.join(root, "src/preload.ts")], outfile: path.join(root, "dist/preload.js") });
