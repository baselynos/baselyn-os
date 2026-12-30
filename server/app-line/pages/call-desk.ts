// The paired phone can reach the team desk through this page. The bridge has no route of its own on this OS.
import { secret } from "../../child-env.ts";
import { config } from "../../config.ts";
import * as features from "../../features.ts";
import { redact } from "../../redact.ts";
import { looksRaw } from "../../../src/lib/plain-error.ts";
import type { PageAct, PageAction, PageBlock, PageDoc } from "../protocol/messages.ts";
import { CAN, mapStrings, MAX_BYTES } from "./doc.ts";
import { definePage, doc, fail, type PageCtx } from "./kit.ts";

const ACTIONS = ["take_on", "take_off", "dial", "log", "undo", "send_now", "book"] as const;
const UNAVAILABLE = "Call Desk is unavailable. Try again in a moment.";
const REFUSED = "Call Desk couldn't finish that. Check the lead and try again.";
const GONE = "That item is no longer on your Call Desk.";
const OFF = "That action is unavailable right now.";
// These replies contain no request data. Other remote messages are replaced with the local words above.
const REPLIES = new Set([
  "You're taking calls.", "Take calls is off.", "Calling your phone.", "Call logged.", "Call log undone.",
  "Send requested.", "Time booked.", "The business line is unavailable.", "You're already on a call.",
  "That time is no longer open.", "The time was booked, but the call log didn't save.", "This call can no longer be undone.", "Check the email and try again.",
  "Pick a valid callback date.", "Pick a callback date today or later.", "Pick a callback date within 180 days.",
  "Keep the note under 300 characters.", "Enter a price from $1 to $50,000 in whole dollars.",
  "Enter their name for the invite.", "Take calls couldn't be saved. Try again.",
  "Your call list is paused. Check back in a few minutes.",
  "Pick a call outcome.", "Confirm before marking Do Not Call.", "That lead is marked Do Not Call.",
]);
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const words = (x: unknown, max = 20_000): x is string =>
  typeof x === "string" && x.length <= max && !/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(x);
const optionalWords = (x: unknown): x is string | undefined => x === undefined || words(x);
const optionalBool = (x: unknown): x is boolean | undefined => x === undefined || typeof x === "boolean";
const uint = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;

function connection() {
  const url = config.callDesk.url, key = secret("BWOS_CALL_DESK_KEY")?.trim();
  return url && key && key.length >= 24 && /^[!-~]+$/.test(key) ? { url, key } : null;
}
const isCallDeskConfigured = () => connection() !== null;

async function request(route: "fact" | "page" | "act", signal: AbortSignal, limit: number, input?: object): Promise<unknown> {
  const bridge = connection();
  if (!bridge) throw new Error("Call Desk is unavailable");
  const response = await fetch(`${bridge.url}/os/api/phone-bridge/call-desk/${route}`, {
    method: input ? "POST" : "GET", redirect: "error", signal,
    headers: { authorization: `Bearer ${bridge.key}`, ...(input ? { "content-type": "application/json" } : {}) },
    body: input ? JSON.stringify(input) : undefined,
  });
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit) {
    void response.body?.cancel().catch(() => {});
    throw new Error("Call Desk response unavailable");
  }
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
      bytes += value.byteLength;
      if (bytes > limit) throw new Error("Call Desk response too large");
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

const inputFor = (ctx: PageCtx) => ({ path: ctx.path, q: ctx.q, cursor: ctx.cursor, can: CAN.filter((c) => ctx.can(c)) });

async function readFact() {
  try {
    const value = await request("fact", AbortSignal.timeout(2_500), 8 * 1024);
    if (!record(value)) return {};
    const { fact, count, alert } = value, key = connection()?.key;
    const clean = words(fact, 80) && !looksRaw(fact) && !/(?:https?:|www\.|Bearer\b|[a-z0-9_-]{24,})/i.test(fact)
      && redact(fact) === fact && !(key && fact.includes(key)) ? fact.replace(/\s+/g, " ").trim() : "";
    return { ...(clean ? { fact: clean } : {}), ...(uint(count) ? { count: Math.min(count, 999) } : {}), ...(alert === true ? { alert } : {}) };
  } catch {
    return { fact: "Unavailable", alert: true };
  }
}
const FACT_TTL = 15_000;
let factCache: { value: Awaited<ReturnType<typeof readFact>>; expires: number } | undefined;
let factRead: Promise<void> | undefined;
let factVersion = 0;

