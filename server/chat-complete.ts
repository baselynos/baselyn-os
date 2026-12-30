// Chat autocomplete (Settings → Features → Chat autocomplete; OS chat roadmap piece 5): grey words
// in the Crew message box suggesting how the sentence ends, Tab to take them. POST /os/api/crew/complete, the owner's
// own: an agent key is refused even with the cookie, so is any sign-in but the owner's, and so is an OS that asks nobody
// to sign in (server/index.ts; server/features.ts makes it absent there too). Off until the owner switches it on, and
// absent on an OS with no completion model in its config (crew.complete): then the route answers 404 like any area off.
//
// What goes out: the end of the box (src/lib/chat-complete.ts completable: the whole text is checked, then its last 400
// characters; never a / command, never anything that looks like an address, a key, a password or a token), to the
// model in the config, and nothing else. A local model first when configured (Ollama, OpenAI-compatible, or Anthropic
// /v1/messages, on this machine or the home network only: server/chat-complete-target.ts), with a tight time limit; a
// fallback model when "fallback": { "on": true } (either after local fails or cloud-only with no local url, its key
// BWOS_COMPLETE_KEY in the env file, never over plain http to another machine). Nothing is written, logged or kept:
// not the words sent, not the words back. An answer that's late, missing, odd or itself an address or a key is simply
// no suggestion ({ suggestion: "" }), never an error the page would show.
//
// The order a request goes through, each step before the next costs anything: who's asking (server/index.ts), the rate
// limit (RATE), the number at once (ADMIT), the body (4 KB, read within BODY_MS), the text's checks, then the switch,
// read again right before each model is asked, so a request already on its way when the owner turns autocomplete off
// (or Crew) never reaches the fallback; turning it off also stops every request on its way at once (features.onChange).
// One request at a time per person: a new one stops the one before (its answer is { suggestion: "" } at once), and so
// does the page going away (the request's connection closing); a request whose page has already gone stops nothing.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Agent } from "undici";
import { config } from "./config.ts";
import { secret } from "./child-env.ts";
import * as features from "./features.ts";
import { checkTarget, extractWords, headersFor, lookupFor, requestFor, type CompleteModel } from "./chat-complete-target.ts";
import { completable, screen, shape } from "../src/lib/chat-complete.ts";

/** A person's requests: at most this many in this long. The page asks once a pause (500 ms after the last key), so a
 *  person typing flat out stays well under it; a page gone wrong doesn't. */
export const RATE = { max: Number(process.env.NODE_ENV === "test" && process.env.BWOS_COMPLETE_RATE_MAX) || 20, windowMs: 10_000 };
/** At most this many requests at once per person (the one running, the one that stops it, one more arriving), and in all. */
export const ADMIT = { perPerson: 3, total: 12 };
/** The body: at most this big, and all of it within this long (a page sends ~400 characters at once). */
export const BODY_MAX = 4_000;
export const BODY_MS = Number(process.env.NODE_ENV === "test" && process.env.BWOS_COMPLETE_BODY_MS) || 2_000;
const ANSWER_MAX = 64 * 1024; // what's read of the model's answer at most

export type Why = "short" | "slash" | "secret" | "superseded" | "gone" | "timeout" | "unavailable" | "limited" | "busy" | "off";
export type Result = { status: number; body: { suggestion: string; by?: "local" | "fallback"; why?: Why; error?: string }; close?: boolean };

const hits = new Map<string, number[]>();
const running = new Map<string, AbortController>(); // each person's request now asking a model
const asking = new Set<AbortController>(); // every request now asking a model, everyone's
const inflight = new Map<string, number>(); // each person's requests anywhere past the rate limit
let total = 0;

/** Is autocomplete on right now (its switch, and Crew's)? Read again right before each model is asked. */
const enabled = () => features.on("chatComplete");
const OFF = "off"; // the reason a request is stopped with when the switch goes off

/** The switch went off (Settings → Features, or Crew): every request on its way to a model is stopped now. */
export function refit() {
  if (enabled()) return;
  for (const c of asking) c.abort(OFF);
}
features.onChange(refit);

