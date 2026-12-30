// A live voice call from a paired phone (phone app Build 43, `call.start` / `call.send` / `call.end`, `call.event`).
//
// The call itself is the OS's own Live Voice bridge (server/realtime-voice.ts): same key, limits, usage record and
// lookups. This file only stands in for the browser's WebSocket, so a phone on the sealed line can be the caller.
// The provider key never goes near the phone.
//
// The provider writes a reply's sound much faster than it is spoken. A browser on the home network takes it all at
// once; a phone on mobile data would have its line cut by the relay's own limits. So sound goes out at speaking speed,
// a short lead ahead, with everything else kept in order beside it: the words and the state change when they're heard.
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { TURNED_OFF, type CallClient, type CallOptions, LOOK_DEEPER } from "../realtime-voice.ts";
import type { ClientToServerEvent, ServerToClientEvent } from "../../src/lib/realtime-voice.ts";
import type { CallDown, CallUp, Methods } from "./protocol/messages.ts";
import { fail } from "./shared.ts";

/** 100 ms of 24 kHz, 16-bit, one-channel sound. */
const PIECE = 4_800;
const MS_PER_BYTE = 100 / PIECE;
/** How far ahead of the ear the phone is kept: enough to ride out a slow moment, little enough to stop quickly. */
export const LEAD_MS = 1_500;
/** A phone in a call sends sound, or a beat when it is muted, every few seconds. Quiet this long, it is gone. */
export const QUIET_MS = 12_000;
const MAX_UP = 24;
const MAX_HELD = 32;
/** Things waiting to be heard or shown: about six minutes of speech, far past any answer. */
const MAX_QUEUE = 4_000;
const MAX_AUDIO_CHARS = 64_000;
/** The most of an answer a card carries. The whole of it is in the chat. */
const MAX_CARD_TEXT = 8_000;
export const LOST = "The call lost its connection. Try again.";
export const TOO_LONG = "That answer was too long to play, so the call ended.";

type Check = { ok: true } | { ok: false; code: string; reason: string };
type Bridge = {
  precheck: (agent: string) => Check;
  /** The last call's connection, still closing. */
  settled: () => Promise<void> | null;
  attach: (client: CallClient, agent: string, options: CallOptions) => void;
};
type Send = (device: string, p: { call: string; ev: CallDown }) => void;

/** What the bridge sees in place of a browser's socket. */
class PhoneSocket extends EventEmitter {
  readyState = 1;
  private readonly down: (event: ServerToClientEvent) => void;
  constructor(down: (event: ServerToClientEvent) => void) { super(); this.down = down; }
  send(raw: string) { if (this.readyState === 1) this.down(JSON.parse(raw) as ServerToClientEvent); }
  up(event: ClientToServerEvent) { this.emit("message", JSON.stringify(event)); }
  close() {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    this.emit("close");
  }
}

function upOf(value: unknown): CallUp {
  const bad = () => fail("failed", LOST);
  if (!value || typeof value !== "object") return bad();
  const up = value as Record<string, unknown>;
  switch (up.type) {
    case "audio":
      return typeof up.pcm16 === "string" && up.pcm16.length > 0 && up.pcm16.length <= MAX_AUDIO_CHARS
        && up.pcm16.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(up.pcm16) ? { type: "audio", pcm16: up.pcm16 } : bad();
    case "tap": return typeof up.id === "string" && up.id.length <= 64 && typeof up.yes === "boolean" ? { type: "tap", id: up.id, yes: up.yes } : bad();
    case "mode": return typeof up.hold === "boolean" ? { type: "mode", hold: up.hold } : bad();
    case "commit": case "clear": case "interrupt": case "beat": return { type: up.type };
    default: return bad();
  }
}