function fact() {
  if (factCache && Date.now() < factCache.expires) return factCache.value;
  // A bridge fetch uses its own timeout and never takes a shared page read slot.
  if (!factRead) {
    const version = factVersion;
    factRead = readFact().then((value) => {
      if (version === factVersion) factCache = { value, expires: Date.now() + FACT_TTL };
    }).finally(() => { factRead = undefined; });
  }
  return {};
}

function choices(value: unknown): value is NonNullable<PageAction["choose"]> {
  return record(value) && optionalWords(value.value) && Array.isArray(value.options) && value.options.length > 0
    && value.options.length <= 30 && value.options.every((o) => record(o) && words(o.label, 100) && words(o.value, 200));
}
function buttons(value: unknown): PageAction[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error("Invalid Call Desk buttons");
  return value.flatMap((item): PageAction[] => {
    if (!record(item) || !words(item.id, 30) || !words(item.label, 100) || !optionalWords(item.confirm)
      || !optionalBool(item.owner)) throw new Error("Invalid Call Desk button");
    if (!ACTIONS.some((id) => id === item.id)) return [];
    const { id, label, confirm, look, ask, choose, owner } = item;
    if (ask !== undefined && (!record(ask) || !words(ask.hint, 200) || !optionalWords(ask.value) || !optionalBool(ask.long))) {
      throw new Error("Invalid Call Desk prompt");
    }
    if (choose !== undefined && !choices(choose)) throw new Error("Invalid Call Desk choices");
    return [{ id, label, confirm, owner, look: look === "yellow" || look === "red" || look === "plain" ? look : undefined,
      ask: ask && { hint: ask.hint as string, value: ask.value as string | undefined, long: ask.long as boolean | undefined },
      choose: choose && { value: choose.value, options: choose.options.map(({ label, value }) => ({ label, value })) } }];
  });
}
const pagePath = (value: unknown): value is string => words(value, 300) && !/[:?#\\\s]/.test(value) && !value.startsWith("/");
function open(value: unknown) {
  if (value === undefined) return undefined;
  if (!record(value) || !pagePath(value.path)) throw new Error("Invalid Call Desk link");
  return { path: value.path };
}

function block(value: unknown): PageBlock {
  if (!record(value)) throw new Error("Invalid Call Desk block");
  const { kind, title, id, label, sub, body, tone, count, alert, look, items } = value;
  switch (kind) {
    case "buttons": {
      const actions = buttons(value.actions);
      if (actions) return { kind, actions };
      break;
    }
    case "section":
      if (words(label) && optionalWords(count) && optionalBool(alert)) return { kind, label, count, alert };
      break;
    case "row":
      if (words(title) && optionalWords(id) && optionalWords(sub) && optionalWords(value.value)) {
        return { kind, title, id, sub, value: value.value, lines: uint(value.lines) ? value.lines : undefined,
          tone: tone === "alert" || tone === "quiet" ? tone : undefined, open: open(value.open), actions: buttons(value.actions) };
      }
      break;
    case "card":
      if (words(title) && optionalWords(id) && optionalWords(label) && optionalWords(body)) {
        return { kind, title, id, label, body, tone: tone === "alert" ? tone : undefined, open: open(value.open), actions: buttons(value.actions) };
      }
      break;
    case "text":
      if (words(value.text)) return { kind, text: value.text, look: look === "body" || look === "quiet" || look === "label" ? look : undefined };
      break;
    case "markdown":
      if (words(value.text)) return { kind, text: value.text };
      break;
    case "fields":
    case "stats":
      if (Array.isArray(items) && items.every((item) => record(item) && words(item.label) && words(item.value))) {
        return { kind, items: items.map(({ label, value }) => ({ label, value })) };
      }
      break;
  }
  throw new Error("Invalid Call Desk block");
}

// Bound nesting before the kit walks the data for redaction and sealing. The native client owns its field schema.
function jsonTree(value: unknown, depth: number): boolean {
  if (depth < 0) return false;
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => jsonTree(item, depth - 1));
  return record(value) && Object.entries(value).every(([key, item]) =>
    !["__proto__", "constructor", "prototype"].includes(key) && jsonTree(item, depth - 1));
}

