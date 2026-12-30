// What the Messages tests share (test/messages*.test.ts): a throwaway OS with Messages on, a stand-in OS made of keys in
// this process, and door calls signed the way server/messages.ts signs them (docs/MESSAGES.md, "The door"). All names
// are made up; every key is made fresh here.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, type Box } from "./helpers.ts";
import * as mc from "../server/messages-crypto.ts";
import { INVITE_PREFIX } from "../src/lib/messages.ts";

export const DOOR = "/os/api/people/v1";
export const FAMILY = "family-token-" + "f".repeat(24), VIEWER = "viewer-token-" + "v".repeat(24), CALLER = "caller-token-" + "c".repeat(24);
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until<T>(get: () => Promise<T> | T, ok: (v: T) => boolean, what: string, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  let v = await get();
  while (!ok(v)) {
    if (Date.now() > end) assert.fail(`waited ${ms / 1000} s for ${what}; last: ${JSON.stringify(v).slice(0, 400)}`);
    await sleep(100);
    v = await get();
  }
  return v;
}
/** Every file under a folder that holds these bytes anywhere (the OS's data: JSON, SQLite and its journal). The OS is
 *  running and saves by swapping a temporary file in, so a file can go between the listing and the look. Its bytes may
 *  now be under a name already read, so that look starts over; skipping the file could miss them. */
export function holding(dir: string, needle: string): string[] {
  const want = Buffer.from(needle, "utf8");
  let found: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name), st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (st.isFile() && readFileSync(p).includes(want)) found.push(p);
    }
  };
  for (let left = 200; ; left--) {
    found = [];
    try { walk(dir); return found; }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT" || !left) throw e; }
  }
}

export type Side = { name: string; box: Box; srv: ChildProcess; api: ReturnType<typeof client>; env: NodeJS.ProcessEnv; data: string };
export async function side(name: string, extra: NodeJS.ProcessEnv = {}, shape?: (c: any) => void): Promise<Side> {
  const box = await sandbox();
  configure(box, (c) => {
    c.instance = { product: `${name} OS`, owner: name, brand: name, short: "OS", pronoun: "they" };
    c.features = { messages: true };
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Ada" }] };
    c.workspaces = [{ name: "OS data", path: join(box.dir, "data") }];
    shape?.(c);
  });
  const env = { BWOS_PREVIEWS: "off", BWOS_MESSAGES_RETRY_MS: "300", BWOS_USERS: `kin:family:${FAMILY},watcher:viewer:${VIEWER},dialer:caller:${CALLER}`, ...extra };
  const srv = await start(box, env);
  return { name, box, srv, api: client(box), env, data: join(box.dir, "data") };
}
export const notes = async (s: Side) => ((await s.api.get("/os/api/notify?limit=200")).data.items as any[]).filter((n) => n.category === "messages");
export const person = async (s: Side, id: string) => ((await s.api.get("/os/api/messages")).data.people as any[]).find((p) => p.id === id);
export const thread = async (s: Side, id: string) => (await s.api.get(`/os/api/messages/people/${id}`)).data;
export const item = async (s: Side, id: string, msg: string) => ((await thread(s, id)).items as any[]).find((i) => i.id === msg);
export const overview = async (s: Side) => (await s.api.get("/os/api/messages")).data;
export const decode = (code: string) => JSON.parse(Buffer.from(code.slice(INVITE_PREFIX.length), "base64url").toString("utf8"));
export const encode = (v: unknown) => INVITE_PREFIX + Buffer.from(JSON.stringify(v)).toString("base64url");
/** The yes to an invite that points at the owner's own network names the very address it was asked about. */
export const yesTo = (code: string) => new URL(decode(code).url).host;
/** A join's body with that yes. */
export const yesJoin = (code: string) => ({ code, local: yesTo(code) });
export const outFile = (s: Side, link: string) => { try { return JSON.parse(readFileSync(join(s.data, "messages", `out-${link}.json`), "utf8")); } catch { return null; } };
export const linksFile = (s: Side) => JSON.parse(readFileSync(join(s.data, "messages", "links.json"), "utf8"));
export const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as any).port)));

