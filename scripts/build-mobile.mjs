import { build } from "esbuild";
import { cp, mkdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const origin = new URL(process.env.KARMA_API_ORIGIN ?? "");
if (origin.protocol !== "https:" || origin.href !== origin.origin + "/") {
  throw new Error("Set KARMA_API_ORIGIN to the HTTPS origin of your Karma deployment");
}
execFileSync("node", ["scripts/prepare-ocr-assets.mjs"], { stdio: "inherit" });
await mkdir("mobile-dist", { recursive: true });
await build({ entryPoints: ["mobile/main.tsx"], outfile: "mobile-dist/app.js", bundle: true, minify: true,
  format: "esm", target: "chrome100", alias: { "next/navigation": resolve("mobile/platform.ts"),
    "next-auth/react": resolve("mobile/platform.ts") },
  define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_OFFLINE_WARNING_MINUTES": "undefined" } });
execFileSync("node_modules/.bin/tailwindcss", ["-i", "mobile/styles.css", "-o", "mobile-dist/app.css", "--minify"], { stdio: "inherit" });
await cp("public", "mobile-dist", { recursive: true });
await cp("mobile/index.html", "mobile-dist/index.html");
execFileSync("node", ["scripts/build-nova-worker.mjs", "mobile-dist"], { stdio: "inherit" });
execFileSync("node_modules/.bin/cap", ["sync", "android"], { stdio: "inherit" });