function pageDoc(value: unknown, data: boolean): PageDoc {
  if (!record(value) || value.v !== 1 || !words(value.title, 200) || !value.title.trim() || !Array.isArray(value.blocks)) {
    throw new Error("Invalid Call Desk page");
  }
  const { sub, empty, next, every, search, tabs } = value;
  if (!optionalWords(sub) || !optionalWords(empty) || !(next === null || next === undefined || (words(next, 200) && next))
    || (every !== undefined && !uint(every)) || (search !== undefined && (!record(search) || !words(search.hint, 200)))) {
    throw new Error("Invalid Call Desk page options");
  }
  let navigation: PageDoc["tabs"];
  if (tabs !== undefined) {
    if (!Array.isArray(tabs) || tabs.length > 12) throw new Error("Invalid Call Desk tabs");
    navigation = tabs.map((tab) => {
      if (!record(tab) || !words(tab.label, 100) || !pagePath(tab.path) || !optionalBool(tab.on)
        || (tab.count !== undefined && !uint(tab.count))) throw new Error("Invalid Call Desk tab");
      return { label: tab.label, path: tab.path, on: tab.on, count: tab.count };
    });
  }
  return doc(value.title, value.blocks.map(block), {
    sub, empty, next, every, search: search && { hint: search.hint as string }, tabs: navigation, actions: buttons(value.actions),
    ...(data && record(value.data) && value.data.v === 1 && jsonTree(value.data, 16) ? { data: value.data } : {}),
  });
}
function refused(answer: Record<string, unknown>): never {
  const kind = answer.kind === "off" || answer.kind === "not-found" ? answer.kind : "failed";
  const say = typeof answer.say === "string" && REPLIES.has(answer.say) ? answer.say
    : kind === "off" ? OFF : kind === "not-found" ? GONE : REFUSED;
  return fail(kind, say);
}
async function press(ctx: PageCtx, act: PageAct) {
  let answer: unknown;
  try {
    answer = await request("act", AbortSignal.any([ctx.signal, AbortSignal.timeout(15_000)]), 8 * 1024, { ...inputFor(ctx), act });
  } catch {
    ctx.signal.throwIfAborted();
    return fail("failed", UNAVAILABLE);
  }
  if (!record(answer)) return fail("failed", UNAVAILABLE);
  if (answer.ok === false) return refused(answer);
  if (answer.ok !== true) return fail("failed", UNAVAILABLE);
  factVersion++;
  factCache = undefined;
  return {
    ...(typeof answer.say === "string" && REPLIES.has(answer.say) ? { say: answer.say } : {}),
    ...(answer.back === true ? { back: true } : {}),
  };
}

export default definePage({
  area: "callDesk",
  on: () => features.on("callDesk") && isCallDeskConfigured(),
  fact,
  async page(ctx) {
    let answer: unknown;
    try {
      answer = await request("page", AbortSignal.any([ctx.signal, AbortSignal.timeout(10_000)]), MAX_BYTES, inputFor(ctx));
      if (record(answer) && answer.ok === true) {
        const page = pageDoc(answer.doc, ctx.can("data")), key = connection()?.key;
        return key ? mapStrings(page, (text) => text.replaceAll(key, "[hidden]")) : page;
      }
    } catch {
      ctx.signal.throwIfAborted();
      return fail("failed", UNAVAILABLE);
    }
    if (record(answer) && answer.ok === false) return refused(answer);
    return fail("failed", UNAVAILABLE);
  },
  actions: Object.fromEntries(ACTIONS.map((id) => [id, press])),
});