function limited(person: string, now = Date.now()) {
  const recent = (hits.get(person) ?? []).filter((t) => now - t < RATE.windowMs);
  const over = recent.length >= RATE.max;
  if (!over) recent.push(now);
  if (recent.length) hits.set(person, recent); else hits.delete(person);
  return over;
}
function admit(person: string) {
  const mine = inflight.get(person) ?? 0;
  if (mine >= ADMIT.perPerson || total >= ADMIT.total) return false;
  inflight.set(person, mine + 1);
  total++;
  return true;
}
function release(person: string) {
  const mine = (inflight.get(person) ?? 1) - 1;
  if (mine > 0) inflight.set(person, mine); else inflight.delete(person);
  total = Math.max(0, total - 1);
}

/** The request's JSON, at most `max` bytes, all of it within `ms`; or why not. */
function readJson(req: IncomingMessage, max: number, ms: number, gone: AbortSignal): Promise<{ value: unknown } | Result> {
  return new Promise((resolve) => {
    const goneResult = (): Result => ({ status: 200, body: { suggestion: "", why: gone.reason === OFF ? "off" : "gone" }, close: true });
    if (gone.aborted) { req.pause(); return resolve(goneResult()); }
    const chunks: Buffer[] = [];
    let size = 0, done = false;
    const finish = (r: { value: unknown } | Result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      req.off("data", onData); req.off("end", onEnd); req.off("error", onEnd); gone.removeEventListener("abort", onGone);
      if (!("value" in r)) req.pause(); // what's left isn't read: the answer closes the connection (close)
      resolve(r);
    };
    const onData = (c: Buffer) => {
      size += c.length;
      if (size > max) return finish({ status: 413, body: { suggestion: "", error: "That's more than chat autocomplete takes." }, close: true });
      chunks.push(c);
    };
    const onEnd = () => {
      if (gone.aborted) return finish(goneResult());
      try { finish({ value: chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {} }); }
      catch { finish({ status: 400, body: { suggestion: "", error: "text is required" } }); }
    };
    const onGone = () => finish(goneResult());
    const timer = setTimeout(() => finish({ status: 408, body: { suggestion: "", error: "The request took too long to arrive." }, close: true }), ms);
    req.on("data", onData); req.on("end", onEnd); req.on("error", onEnd);
    gone.addEventListener("abort", onGone, { once: true });
    if (req.readableEnded) onEnd();
  });
}

/** The model's answer, read up to ANSWER_MAX (a completion is a few words: anything bigger isn't one). */
async function readCapped(r: Response): Promise<string> {
  if (Number(r.headers.get("content-length")) > ANSWER_MAX) { await r.body?.cancel().catch(() => {}); throw new Error("answer too large"); }
  if (!r.body) return "";
  const reader = r.body.getReader(), parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > ANSWER_MAX) { await reader.cancel().catch(() => {}); throw new Error("answer too large"); }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

// One connection pool per kind of fence (server/chat-complete-target.ts lookupFor): loaded on first use, after Node's own
// fetch is set up (as server/audio-fetch.ts does).
const pools = new Map<string, Agent>();
async function poolFor(m: CompleteModel, role: "local" | "fallback", keyed: boolean) {
  const kind = role === "local" ? "local" : keyed && m.url.startsWith("http:") ? "loopback" : "remote";
  let pool = pools.get(kind);
  if (!pool) {
    const { Agent } = await import("undici");
    pool = new Agent({ connect: { lookup: lookupFor(m, role, keyed) as any, timeout: 3_000 }, keepAliveTimeout: 30_000 });
    pools.set(kind, pool);
  }
  return pool;
}

/** Ask one model; its raw words, or a throw (timeout, no answer, not OK, not the shape asked for, an address refused). */
async function ask(m: CompleteModel, role: "local" | "fallback", prefix: string, signal: AbortSignal, key?: string): Promise<string> {
  checkTarget(m, role, !!key); // an address written as numbers is checked here; a name, on the socket
  const req = requestFor(m, prefix);
  const both = AbortSignal.any([signal, AbortSignal.timeout(m.timeoutMs)]);
  const r = await fetch(req.url, {
    method: "POST", signal: both, redirect: "error",
    headers: headersFor(m, key),
    body: JSON.stringify(req.body),
    dispatcher: await poolFor(m, role, !!key),
  } as RequestInit);
  if (!r.ok) { await r.body?.cancel().catch(() => {}); throw new Error(`HTTP ${r.status}`); }
  const data = JSON.parse(await readCapped(r));
  const words = extractWords(m, data);
  if (words === null) throw new Error("no words in the answer");
  return words;
}

