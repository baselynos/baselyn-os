// The fetch layer for signing with a CAC (server/office-cac.ts, /os/api/office/cac/…): the paired Macs and their cards,
// a pairing code, a signing job and following it to the end. Same rules as signapi.ts: demo mode asks the server
// nothing, and an install without these routes is "not available", never an error on screen.
import { api, ApiError } from "../../lib/api";
import { isDemo } from "../../lib/demo-mode";
import type { Signed } from "./signapi.ts";
import { Unavailable, envelope, type Cert, type SigLook, type SignAt } from "./signapi.ts";

export type CacCard = {
  id: string; name: string; email: string | null; issuer: string; notAfter: string; kind: "rsa" | "ec" | null; signing: boolean; why: string | null;
  inReader: boolean; chain: number;
  alsoOn: string[]; // other paired Macs that say they have this same card: one of them may not be his
};
export type CacDevice = { id: string; name: string; createdAt: string; lastSeenAt: string | null; online: boolean; cards: CacCard[] };
/** A card as the signing dialog offers it: its signing certificate on one paired Mac. A job goes to that Mac only. */
export type CacOffer = CacCard & { device: string; deviceName: string; online: boolean };
/** One card on one Mac (the same card can show up on two). */
export const cardKey = (c: CacOffer) => `${c.device}:${c.id}`;
export type CacState = { devices: CacDevice[]; pairing: { expiresAt: string } | null; cards: CacOffer[] };
export type CacJobState = "waiting" | "preparing" | "confirm" | "signed" | "cancelled" | "failed" | "expired";
export type CacJob = {
  id: string; state: CacJobState; why: "helper" | "card" | null; message: string; card: string; device: string;
  createdAt: string; until: string | null; file: Signed | null;
};
export const FINAL: CacJobState[] = ["signed", "cancelled", "failed", "expired"];

const BASE = "/os/api/office/cac";
async function call<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  if (isDemo()) throw new Unavailable();
  try { return await api<T>(BASE + path, init); }
  catch (e) { if (e instanceof ApiError && e.status === 404 && /^not found$/i.test(e.message)) throw new Unavailable(); throw e; }
}
const q = (o: Record<string, string | number>) => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)])).toString();
const keyOf = (j: CacJob) => `${j.state}:${j.why}:${j.device}`;

export const cacApi = {
  state: () => call<CacState>(""),
  pair: () => call<{ code: string; expiresAt: string }>("/pair", { method: "POST" }),
  stopPairing: () => call<{ ok: true }>("/pair", { method: "DELETE" }),
  unpair: (id: string) => call<{ ok: true }>(`/devices/${encodeURIComponent(id)}`, { method: "DELETE" }),
  /** Start a signature: answers at once with the job, which then waits for the Mac and the card. */
  sign: (bytes: Uint8Array, at: SignAt & { card: string; device: string; doc: string; where: string }, look?: SigLook) => look
    ? call<CacJob>(`/sign?${q({ ...at, head: 1 })}`, { method: "POST", body: envelope({ look }, bytes), headers: { "content-type": "application/octet-stream" } })
    : call<CacJob>(`/sign?${q(at)}`, { method: "POST", body: new Blob([bytes as BlobPart], { type: "application/pdf" }), headers: { "content-type": "application/pdf" } }),
  /** Where the job is; with `after`, the server holds the answer until something changes (up to 20 s). */
  job: (id: string, after?: CacJob) => call<CacJob>(`/jobs/${encodeURIComponent(id)}${after ? `?${q({ after: keyOf(after) })}` : ""}`),
  cancel: (id: string) => call<CacJob>(`/jobs/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

/** Follow a job until it ends, telling `onChange` each step. Network trouble is retried for a while; the job is the
 *  server's, so a closed tab or a dropped connection on the phone doesn't stop the Mac from signing. */
export async function follow(first: CacJob, onChange: (j: CacJob) => void, stop: { stopped: boolean }): Promise<CacJob> {
  let j = first, misses = 0;
  onChange(j);
  while (!FINAL.includes(j.state) && !stop.stopped) {
    try { const next = await cacApi.job(j.id, j); misses = 0; if (keyOf(next) !== keyOf(j) || next.message !== j.message) onChange(next); j = next; }
    catch (e) {
      if (e instanceof ApiError && e.status === 404) throw e; // the job is gone (the OS restarted)
      if (++misses > 20) throw e;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  return j;
}

/** The card's certificate in the shape the signature block's words are made from (`Digitally signed by …`). */
export const certOf = (c: CacOffer): Extract<Cert, { exists: true }> => ({
  exists: true, name: c.name, email: c.email ?? "", selfSigned: false, issuer: c.issuer, createdAt: "", notAfter: c.notAfter, fingerprint: c.id, imported: true,
});
