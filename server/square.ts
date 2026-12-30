// Pay by card on an invoice (Square over a new Stripe
// account): one Square payment link for the invoice's exact total. Square keeps the card details and the money lands in
// his Square account. Nothing here sends anything to a client, and there's no key in the repo: the token is
// SQUARE_ACCESS_TOKEN in this host's env file, the location is config finance.squareLocation. Without both, a link made
// by hand in the Square Dashboard can still be pasted in.
import { randomUUID } from "node:crypto";
import { config } from "./config.ts";
import { secret } from "./child-env.ts";

/** Where a Square call goes: Square's own https address. A stand-in (BWOS_SQUARE_URL) only under the test runner
 *  (NODE_ENV=test), so a setting on a real OS can never send a key anywhere else. */
export const squareBase = (nodeEnv = process.env.NODE_ENV, standIn = process.env.BWOS_SQUARE_URL) =>
  nodeEnv === "test" && standIn ? standIn : "https://connect.squareup.com";
const base = () => squareBase();
export const on = () => !!secret("SQUARE_ACCESS_TOKEN") && !!config.finance.squareLocation;

/** A checkout page for this exact amount, or a plain-words reason why not. */
export async function payLink(cents: number, name: string): Promise<string> {
  if (!on()) throw new Error("Square isn't connected on this OS yet. Paste a payment link from the Square Dashboard instead.");
  if (!Number.isInteger(cents) || cents < 100) throw new Error("A card link needs a total of at least $1.");
  const r = await fetch(`${base()}/v2/online-checkout/payment-links`, {
    method: "POST",
    headers: { authorization: `Bearer ${secret("SQUARE_ACCESS_TOKEN")}`, "content-type": "application/json", "square-version": "2024-10-17" },
    body: JSON.stringify({ idempotency_key: randomUUID(), quick_pay: { name: name.slice(0, 255), price_money: { amount: cents, currency: "USD" }, location_id: config.finance.squareLocation } }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => { throw new Error("Couldn't reach Square, so the invoice wasn't made. Try again, or turn off the card link."); });
  const body: any = await r.json().catch(() => ({}));
  const url = body?.payment_link?.url;
  if (!r.ok || !url) throw new Error(`Square said no, so the invoice wasn't made: ${body?.errors?.[0]?.detail ?? `error ${r.status}`}`);
  return url;
}

/** One harmless read with a key being handed over (server/secret-asks.ts), before it's saved anywhere: whether Square
 *  took it ("refused": not a key it knows, 401; "forbidden": a real key without the permission payment links need, a
 *  403 whose reply names that missing permission, INSUFFICIENT_SCOPES). Any other 403 is a failed check, never a verdict
 *  on the key (fix pass 2, G1). Square's reply is read only for its error codes (16 KB at most); nothing of it is kept
 *  or shown. */
export async function checkKey(token: string): Promise<"accepted" | "refused" | "forbidden" | "unreachable"> {
  if (!/^[\x21-\x7e]+$/.test(token)) return "refused"; // (no Square token has a space or a letter outside ASCII)
  try {
    const r = await fetch(`${base()}/v2/online-checkout/payment-links?limit=1`, {
      headers: { authorization: `Bearer ${token}`, "square-version": "2024-10-17" }, redirect: "manual", signal: AbortSignal.timeout(10_000),
    });
    if (r.status === 403) return (await scopeMissing(r)) ? "forbidden" : "unreachable";
    await r.body?.cancel();
    return r.ok ? "accepted" : r.status === 401 ? "refused" : "unreachable";
  } catch { return "unreachable"; }
}

/** Whether a 403 from Square names the missing permission (its errors' code INSUFFICIENT_SCOPES), read from at most
 *  16 KB of the reply. */
async function scopeMissing(r: Response): Promise<boolean> {
  const reader = r.body?.getReader();
  if (!reader) return false;
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      size += value.length;
      if (size > 16_384) return false;
    }
  } finally { await reader.cancel().catch(() => {}); }
  try {
    const body = JSON.parse(Buffer.concat(parts).toString("utf8"));
    return Array.isArray(body?.errors) && body.errors.some((e: any) => e?.code === "INSUFFICIENT_SCOPES");
  } catch { return false; }
}