/** A stand-in OS: its card key, a box key, its card (signed) and fingerprint. */
export type StandIn = { name: string; sign: mc.KeyPair; box: mc.KeyPair; boxKey: mc.BoxKey; card: mc.Card; fp: string };
export const standIn = (name: string, at = Date.now()): StandIn => {
  const sign = mc.signPair(), box = mc.boxPair();
  return { name, sign, box, boxKey: mc.signBox(sign, { id: mc.newId(12), pub: box.pub, createdAt: at }), card: mc.makeCard(sign, name), fp: mc.fp(sign.pub) };
};

export type Called = { status: number; data: any; raw: Buffer; nonce: string; signed: boolean; sent: { headers: Record<string, string>; body: Buffer; path: string; caller: string }; signedBy: (pub: string) => boolean };
/** One door call, signed by `who` (its card key; `link` empty for the first knock) as an OS signs it. `o.sigBody` signs
 *  other bytes than it sends; `o.at` and `o.nonce` set those. */
export async function call(base: string, path: string, who: { sign: mc.KeyPair; link: string | null }, body: unknown,
  o: { at?: number; nonce?: string; headers?: Record<string, string>; raw?: string | Buffer; sigBody?: Buffer; method?: string } = {}): Promise<Called> {
  const bytes = o.raw !== undefined ? Buffer.from(o.raw) : Buffer.from(JSON.stringify(body ?? {}));
  const at = o.at ?? Date.now(), nonce = o.nonce ?? mc.newId(16), full = DOOR + path, method = o.method ?? "POST";
  const sig = mc.signDoor(who.sign, { method, path: full, link: who.link ?? "", at, nonce, body: o.sigBody ?? bytes });
  const headers: Record<string, string> = { "content-type": "application/json", "x-bwos-at": String(at), "x-bwos-nonce": nonce, "x-bwos-sig": sig, ...(who.link && { "x-bwos-link": who.link }), ...o.headers };
  return send(base, full, headers, bytes, method, who.sign.pub);
}
/** The same request again, byte for byte (what someone who copied it off the wire could send). */
export const replay = (base: string, c: Called, change: { body?: Buffer; headers?: Record<string, string> } = {}) =>
  send(base, c.sent.path, { ...c.sent.headers, ...change.headers }, change.body ?? c.sent.body, "POST", c.sent.caller);
/** The call as it went, the way the host reads it from the wire (what its answer is bound to). */
export const callOf = (method: string, path: string, headers: Record<string, string | string[] | undefined>, body: Uint8Array): mc.DoorCall => {
  const one = (n: string) => String(headers[n] ?? "");
  return { method, path, link: one("x-bwos-link"), at: Number(one("x-bwos-at")), nonce: one("x-bwos-nonce"), body };
};
async function send(base: string, path: string, headers: Record<string, string>, body: Buffer, method: string, caller: string): Promise<Called> {
  const r = await fetch(base + path, { method, headers, body: method === "GET" ? undefined : body });
  const raw = Buffer.from(await r.arrayBuffer());
  let data: any = raw.toString("utf8");
  try { data = JSON.parse(data); } catch { /* as text */ }
  const asig = r.headers.get("x-bwos-sig"), nonce = headers["x-bwos-nonce"] ?? "";
  const call = callOf(method, path, headers, body);
  return {
    status: r.status, data, raw, nonce, signed: !!asig, sent: { headers, body, path, caller },
    signedBy: (pub) => !!asig && mc.verifyAnswer(pub, { status: r.status, body: raw, call, caller }, asig),
  };
}

/** A stand-in linked to an OS through one of its invites (the first knock), and said yes to. */
export async function linkedTo(host: Side, kit: StandIn, o: { accept?: boolean; headers?: Record<string, string> } = {}) {
  const inv = await host.api.post("/os/api/messages/invites", { url: host.box.base });
  assert.equal(inv.status, 200, JSON.stringify(inv.data));
  const raw = decode(inv.data.code);
  const made = await call(host.box.base, "/link", { sign: kit.sign, link: null }, { token: raw.token, card: kit.card, box: kit.boxKey }, { headers: o.headers });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.ok(made.signedBy(raw.card.sign), "the first knock's answer is signed by the invite's card key");
  const link = made.data.link as string;
  if (o.accept !== false) assert.equal((await host.api.post(`/os/api/messages/people/${link}/accept`)).status, 200);
  return { link, pin: raw.card.sign as string, hostBox: mc.boxKeyOf(made.data.box, raw.card.sign)!, token: raw.token as string, made };
}

