import { createHash, randomUUID } from "node:crypto";
import type { WebSocket } from "ws";
import * as features from "../features.ts";
import { config } from "../config.ts";
import { revokePhoneInstalls } from "../project-builds.ts";
import { events, exportFile, fileReceivedUpload, handle, homeDevices, phones, finishUpload, pullChunk, pullRange, pushChunk, removedNotice, uploadOffset, sessionFor, type Session } from "./index.ts";
import { phoneForward, phoneForwardViews } from "./forwards.ts";
import { ownerLink } from "./owner-send.ts";
import { brainLink } from "./brain.ts";
import { asksLink } from "./line-asks.ts";
import * as lineFiling from "./line-filing.ts";
import { filingErrorOf } from "./filing.ts";
import { CHUNK, MAX_RANGE_CHUNK } from "./files.ts";
import { knownPhones, phoneGone } from "../online.ts";
import { errorOf, fail, LineFailure } from "./shared.ts";
import type { Ev } from "./protocol/messages.ts";
import type { PushNote } from "./push.ts";

export function attach(ws: WebSocket, development: boolean, pushAck = false) {
  const sessions = new Map<string, { session: Session; controller: AbortController }>(), revoked = new Set<string>();
  const requests = new Map<string, AbortController>();
  let pending = 0;
  const send = (frame: unknown, written?: (ok: boolean) => void) => {
    if (ws.readyState !== ws.OPEN) return false;
    if (ws.bufferedAmount > 2 * 1024 * 1024) { ws.close(1013); return false; }
    ws.send(JSON.stringify(frame), (error) => {
      if (error) ws.terminate();
      written?.(!error);
    });
    return true;
  };
  const owner = development ? undefined : ownerLink(send, exportFile);
  const brain = development ? undefined : brainLink(send);
  const asks = development ? undefined : asksLink(send);
  // The phone line's read / unread / done door (line-filing.ts): only on the line's own socket, never a phone's.
  const filingDoor = development ? undefined : lineFiling.door(send);
  let filings: Promise<unknown> = Promise.resolve();
  const aborted = () => new LineFailure("busy", "That request was interrupted. Try again.");
  // The line is here (again): a phone removed while it was away is forgotten now, not when somebody next opens Settings.
  const whoIsPaired = async (again: boolean) => {
    if (ws.readyState !== ws.OPEN || !knownPhones().length) return;
    if (!(await phones.snapshot()).connected && again) setTimeout(() => void whoIsPaired(false).catch(() => {}), 15_000).unref();
  };
  if (!development) void whoIsPaired(true).catch(() => {});
  // (an event can be worked out per phone: `ev` a function of the phone's session, index.ts emitEach)
  const announce = (ev: Ev | ((session: Session) => Ev | undefined), recipient?: string) => {
    if (!features.on("appLine")) return;
    for (const [device, { session }] of sessions) {
      if (!session.booted || session.signal.aborted || revoked.has(device) || (recipient && recipient !== device)) continue;
      try {
        const event = typeof ev === "function" ? ev(session) : ev;
        if (event) send({ device, event });
      } catch { console.error("[app line] A phone event could not be sent."); }
    }
  };
  const cancel = (device: string) => {
    revoked.add(device);
    revokePhoneInstalls(device);
    const scope = sessions.get(device);
    sessions.delete(device);
    scope?.controller.abort(new LineFailure("removed", removedNotice));
    return !!scope;
  };
  const removed = (device: string, ev: Ev) => {
    if (cancel(device)) send({ device, event: ev });
  };
  type PushDone = (accepted: boolean) => void;
  const pushAcks = new Map<string, { waiters: PushDone[]; settle: PushDone }>();
  const push = (note: PushNote, done?: PushDone, deliveryId?: string) => {
    if (!features.on("appLine")) { done?.(false); return; }
    const frame = { t: "push.notify", note, timeZone: config.jot.timezone };
    if (!done || !pushAck) {
      if (!send(frame, done)) done?.(false);
      return;
    }
    const id = !deliveryId ? randomUUID() : /^[a-zA-Z0-9_-]{1,96}$/.test(deliveryId)
      ? deliveryId : createHash("sha256").update(deliveryId).digest("hex");
    const pending = pushAcks.get(id);
    if (pending) { pending.waiters.push(done); return; }
    if (pushAcks.size >= 64) { done(false); return; }
    const waiters = [done];
    const settle = (accepted: boolean) => {
      clearTimeout(timer);
      pushAcks.delete(id);
      for (const waiter of waiters) waiter(accepted);
    };
    const timer = setTimeout(() => settle(false), 5_000).unref();
    pushAcks.set(id, { waiters, settle });
    if (!send({ ...frame, id })) settle(false);
  };
  events.on("event", announce);
  events.on("removed", removed);
  if (!development) events.on("push", push);
  ws.on("error", () => ws.terminate());
  ws.once("close", () => {
    events.off("event", announce);
    events.off("removed", removed);
    if (!development) events.off("push", push);
    for (const { settle } of pushAcks.values()) settle(false);
    owner?.close();
    brain?.close();
    asks?.close();
    filingDoor?.stop();
    for (const controller of requests.values()) controller.abort(aborted());
    for (const [device, { controller }] of sessions) {
      // The relay cannot report a phone removal while its socket to the OS is down.
      revokePhoneInstalls(device);
      controller.abort(new LineFailure("busy", "Your OS connection was interrupted. Try again."));
    }
    sessions.clear();
  });

  ws.on("message", async (raw, binary) => {
    if (binary || !features.on("appLine")) { ws.close(1008); return; }
    pending++;
    let id = "";
    let recipient: string | undefined;
    let filing = false;
    let job: AbortController | undefined;
    let signal: AbortSignal | undefined;
    try {
      const frame = JSON.parse(raw.toString());
      if (!frame || typeof frame !== "object") fail("failed", "Reconnect to your OS.");
      filing = !development && !frame.req && !frame.fileExport && Object.hasOwn(frame, "fileUpload");
      id = typeof frame.id === "string" ? frame.id.slice(0, 180) : "";
      if (!development && frame.t === "push.result") {
        if (typeof frame.id === "string") pushAcks.get(frame.id)?.settle(frame.ok === true);
        return;
      }
      if (owner && frame.t === "agent.say.result") { owner.result(frame); return; }
      if (brain && frame.t === "agent.control.result") { brain.result(frame); return; }
      if (asks && frame.t === "agent.asks") { asks.asks(frame); return; }
      if (asks && frame.t === "agent.answer.result") { asks.result(frame); return; }
      if (owner && frame.t === "cancel" && id) { requests.get(id)?.abort(aborted()); return; }
      if (!development && frame.t === "cancel" && typeof frame.device === "string") { cancel(frame.device); phoneGone(frame.device); return; } // (it was removed, on a phone or here)
      if (pending > 64) fail("busy", "Your OS is busy. Try again in a moment.");
      if (!development && frame.t === "chat.forward" && id) {
        send({ id, saved: features.on("crew") && phoneForward(frame) });
        return;
      }
      if (!development && frame.t === "chat.forwardViews" && id) {
        send({ id, ...(features.on("crew") && phoneForwardViews(frame)) });
        return;
      }
      if (filingDoor && frame.t === "chat.filing") { // answered in the order they came: a press is made on what the one before left
        const door = filingDoor;
        await (filings = filings.then(() => door.ready(frame)).catch(() => {}).then(() => { send(door.handle(frame)); }));
        return;
      }
      if (owner && id) {
        if (requests.has(id)) return;
        job = new AbortController();
        requests.set(id, job);
        signal = job.signal;
      }
      // A reverse export is scoped to a pending OS owner send. Phone work is scoped by the outer device below.
      if (owner && signal && frame.fileExport && typeof frame.fileExport === "object" && !Array.isArray(frame.fileExport)) {
        const result = await owner.export(frame.fileExport, signal);
        if (!signal.aborted) send({ id, ...result });
        return;
      }
      if (development && frame.pair) {
        const paired = homeDevices.pair(frame.pair, frame.verifiedKey);
        send({ id, device: paired.deviceId, paired });
        return;
      }
      if (development && frame.pairStatus) {
        const { device, verifiedKey } = frame.pairStatus;
        send({ id, device, status: homeDevices.waitingStatus(device, verifiedKey) });
        return;
      }
      const device = frame.device;
      if (typeof device !== "string" || !/^[a-zA-Z0-9_-]{1,160}$/.test(device)) fail("not-paired", "Connect this phone first.");
      recipient = device;
      if (revoked.has(device) || (development && !homeDevices.has(device))) {
        const waiting = development && homeDevices.waiting().some((item) => item.id === device);
        const error = { kind: waiting ? "not-paired" : "removed", say: waiting ? "Wait for the owner to approve this phone." : "This phone was disconnected." };
        send(frame.req && typeof frame.req.id === "string"
          ? { device, res: { t: "res", id: frame.req.id.slice(0, 180), ok: false, error } }
          : { id, device, error: filing ? { ...error, permanent: false } : error });
        return;
      }
      const route = frame.route === "tailscale" || frame.route === "away" ? frame.route : "home";
      let scope = sessions.get(device);
      if (!scope) {
        if (frame.req?.m !== "boot") fail("not-paired", "Connect to your OS first.");
        const controller = new AbortController();
        scope = { controller, session: sessionFor(device, route, controller.signal) };
        sessions.set(device, scope);
      }
      const session = signal ? { ...scope.session, signal: AbortSignal.any([scope.session.signal, signal]) } : scope.session;
      signal = session.signal;
      if (frame.req) {
        const res = await handle(session, frame.req);
        if (session.booted && !session.signal.aborted) {
          scope.session.booted = true;
          if (frame.req.m === "boot" && res.ok) scope.session.platform = session.platform;
        }
        if (!session.signal.aborted) send({ device, res });
      } else if (!development && frame.fileUpload && typeof frame.fileUpload === "object" && !Array.isArray(frame.fileUpload)) {
        const result = await fileReceivedUpload(session, frame.fileUpload);
        if (!session.signal.aborted) send({ id, device, ...result });
      } else if (frame.chunk) {
        const { transfer, seq, data } = frame.chunk;
        if (typeof transfer !== "string" || typeof data !== "string" || data.length > Math.ceil(CHUNK / 3) * 4) fail("too-big", "This audio part is too large.");
        const bytes = Buffer.from(data, "base64");
        if (bytes.toString("base64") !== data) fail("failed", "Send this audio part again.");
        const next = await pushChunk(session, transfer, seq, bytes);
        if (!session.signal.aborted) send({ id, device, next, done: false });
      } else if (frame.offset || frame.finish) {
        const transfer = frame.offset ?? frame.finish;
        const status = await (frame.offset ? uploadOffset(session, transfer) : finishUpload(session, transfer));
        if (!session.signal.aborted) send({ id, device, ...status });
      } else if (frame.pull) {
        const { bytes, last, end } = await pullChunk(session, frame.pull.transfer, frame.pull.seq, development ? CHUNK : 64 * 1024);
        // (`end`: an app update's part past its end, in development too; any other empty part ends it on the line only)
        if (!session.signal.aborted) send(end || (bytes.length === 0 && !development) ? { id, device, end: true }
          : { id, device, data: bytes.toString("base64"), last });
      } else if (frame.range && typeof frame.range === "object" && !Array.isArray(frame.range)) {
        // A player's seek on the home's direct route: `length` bytes from `offset`, answered like a `pull` part
        // (`data` in base64) with the file's whole size, so the home can answer an HTTP Range request.
        const { transfer, offset, length } = frame.range;
        if (typeof transfer !== "string" || !Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length <= 0 || length > MAX_RANGE_CHUNK)
          fail("failed", "Ask for a smaller part of this file.");
        const { bytes, total, last } = await pullRange(session, transfer, offset, length);
        if (!session.signal.aborted) send({ id, device, data: bytes.toString("base64"), total, last });
      } else fail("failed", "Reconnect to your OS and try again.");
    } catch (error) {
      if (!signal?.aborted) send({ id, device: recipient, error: filing ? filingErrorOf(error) : errorOf(error) });
    }
    finally { if (job) requests.delete(id); pending--; }
  });
}
