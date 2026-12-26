import { build } from "esbuild";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir || process.argv.length !== 3) throw new Error("Pass the generated asset output directory");
await mkdir(dir, { recursive: true });
await build({ entryPoints: ["mobile/novaWorker.ts"], outfile: join(dir, "nova-runtime.js"),
  bundle: true, minify: true, format: "iife", target: "chrome100", platform: "browser",
  define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_OFFLINE_WARNING_MINUTES": "undefined" } });
