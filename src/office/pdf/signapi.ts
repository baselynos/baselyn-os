// The small fetch layer between the PDF editor and the server's signature routes (/os/api/office/…): saved signatures
// and initials, the signing certificate, signing a file, checking a signed one.
// Rules it keeps:
//  - Demo mode asks the server nothing and saves nothing: every call says "not available" and the Sign panel works with
//    a signature that lives only on screen.
//  - An install without these routes (404) is "not available" too, never an error on screen.
//  - Signature pictures are fetched and shown as blob URLs, never as an <img> pointed at the server.
import { api, ApiError } from "../../lib/api";
import { isDemo } from "../../lib/demo-mode";
import type { Loc, OfficeMeta } from "../../lib/office";
import { mentionsByteRange } from "./pdfsyntax.ts";

export type SigKind = "signature" | "initials";
export type SigItem = { id: string; kind: SigKind; name: string; width: number; height: number; createdAt: string };
export type Cert = { exists: false } | { exists: true; name: string; email: string; selfSigned: boolean; issuer: string; createdAt: string; notAfter: string; fingerprint: string; imported: boolean };
export type SigCheck = { valid: boolean; coversWholeFile: boolean; changedAfter: boolean; signer: { name: string; email: string }; signedAt: string | null; reason: string | null; selfSigned: boolean; mine: boolean; fingerprint: string; problem: string | null; issuer?: string | null; subFilter?: string | null; validationOnly?: boolean; timestamp?: { by: string; at: string; says: string } | null };
export type Verify = { signed: boolean; signatures: SigCheck[] };
export type SignAt = { folder: Loc; name: string; reason: string; location: string; page: number; x: number; y: number; w: number; h: number };
/** A signed copy, and why it has no trusted timestamp (the time server didn't answer…), for the toast; null when it has one. */
export type Signed = OfficeMeta & { note?: string | null };
/** The server's way of saying the certificate is missing, damaged or out of date (409 with needsCert). */
export const needsCert = (e: unknown) => e instanceof ApiError && e.status === 409 && !!e.data?.needsCert;

const BASE = "/os/api/office/";
/** These routes aren't on this install (or this is demo mode). */
export class Unavailable extends Error { constructor() { super("Not available on this install"); this.name = "Unavailable"; } }
const q = (o: Record<string, string | number>) => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)])).toString();
async function call<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  if (isDemo()) throw new Unavailable();
  try { return await api<T>(BASE + path, init); }
  catch (e) { if (e instanceof ApiError && e.status === 404 && /^not found$/i.test(e.message)) throw new Unavailable(); throw e; }
}
const pdfBody = (bytes: Uint8Array) => new Blob([bytes as BlobPart], { type: "application/pdf" });
/** What a signature's box shows when it's added after another (drawn in its own box by the server): its lines, and a
 *  signature picture (base64). */
export type SigLook = { lines: string[]; picture?: { type: "png" | "jpeg"; data: string } };
/** [4-byte length][the head as JSON][the PDF]: what travels with the PDF (a .p12 to use once, the look). */
export const envelope = (head: object, bytes: Uint8Array) => {
  const h = new TextEncoder().encode(JSON.stringify(head)), len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, h.length);
  return new Blob([len, h, bytes as BlobPart], { type: "application/octet-stream" });
};
const octet = { "content-type": "application/octet-stream" };
/** Bytes as base64 (in pieces: a long one at once overflows the call stack). */
export const base64 = (b: Uint8Array) => { let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };

export const sigApi = {
  list: () => call<{ items: SigItem[] }>("signatures").then((r) => r.items ?? []),
  /** The PNG of a saved signature. */
  async image(id: string): Promise<Blob> {
    if (isDemo()) throw new Unavailable();
    const r = await fetch(`${BASE}signatures/${encodeURIComponent(id)}`);
    if (!r.ok) throw new Error(`Couldn't load that signature (${r.status})`);
    return r.blob();
  },
  add: (kind: SigKind, name: string, png: Blob) => call<SigItem>(`signatures?${q({ kind, name })}`, { method: "POST", body: png, headers: { "content-type": "image/png" } }),
  remove: (id: string) => call<{ ok: true }>(`signatures/${encodeURIComponent(id)}`, { method: "DELETE" }),
  cert: () => call<Cert>("cert"),
  makeCert: (name: string, email: string, replace = false) => call<Cert>("cert", { method: "POST", json: { name, email, replace } }),
  /** `replace` false = refuse (409) when a certificate is already there; the server replaces without asking otherwise. */
  importCert: (p12: string, password: string, replace: boolean) => call<Cert>("cert/import", { method: "POST", json: { p12, password, replace } }),
  dropCert: () => call<{ ok: true }>("cert", { method: "DELETE" }),
  /** "Use once": what a .p12 says about its owner; the server reads it in memory and keeps nothing. */
  peekCert: (p12: string, password: string) => call<Extract<Cert, { exists: true }>>("cert/peek", { method: "POST", json: { p12, password } }),
  /** Sign with a .p12 that isn't kept: it travels with the PDF ([length][{p12, password}][PDF]) and is gone after this request. */
  signOnce: (bytes: Uint8Array, at: SignAt, p12: string, password: string, look?: SigLook) =>
    call<Signed>(`sign?${q({ ...at, once: 1 })}`, { method: "POST", body: envelope({ p12, password, ...(look ? { look } : {}) }, bytes), headers: octet }),
  /** Sign the finished PDF: the server writes a NEW file next to the open one and says what it was named. `look`: what
   *  its box shows, drawn in the box itself (a signature after another). */
  sign: (bytes: Uint8Array, at: SignAt, look?: SigLook) => look
    ? call<Signed>(`sign?${q({ ...at, head: 1 })}`, { method: "POST", body: envelope({ look }, bytes), headers: octet })
    : call<Signed>(`sign?${q(at)}`, { method: "POST", body: pdfBody(bytes), headers: { "content-type": "application/pdf" } }),
  verify: (where: { loc: Loc } | { bytes: Uint8Array }) => ("loc" in where ? call<Verify>(`verify?${q({ loc: where.loc })}`) : call<Verify>("verify", { method: "POST", body: pdfBody(where.bytes), headers: { "content-type": "application/pdf" } })),
};

/** Whether the file may carry a digital signature (a signed PDF always has a /ByteRange): the name read as a token,
 *  however it's spelled (/Byte#52ange too: pdfsyntax.ts). The server's check says whether it really is one. */
export const hasSignature = (bytes: Uint8Array): boolean => mentionsByteRange(bytes);