export function makeLiveCalls(bridge: Bridge, send: Send, now: () => number = Date.now) {
  type Call = ReturnType<typeof open>;
  const calls = new Map<string, Call>(); // one per phone; the bridge allows one on the whole OS
  const asking = new Map<string, object>(); // the newest start of each phone that is still waiting its turn

  function open(device: string, { agent, hold, asks, talk }: Methods["call.start"]["p"], signal: AbortSignal, may: () => boolean) {
    const id = randomUUID();
    let queue: CallDown[] = [], carry: Buffer = Buffer.alloc(0), heardUntil = 0, over = false;
    let timer: NodeJS.Timeout | undefined, lastHeard = now(), next = 0;
    const held = new Map<number, CallUp[]>();
    const say = (ev: CallDown) => send(device, { call: id, ev });

    function pump() {
      clearTimeout(timer);
      timer = undefined;
      if (queue.length > MAX_QUEUE) return finish(TOO_LONG);
      while (queue.length) {
        const item = queue[0];
        if (item.type === "audio") {
          const ahead = heardUntil - now();
          if (ahead > LEAD_MS) { timer = setTimeout(pump, Math.max(20, ahead - LEAD_MS)); timer.unref(); return; }
          heardUntil = Math.max(heardUntil, now()) + Buffer.byteLength(item.pcm16, "base64") * MS_PER_BYTE;
        }
        queue.shift();
        say(item);
      }
    }
    function sound(bytes: Buffer, last = false) {
      carry = carry.length ? Buffer.concat([carry, bytes]) : bytes;
      const end = last ? carry.length - carry.length % 2 : carry.length - carry.length % PIECE;
      for (let at = 0; at < end; at += PIECE)
        queue.push({ type: "audio", pcm16: carry.subarray(at, Math.min(end, at + PIECE)).toString("base64") });
      carry = last ? Buffer.alloc(0) : carry.subarray(end);
    }
    const later = (ev: CallDown) => { sound(Buffer.alloc(0), true); queue.push(ev); pump(); };

    function finish(words: string | null) {
      if (over) return;
      over = true;
      clearTimeout(timer);
      queue = [];
      carry = Buffer.alloc(0);
      held.clear();
      signal.removeEventListener("abort", gone);
      if (calls.get(device)?.id === id) calls.delete(device);
      socket.close();
      socket.removeAllListeners();
      say({ type: "ended", say: words });
    }
    const gone = () => finish(LOST);
    signal.addEventListener("abort", gone, { once: true });

    const socket = new PhoneSocket(event => {
      if (over) return;
      switch (event.type) {
        case "ping":
          return socket.up({ type: "pong" });
        case "session_ready":
          return later({ type: "ready", hold: event.pushToTalk, minutesLeft: event.remainingTodayMinutes, usdPerMinute: event.budgetPerMinUsd });
        case "audio":
          sound(Buffer.from(event.pcm16, "base64"));
          return pump();
        case "barge_in":
          // The owner started talking: what was still to be heard is dropped here and on the phone, words and all.
          queue = queue.filter(item => item.type === "looking" || item.type === "words" && item.from === "you");
          carry = Buffer.alloc(0);
          heardUntil = 0;
          say({ type: "flush" });
          return pump();
        case "state": return later({ type: "state", state: event.state });
        case "transcript": {
          const text = (event.final ? event.text : event.delta) ?? "";
          return text ? later({ type: "words", from: event.role === "user" ? "you" : "agent", id: event.itemId ?? null, text, whole: event.final }) : undefined;
        }
        case "ask":
          // At once, whatever is still being heard: a step that waits is on the screen before it is spoken of.
          return asks ? say({ type: "ask", id: event.id, question: event.question, state: event.state,
            ...(event.text ? { text: event.text.length > MAX_CARD_TEXT ? `${event.text.slice(0, MAX_CARD_TEXT)}…\n\n(The rest is in the chat.)` : event.text } : {}),
            ...(event.title ? { title: event.title } : {}), ...(event.tap ? { tap: true } : {}), ...(event.job ? { job: true } : {}),
            ...(event.chat ? { saved: event.chat === talk ? "here" as const : "chats" as const } : {}) }) : undefined;
        case "tool_status":
          if (asks && event.name === LOOK_DEEPER) return; // it has a card of its own
          return later({ type: "looking", id: event.callId, label: event.label, state: event.state, ...(event.summary ? { summary: event.summary } : {}) });
        case "usage_tick":
          if (now() - lastHeard > QUIET_MS) return finish(LOST);
          if (!may()) return finish(TURNED_OFF);
          return say({ type: "usage", seconds: event.elapsedSec, usd: event.estUsd, minutesLeft: event.remainingTodayMinutes });
        case "error":
          return event.fatal ? finish(event.message) : say({ type: "note", say: event.message });
      }
    });
    socket.on("close", () => finish(null));

    function run(up: CallUp) {
      if (over) return;
      switch (up.type) {
        case "audio": return socket.up(up);
        case "mode": return socket.up({ type: "mode", pushToTalk: up.hold });
        case "tap": return socket.up(up);
        case "beat": return;
        default: return socket.up({ type: up.type } as ClientToServerEvent);
      }
    }
    return {
      id, finish,
      begin: () => !may() ? finish(TURNED_OFF) : bridge.attach(socket as unknown as CallClient, agent,
        { ...(hold === undefined ? {} : { pushToTalk: hold }), ...(asks ? {} : { noCards: true }), ...(talk ? { chat: talk } : {}) }),
      take(n: number, ups: CallUp[]) {
        if (over || n < next || held.has(n)) return;
        held.set(n, ups);
        if (held.size > MAX_HELD) return finish(LOST);
        for (let list = held.get(next); list; list = held.get(next)) {
          held.delete(next++);
          // Only the next send in line shows the phone is still there: a repeat, or one past a gap, never does.
          lastHeard = now();
          list.forEach(run);
        }
      },
    };
  }

  return {
    /** `may`: may this phone call right now? Asked again after any wait, and every second of the call. */
    async start(device: string, p: Methods["call.start"]["p"], signal: AbortSignal, may: () => boolean = () => true): Promise<Methods["call.start"]["r"]> {
      if (typeof p.agent !== "string" || !p.agent || p.agent.length > 200) fail("failed", "Choose an agent on this OS.");
      if (p.hold !== undefined && typeof p.hold !== "boolean") fail("failed", "Try that again.");
      if (p.asks !== undefined && p.asks !== true || p.talk !== undefined && (typeof p.talk !== "string" || !p.talk || p.talk.length > 512)) fail("failed", "Try that again.");
      // A phone that calls again has left its last call (its line dropped before it could say so).
      // The next call opens only when the last one's connection has closed.
      const mine = {};
      asking.set(device, mine);
      try {
        for (;;) {
          calls.get(device)?.finish(null);
          const closing = bridge.settled();
          if (!closing) break;
          await closing;
          signal.throwIfAborted();
          // It called again, or came back on a new line session, while this one waited.
          if (asking.get(device) !== mine) fail("failed", LOST);
          if (!may()) fail("off", TURNED_OFF);
        }
      } finally {
        if (asking.get(device) === mine) asking.delete(device);
      }
      const check = bridge.precheck(p.agent);
      if (!check.ok) fail(check.code === "busy" ? "busy" : check.code === "disabled" || check.code === "no_key" ? "off" : "failed", check.reason);
      const call = open(device, p, signal, may);
      calls.set(device, call);
      // After the answer: the phone knows the call's id before its first event.
      setImmediate(() => { if (calls.get(device) === call) call.begin(); });
      return { call: call.id };
    },
    send(device: string, p: Methods["call.send"]["p"]): Record<string, never> {
      const call = calls.get(device);
      if (!call || call.id !== p.call) fail("not-found", "That call has ended.");
      if (!Number.isSafeInteger(p.n) || p.n < 0 || !Array.isArray(p.up) || p.up.length < 1 || p.up.length > MAX_UP) fail("failed", LOST);
      call!.take(p.n, p.up.map(upOf));
      return {};
    },
    end(device: string, p: Methods["call.end"]["p"]): Record<string, never> {
      const call = calls.get(device);
      if (call && call.id === p.call) call.finish(null);
      return {};
    },
    /** The phone came back on a new line session (it booted again): the call belonged to the last one. */
    left(device: string) {
      asking.delete(device);
      calls.get(device)?.finish(LOST);
    },
  };
}
