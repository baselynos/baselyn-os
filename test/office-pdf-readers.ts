// A second and third reader for the PDF tests: PDFKit (Apple's PDF engine, what Preview uses) through
// scripts/pdfkit-check.swift, compiled once with swiftc into ~/Library/Caches/bwos-office-check/. Opt-in: only with
// BWOS_PDFKIT=1, on a Mac with Xcode's command-line tools (the way BWOS_WORD_ORACLE has Word decide). No window opens.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export const PDFKIT_ON = process.env.BWOS_PDFKIT === "1";
const SRC = "scripts/pdfkit-check.swift", BIN = join(homedir(), "Library", "Caches", "bwos-office-check", "pdfkit-check");
let built: string | null | undefined;
/** The compiled check (built again when the script is newer); null when this machine can't build it. */
export function pdfkitBinary(): string | null {
  if (built !== undefined) return built;
  built = null;
  if (process.platform !== "darwin") return built;
  try {
    if (!existsSync(BIN) || statSync(BIN).mtimeMs < statSync(SRC).mtimeMs) { mkdirSync(join(BIN, ".."), { recursive: true }); execFileSync("swiftc", ["-O", SRC, "-o", BIN], { stdio: "ignore", timeout: 300_000 }); }
    built = BIN;
  } catch { built = null; }
  return built;
}
export type KitAnnot = { type: string; field?: string; kind?: string; control?: string; state?: string; onState?: string; value?: string; contents?: string; rect: number[] };
export type KitPage = { media: number[]; crop: number[]; rotation: number; text: string; annotations: KitAnnot[]; png?: string; pngSize?: [number, number] };
export type Kit = { opened: boolean; encrypted?: boolean; locked?: boolean; pageCount?: number; pages?: KitPage[]; access?: "owner" | "user" | "none"; allows?: Record<"printing" | "copying" | "changes" | "assembly" | "commenting" | "formFilling" | "accessibility", boolean> };
/** What PDFKit sees in a file (and, with `png`, each page drawn at `scale` pixels a point). */
export function pdfkit(bytes: Uint8Array, o: { password?: string; png?: boolean; scale?: number } = {}): Kit {
  const bin = pdfkitBinary();
  if (!bin) throw new Error("PDFKit check unavailable (BWOS_PDFKIT=1 needs macOS and swiftc)");
  const dir = mkdtempSync(join(tmpdir(), "bwos-pdfkit-")), file = join(dir, "in.pdf");
  writeFileSync(file, bytes);
  const args = [file, ...(o.password ? ["--password", o.password] : []), ...(o.png ? ["--png", join(dir, "png"), "--scale", String(o.scale ?? 1)] : [])];
  try { return JSON.parse(execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 << 20 })); }
  catch (e: any) { try { return JSON.parse(String(e.stdout)); } catch { return { opened: false }; } }
}
/** A page PDFKit drew, as RGBA (sharp reads the PNG). */
export async function pdfkitPixels(page: KitPage): Promise<{ w: number; h: number; rgba: Uint8Array } | null> {
  if (!page.png) return null;
  const sharp = (await import("sharp")).default, { data, info } = await sharp(readFileSync(page.png)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { w: info.width, h: info.height, rgba: data };
}
