import { Capacitor, registerPlugin } from "@capacitor/core";

const MAX_FILE_BYTES = 15 * 1024 * 1024;
const MAX_PAGES = 8;
const MAX_EXTRACTED_CHARS = 40_000;
const MAX_IMAGE_PIXELS = 8_000_000;

interface NativeOcr {
  recognizeText(options: { dataUrl: string }): Promise<{ text: string }>;
}
const nativeOcr = registerPlugin<NativeOcr>("KarmaOcr");

export interface ExtractedTimetableDocument {
  name: string;
  text: string;
  pages: number;
  extraction: "pdf-text" | "on-device-ocr";
}

export type TimetableDocumentFormat = "pdf" | "image";

export async function inspectTimetableDocument(file: File): Promise<TimetableDocumentFormat> {
  if (file.size <= 0 || file.size > MAX_FILE_BYTES) throw new Error("Choose a non-empty image or PDF no larger than 15 MB.");
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const isPdf = bytes.length >= 5 && String.fromCharCode(...bytes.slice(0, 5)) === "%PDF-";
  const isPng = bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte);
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isWebp = bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
  if (isPdf) return "pdf";
  if (isPng || isJpeg || isWebp) return "image";
  throw new Error("The selected file is not a supported JPEG, PNG, WebP image, or PDF.");
}

function cleanExtractedText(value: string) {
  const cleaned = value.replaceAll("\u0000", "").replace(/\r/g, "").replace(/[\t ]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n").trim();
  if (cleaned.length > MAX_EXTRACTED_CHARS) throw new Error("This timetable contains more than 40,000 characters. Split it into smaller files before importing.");
  return cleaned;
}

function arrangePdfText(items: Array<{ str?: string; transform?: number[]; width?: number }>) {
  const tokens = items.flatMap(item => typeof item.str === "string" && item.str.trim() && item.transform?.length === 6
    ? [{ text: item.str.trim(), x: item.transform[4], y: item.transform[5], width: item.width ?? 0 }] : []);
  tokens.sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: Array<{ y: number; tokens: typeof tokens }> = [];
  for (const token of tokens) {
    let row = rows.find(candidate => Math.abs(candidate.y - token.y) <= 2.5);
    if (!row) { row = { y: token.y, tokens: [] }; rows.push(row); }
    row.tokens.push(token);
  }
  return rows.sort((a, b) => b.y - a.y).map(row => {
    row.tokens.sort((a, b) => a.x - b.x);
    let line = "";
    let right = Number.NEGATIVE_INFINITY;
    for (const token of row.tokens) {
      const gap = token.x - right;
      line += `${line && gap > 4 ? "  " : line ? " " : ""}${token.text}`;
      right = Math.max(right, token.x + token.width);
    }
    return line;
  }).join("\n");
}

function canvasDataUrl(canvas: HTMLCanvasElement) {
  return canvas.toDataURL("image/png");
}

async function recognizeCanvas(canvas: HTMLCanvasElement) {
  if (!Capacitor.isNativePlatform()) {
    throw new Error("This PDF is image-only. Open it in the Karma Android app for private on-device OCR, or paste its timetable text here.");
  }
  const dataUrl = canvasDataUrl(canvas);
  if (dataUrl.length > 12_000_000) throw new Error("A scanned PDF page is too large for OCR. Use a lower-resolution copy.");
  const result = await nativeOcr.recognizeText({ dataUrl });
  return result.text;
}

async function loadPdfJs() {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/skar-ocr/pdf.worker.min.mjs";
  return pdfjs;
}

async function extractPdf(file: File): Promise<ExtractedTimetableDocument> {
  const pdfjs = await loadPdfJs();
  const loading = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()),
    isEvalSupported: false, enableXfa: false, stopAtErrors: true, maxImageSize: 16_000_000 });
  try {
    const pdf = await loading.promise;
    if (pdf.numPages > MAX_PAGES) throw new Error(`This PDF has ${pdf.numPages} pages; import a document with ${MAX_PAGES} pages or fewer.`);
    const pages: string[] = [];
    let usedOcr = false;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = arrangePdfText(content.items as Array<{ str?: string; transform?: number[]; width?: number }>);
      if (text.replace(/\s/g, "").length >= 40) {
        pages.push(text);
      } else {
        const base = page.getViewport({ scale: 1 });
        const basePixels = base.width * base.height;
        if (!Number.isFinite(basePixels) || basePixels <= 0 || basePixels > 1_000_000_000) {
          throw new Error("This PDF page has unsupported dimensions.");
        }
        const scale = Math.min(2, Math.sqrt(MAX_IMAGE_PIXELS / basePixels));
        const viewport = page.getViewport({ scale });
        if (!Number.isFinite(viewport.width) || !Number.isFinite(viewport.height) ||
            viewport.width <= 0 || viewport.height <= 0 || viewport.width * viewport.height > MAX_IMAGE_PIXELS * 1.01) {
          throw new Error("This PDF page is too large to prepare safely for local OCR.");
        }
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const context = canvas.getContext("2d", { alpha: false });
        if (!context) throw new Error("Could not prepare a PDF page for local text recognition.");
        await page.render({ canvas, canvasContext: context, viewport }).promise;
        pages.push(await recognizeCanvas(canvas));
        usedOcr = true;
        canvas.width = 0;
        canvas.height = 0;
      }
      if (pages.join("\n\n").length > MAX_EXTRACTED_CHARS) {
        throw new Error("This timetable contains more than 40,000 characters. Split it into smaller files before importing.");
      }
    }
    const text = cleanExtractedText(pages.join("\n\n"));
    if (text.length < 20) throw new Error("No readable timetable text was found in this PDF.");
    return { name: file.name, text, pages: pdf.numPages, extraction: usedOcr ? "on-device-ocr" : "pdf-text" };
  } finally {
    await loading.destroy();
  }
}

async function extractImage(file: File): Promise<ExtractedTimetableDocument> {
  if (!Capacitor.isNativePlatform()) {
    throw new Error("Screenshot OCR runs privately on-device in the Karma Android app. On the website, upload a text PDF or paste the timetable.");
  }
  if (typeof createImageBitmap !== "function") throw new Error("This browser cannot open the selected image.");
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, Math.sqrt(MAX_IMAGE_PIXELS / (bitmap.width * bitmap.height)), 2800 / bitmap.width, 2800 / bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(bitmap.width * scale));
    canvas.height = Math.max(1, Math.floor(bitmap.height * scale));
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("Could not prepare the image for local text recognition.");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const text = cleanExtractedText(await recognizeCanvas(canvas));
    canvas.width = 0;
    canvas.height = 0;
    if (text.length < 20) throw new Error("No readable timetable text was found in this image.");
    return { name: file.name, text, pages: 1, extraction: "on-device-ocr" };
  } finally {
    bitmap.close();
  }
}

export async function extractTimetableDocument(file: File): Promise<ExtractedTimetableDocument> {
  const format = await inspectTimetableDocument(file);
  return format === "pdf" ? extractPdf(file) : extractImage(file);
}