/** A stand-in host OS on loopback: it answers Sam's door calls as `on` says, signing what it says with its card key (or
 *  another's, or not at all). `sam` is the caller's card key and box key, learned from its first knock. */
export type Knock = { path: string; body: any; raw: Buffer; headers: IncomingMessage["headers"] };
export type Say = (status: number, data: Record<string, unknown>, o?: { by?: StandIn; unsigned?: boolean; delay?: number; call?: (c: mc.DoorCall) => mc.DoorCall; bytes?: (b: Buffer) => Buffer }) => void;
export async function fakeHost(host: StandIn, on: (k: Knock, say: Say) => void | Promise<void>) {
  const state = { samSign: "", samBox: null as mc.BoxKey | null, calls: [] as Knock[] };
  const srv = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks);
    let body: any = null;
    try { body = JSON.parse(raw.toString("utf8")); } catch { /* not JSON */ }
    const path = (req.url ?? "").slice(DOOR.length);
    if (path === "/link" && body?.card) { state.samSign = body.card.sign; state.samBox = mc.boxKeyOf(body.box, body.card.sign); }
    else if (body?.box && state.samSign) state.samBox = mc.boxKeyOf(body.box, state.samSign) ?? state.samBox;
    const k: Knock = { path, body, raw, headers: req.headers };
    state.calls.push(k);
    // (an answer is bound to the call it answers and to the caller's card key: `o.call` binds it to another call instead)
    const caller = path === "/link" ? String(body?.card?.sign ?? "") : state.samSign;
    const call = callOf(req.method ?? "POST", req.url ?? "", req.headers, raw);
    const say: Say = (status, data, o = {}) => {
      const by = o.by ?? host;
      const plain = Buffer.from(JSON.stringify({ ...data, card: by.card, box: by.boxKey }));
      const bytes = o.bytes ? o.bytes(plain) : plain; // (`bytes`: the answer written otherwise, signed as written)
      const go = () => {
        if (res.writableEnded) return;
        const sig = mc.signAnswer(by.sign, { status, body: bytes, call: o.call ? o.call(call) : call, caller });
        res.writeHead(status, { "content-type": "application/json", ...(!o.unsigned && { "x-bwos-sig": sig }) });
        res.end(bytes);
      };
      if (o.delay) setTimeout(go, o.delay); else go();
    };
    await on(k, say);
  });
  const port = await listen(srv);
  return { srv, port, url: `http://127.0.0.1:${port}`, state, close: () => { srv.closeAllConnections(); srv.close(); } };
}
/** A message sealed by a stand-in for a real OS's link (as that OS's peer would seal it). */
export function sealFrom(kit: StandIn, o: { link: string; toFp: string; toBox: { id: string; pub: string }; n: number; fields: Record<string, unknown>; id?: string; at?: number }) {
  const id = o.id ?? mc.newId();
  const body = Buffer.from(JSON.stringify({ v: 1, id, link: o.link, from: kit.fp, to: o.toFp, n: o.n, at: o.at ?? Date.now(), ...o.fields }));
  return mc.seal({ id, link: o.link, body, sign: kit.sign, to: o.toBox });
}

export const undoProbe = { NODE_OPTIONS: "--import=" + new URL("./fixtures/undo-clock.ts", import.meta.url).href };
export async function sweepAt(s: Side, at: number) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(join(s.data,"tick"), String(at));
  s.srv.kill("SIGUSR2");
  const result = await until(() => {
    try { return JSON.parse(readFileSync(join(s.data,"ticked"),"utf8")); } catch { return null; }
  }, tick => tick?.at === at, "minute sweep");
  assert.equal(result.status,"ok");
}
