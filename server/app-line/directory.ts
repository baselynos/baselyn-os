import { randomUUID } from "node:crypto";
import { WebSocket, type RawData } from "ws";
import * as features from "../features.ts";
import type { PairOffer, WaitingPhone } from "./devices.ts";
import type { Methods } from "./protocol/messages.ts";
import { fail, LineFailure } from "./shared.ts";
import { connectAdmin } from "./transport.ts";

type Devices = Methods["devices.list"]["r"]["devices"];
type Listing = { devices: Devices; waiting: WaitingPhone[] };
type Snapshot = Listing & { mode: "line" | "local" | "unconfigured"; connected: boolean };
export type PhoneDirectory = {
  snapshot: () => Snapshot | Promise<Snapshot>;
  list: (here?: string) => Devices | Promise<Devices>;
  issue: () => PairOffer | Promise<PairOffer>;
  approve: (id: string, check: unknown) => void | Promise<void>;
  refuse: (id: string) => void | Promise<void>;
  close: (panel: string) => void | Promise<void>;
  remove: (id: string) => void | Promise<void>;
  disconnect?: () => void;
};

export const lineDown = "The phone line isn't running. Phones can't connect right now.";
export const lineMissing = "The phone line isn't set up on this OS.";

type Commands = {
  "phones.list": Listing;
  "phones.issue": PairOffer;
  "phones.approve": { approved: boolean };
  "phones.refuse": { refused: boolean };
  "phones.cancel": {};
  "phones.remove": {};
};

export function lineDirectory(): PhoneDirectory {
  let panel: { ws: WebSocket; id: string; timer: NodeJS.Timeout } | undefined;
  let issuing = false;
  let generation = 0;
  const sockets = new Set<WebSocket>();

  async function connect(): Promise<WebSocket> {
    const began = generation;
    try {
      const ws = await connectAdmin();
      if (began !== generation || !features.on("appLine")) { ws.terminate(); throw new Error(); }
      sockets.add(ws);
      ws.once("close", () => sockets.delete(ws));
      return ws;
    }
    catch { fail("busy", lineDown); }
  }

  function call<M extends keyof Commands>(ws: WebSocket, m: M, p: object = {}): Promise<Commands[M]> {
    if (ws.readyState !== ws.OPEN) fail("busy", lineDown);
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { ws.terminate(); closed(); }, 2500).unref();
      const clean = () => { clearTimeout(timer); ws.off("close", closed); ws.off("message", receive); };
      const closed = () => { clean(); reject(new LineFailure("busy", lineDown)); };
      const receive = (raw: RawData, binary: boolean) => {
        try {
          if (binary) throw new Error();
          const frame = JSON.parse(raw.toString());
          if (frame.id !== id) return;
          if (frame.ok !== true || !frame.r || typeof frame.r !== "object") throw new Error();
          clean();
          resolve(frame.r);
        } catch { ws.terminate(); closed(); }
      };
      ws.on("message", receive);
      ws.on("close", closed);
      ws.send(JSON.stringify({ id, m, p }), (error) => { if (error) { ws.terminate(); closed(); } });
    });
  }

  async function request<M extends keyof Commands>(m: M, p?: object) {
    const held = panel?.ws;
    const ws = held?.readyState === WebSocket.OPEN ? held : await connect();
    try { return await call(ws, m, p); }
    finally { if (ws !== held) ws.close(); }
  }

  function endPanel(ws: WebSocket) {
    if (panel?.ws === ws) { clearTimeout(panel.timer); panel = undefined; }
    ws.close();
  }

  return {
    disconnect() {
      generation++;
      if (panel) { clearTimeout(panel.timer); panel = undefined; }
      for (const ws of sockets) ws.terminate();
      sockets.clear();
    },
    async snapshot() {
      try { return { ...await request("phones.list"), mode: "line", connected: true }; }
      catch { return { devices: [], waiting: [], mode: "line", connected: false }; }
    },
    async list(here) { return (await request("phones.list")).devices.map((device) => ({ ...device, here: here === device.id })); },
    async issue() {
      if (issuing) fail("busy", "Wait a moment before making another code.");
      issuing = true;
      try {
        if (panel) endPanel(panel.ws);
        const ws = await connect();
        try {
          const offer = await call(ws, "phones.issue");
          const timer = setTimeout(() => endPanel(ws), Math.max(0, Date.parse(offer.expires) - Date.now())).unref();
          panel = { ws, id: offer.panel, timer };
          ws.once("close", () => endPanel(ws));
          return offer;
        } catch (error) { ws.close(); throw error; }
      } finally { issuing = false; }
    },
    async approve(id, check) {
      if (typeof check !== "string" || !/^\d{6}$/.test(check)) fail("failed", "Compare the number on the phone and try again.");
      const held = panel?.ws;
      if (!(await request("phones.approve", { id, check })).approved) fail("failed", "Compare the number on the phone and try again.");
      if (held) endPanel(held);
    },
    async refuse(id) {
      const held = panel?.ws;
      if (!(await request("phones.refuse", { id })).refused) fail("not-found", "That phone is no longer waiting.");
      if (held) endPanel(held);
    },
    async close(id) {
      const held = panel;
      if (held?.id !== id) return;
      try { await call(held.ws, "phones.cancel", { panel: id }); }
      finally { endPanel(held.ws); }
    },
    async remove(id) { await request("phones.remove", { id }); },
  };
}