// one line in the journal at most once a minute per kind of failure, never the words
const told = new Map<string, number>();
function note(which: string, e: any) {
  const code = e?.cause?.code ?? e?.code;
  const kind = e?.name === "TimeoutError" ? "didn't answer in time" : code === "ECONNREFUSED" ? "nothing is listening there"
    : code === "EFENCE" || e?.name === "FenceError" || e?.cause?.name === "FenceError" ? "is at an address it may not use" : "answer wasn't usable";
  const k = `${which}:${kind}`, now = Date.now();
  if (now - (told.get(k) ?? 0) < 60_000) return;
  told.set(k, now);
  console.warn(`bwos: chat autocomplete: the ${which} model ${kind}`);
}

/** One request from the box, from the top: the rate limit, admission and the body before anything else. `person` is who's
 *  signed in (server/index.ts has already checked it's the owner). */
export async function handle(person: string, req: IncomingMessage, res: ServerResponse): Promise<Result> {
  const gone = new AbortController();
  res.on("close", () => { if (!res.writableFinished) gone.abort(); });
  if (limited(person)) return { status: 429, body: { suggestion: "", why: "limited", error: `Chat autocomplete asks at most ${RATE.max} times in ${RATE.windowMs / 1000} seconds.` }, close: true };
  if (!admit(person)) return { status: 429, body: { suggestion: "", why: "busy", error: "Chat autocomplete is already answering." }, close: true };
  asking.add(gone);
  try {
    if (!enabled()) { gone.abort(OFF); return { status: 200, body: { suggestion: "", why: "off" }, close: true }; }
    const got = await readJson(req, BODY_MAX, BODY_MS, gone.signal);
    if (!("value" in got)) return got;
    return await complete(person, got.value, gone.signal);
  } finally { asking.delete(gone); release(person); }
}

/** The request once its body is read. `gone` fires when the page stops waiting (or the switch went off). */
export async function complete(person: string, raw: unknown, gone: AbortSignal): Promise<Result> {
  if (!raw || typeof raw !== "object" || typeof (raw as any).text !== "string") return { status: 400, body: { suggestion: "", error: "text is required" } };
  const ok = completable((raw as any).text);
  if (!("prefix" in ok)) return { status: 200, body: { suggestion: "", why: ok.skip } };
  const models = config.crew.complete;
  if (!models) return { status: 200, body: { suggestion: "", why: "unavailable" } };
  if (!enabled()) return { status: 200, body: { suggestion: "", why: "off" } };
  // a page that has already gone stops nothing: the request that's running stays the one that's running
  if (gone.aborted) return { status: 200, body: { suggestion: "", why: gone.reason === OFF ? "off" : "gone" } };

  // the request before this one, still waiting: it's stopped, its answer is no suggestion
  running.get(person)?.abort();
  const mine = new AbortController();
  running.set(person, mine);
  asking.add(mine);
  const signal = AbortSignal.any([mine.signal, gone]);
  const stopped = (): Result | null => (mine.signal.aborted ? { status: 200, body: { suggestion: "", why: mine.signal.reason === OFF ? "off" : "superseded" } }
    : gone.aborted ? { status: 200, body: { suggestion: "", why: gone.reason === OFF ? "off" : "gone" } } : null);
  const words = (said: string) => {
    const s = shape(ok.prefix, said);
    return s && !screen(ok.prefix + s) ? s : ""; // shape() checks this too: the words back are checked whatever made them
  };
  try {
    let timedOut = false;
    if (models.local) {
      try {
        const said = await ask(models.local, "local", ok.prefix, signal);
        return stopped() ?? { status: 200, body: { suggestion: words(said), by: "local" } };
      } catch (e: any) {
        const s = stopped();
        if (s) return s;
        timedOut = e?.name === "TimeoutError";
        note("local", e);
      }
      // the switch is read again right before the fallback: off since the local model was asked, nothing more goes
      if (!enabled()) return { status: 200, body: { suggestion: "", why: "off" } };
    }
    if (models.fallback) {
      try {
        const said = await ask(models.fallback, "fallback", ok.prefix, signal, secret("BWOS_COMPLETE_KEY") || undefined);
        return stopped() ?? { status: 200, body: { suggestion: words(said), by: "fallback" } };
      } catch (e: any) {
        const s = stopped();
        if (s) return s;
        timedOut = e?.name === "TimeoutError";
        note("fallback", e);
      }
    }
    return { status: 200, body: { suggestion: "", why: timedOut ? "timeout" : "unavailable" } };
  } finally {
    asking.delete(mine);
    if (running.get(person) === mine) running.delete(person);
  }
}
