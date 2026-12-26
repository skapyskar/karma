import { cp, mkdir } from "node:fs/promises";

const target = "public/skar-ocr";
await mkdir(target, { recursive: true });
await cp("node_modules/pdfjs-dist/build/pdf.worker.min.mjs", `${target}/pdf.worker.min.mjs`);
await cp("node_modules/pdfjs-dist/LICENSE", `${target}/LICENSE`);
