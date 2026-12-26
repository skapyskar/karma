import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "public/skar-ocr/**",
    "mobile-dist/**",
    "android/app/src/main/assets/public/**",
    "android/**/build/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // design-sync scratch output (gitignored, not part of the app)
    "ds-bundle/**",
    ".ds-sync/**",
  ]),
]);

export default eslintConfig;
