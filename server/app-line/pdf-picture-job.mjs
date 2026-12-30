// Started by pdf-picture.ts under its resource limits. Read the checked descriptor, never a document's path or URL.
import { fstatSync, readSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const LONG_SIDE = 4096, MAX_WIDTH = 2400, PIXELS = 12_000_000;

/** @param {number} size @param {number} width */
async function draw(size, width) {
  if (fstatSync(3).size !== size) return;
  const data = new Uint8Array(size);
  for (let at = 0; at < size;) {
    const read = readSync(3, data, at, size - at, at);
    if (!read) return;
    at += read;
  }
  // Fonts and cMaps come from the installed PDF.js package. Passing bytes and disabling worker fetch keeps it on
  // the local file reader. Reject fetch explicitly too, including on Node versions whose permissions lack networking.
  globalThis.fetch = async () => { throw new Error("Network access is disabled."); };
  const entry = import.meta.resolve("pdfjs-dist/legacy/build/pdf.mjs");
  createRequire(entry).resolve("@napi-rs/canvas"); // The canvas is an optional PDF.js dependency.
  const assets = join(dirname(fileURLToPath(entry)), "..", "..");
  const { getDocument, AnnotationMode } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const options = {
    data, verbosity: 0, stopAtErrors: true,
    cMapUrl: join(assets, "cmaps") + sep, standardFontDataUrl: join(assets, "standard_fonts") + sep,
    // PDF.js loads its bundled JavaScript decoders for fax and JPEG 2000 scans from this directory without Wasm.
    wasmUrl: join(assets, "wasm") + sep,
    useWorkerFetch: false, useSystemFonts: false, useWasm: false, enableXfa: false,
    isEvalSupported: false, enableScripting: false, maxImageSize: PIXELS, canvasMaxAreaInBytes: PIXELS * 4,
  };
  const task = getDocument(options);
  try {
    const pdf = await task.promise;
    // An encrypted PDF can open without prompting if it has an empty user password.
    if (await pdf.getPermissions() !== null || (await pdf.getMetadata()).info.EncryptFilterName) return;
    const page = await pdf.getPage(1);
    const natural = page.getViewport({ scale: 1 });
    const long = Math.max(natural.width, natural.height);
    if (!Number.isFinite(long) || natural.width <= 0 || natural.height <= 0) return;
    const scale = Math.min(1, Math.min(width, MAX_WIDTH) / natural.width, LONG_SIDE / long,
      Math.sqrt(PIXELS / (natural.width * natural.height)));
    const viewport = page.getViewport({ scale });
    const w = Math.max(1, Math.floor(viewport.width)), h = Math.max(1, Math.floor(viewport.height));
    if (!(w <= MAX_WIDTH && Math.max(w, h) <= LONG_SIDE && w * h <= PIXELS)) return;

    const { canvas, context } = pdf.canvasFactory.create(w, h);
    await page.render({ canvas, canvasContext: context, viewport, background: "white", annotationMode: AnnotationMode.DISABLE }).promise;
    const { default: sharp } = await import("sharp");
    sharp.cache(false);
    sharp.concurrency(1);
    const rgba = context.getImageData(0, 0, w, h).data;
    const picture = await sharp(rgba, { raw: { width: w, height: h, channels: 4 }, limitInputPixels: PIXELS })
      .webp({ quality: 78 }).toBuffer();
    process.stdout.write(picture);
  } finally { await task.destroy(); }
}

try { await draw(Number(process.argv[2]), Number(process.argv[3])); }
catch { process.exitCode = 1; } // Missing optional canvas, invalid PDF, or a render over budget: the row keeps its badge.
