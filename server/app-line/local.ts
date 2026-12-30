// Matches bw-app home/src/local.ts and the local socket contract in home/README.md.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readlinkSync, realpathSync, unlinkSync, type Stats } from "node:fs";
import type { Server } from "node:http";
import { createConnection } from "node:net";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { WebSocket, type RawData } from "ws";
import { at, check, HANDOFF, O_PATH, owned } from "./handoff.ts";
const HEX = /^[a-f0-9]{64}$/;
const object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export type LocalChannel = "admin" | "os";
const AUTH_MS = 5000;
const failure = () => new Error("Local authentication failed");
const nonce = () => randomBytes(32).toString("hex");
const isNonce = (value: unknown): value is string => typeof value === "string" && HEX.test(value);

export function privateSocketPath(path: string) {
  if (typeof path !== "string" || !isAbsolute(path) || resolve(path) !== path || Buffer.byteLength(path) > 100
      || path.startsWith("/proc/") || /[\p{C}]/u.test(path)) throw new Error("Invalid local socket path");
  const parent = dirname(path);
  let ancestor = parent;
  while (!lstatSync(ancestor, { throwIfNoEntry: false })) ancestor = dirname(ancestor);
  if (realpathSync(ancestor) !== ancestor) throw new Error("The local socket directory must be private");
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const info = lstatSync(parent);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o700 || realpathSync(parent) !== parent)
    throw new Error("The local socket directory must be private");
  return path;
}

const notFound = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
function privateSocket(info: Stats) {
  if (!info.isSocket() || info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o600)
    throw new Error("The local socket must be private");
  return info;
}
// The line can write this folder too (it listens beside the OS), so on Linux the socket is reached from the folder's own
// handle, never by its name again (handoff.ts). Off Linux there is no /proc/self/fd: development on a Mac keeps the
// earlier by-name code, marked below. That path is NOT hardened against a line that rewrites the folder; the phone line
// itself only runs on Linux.
function socketDir(path: string) {
  const parent = dirname(path), fd = openSync(parent, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { check(fd, (info) => info.isDirectory() && owned(info) && (info.mode & 0o777) === 0o700 && readlinkSync(at(fd)) === parent); }
  catch { throw new Error("The local socket directory must be private"); }
  return fd;
}
/** Is something listening on `target`? Resolves when nothing is (the socket is stale). */
function probe(target: string) {
  return new Promise<void>((resolve, reject) => {
    const socket = createConnection(target);
    socket.setTimeout(500, () => { socket.destroy(); reject(new Error("The local socket is in use")); });
    socket.once("connect", () => { socket.destroy(); reject(new Error("The local socket is in use")); });
    socket.once("error", error => (error as NodeJS.ErrnoException).code === "ECONNREFUSED" ? resolve() : reject(error));
  });
}
const listen = (server: Server, target: string) => new Promise<void>((resolve, reject) => {
  server.once("error", reject).listen(target, () => { server.off("error", reject); resolve(); });
});

export async function listenLocal(server: Server, configured: string) {
  const path = privateSocketPath(configured);
  if (!HANDOFF) { // Off Linux, development only: by name, as before this hardening.
    try {
      const old = privateSocket(lstatSync(path));
      await probe(path);
      const current = privateSocket(lstatSync(path));
      if (current.ino !== old.ino || current.dev !== old.dev) throw new Error("The local socket changed");
      unlinkSync(path);
    } catch (error) { if (!notFound(error)) throw error; }
    await listen(server, path);
    try { chmodSync(path, 0o600); } catch (error) { server.close(); throw error; }
    return;
  }
  const dir = socketDir(path), here = at(dir, basename(path));
  let listening = false;
  try {
    // A socket left by an earlier run is probed through a handle on it, and removed only while it is still that socket.
    try {
      const stale = openSync(here, O_PATH | constants.O_NOFOLLOW);
      try {
        const old = privateSocket(fstatSync(stale));
        await probe(at(stale));
        const current = lstatSync(here);
        if (current.ino !== old.ino || current.dev !== old.dev) throw new Error("The local socket changed");
        unlinkSync(here);
      } finally { closeSync(stale); }
    } catch (error) { if (!notFound(error)) throw error; }
    await listen(server, here);
    listening = true;
    // chmod through a handle on the socket just made: a link put in its place is refused, never followed.
    const made = openSync(here, O_PATH | constants.O_NOFOLLOW);
    check(made, (info) => info.isSocket() && info.uid === process.getuid?.());
    try { chmodSync(at(made), 0o600); } finally { closeSync(made); }
  } catch (error) {
    if (listening) server.close(); // never half-started; libuv unlinks the socket now, while the folder's handle names it
    closeSync(dir);
    throw error;
  }
  // libuv unlinks the socket by the name it was bound with when the server closes: keep the folder's handle until then.
  server.once("close", () => closeSync(dir));
}

export function localProof(key: string, channel: LocalChannel, role: "listener" | "connector", client: string, server: string) {
  return createHmac("sha256", Buffer.from(key, "hex"))
    .update(["bwapp-local-v1", channel, role, client, server].join("\n"), "ascii").digest("hex");
}
function correct(value: unknown, expected: string) {
  return isNonce(value) && timingSafeEqual(Buffer.from(value, "hex"), Buffer.from(expected, "hex"));
}

function next(ws: WebSocket) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const cleanup = () => { ws.off("message", message); ws.off("close", closed); ws.off("error", closed); };
    const closed = () => { cleanup(); reject(failure()); };
    const message = (raw: RawData, binary: boolean) => {
      cleanup();
      try {
        if (binary || !Buffer.isBuffer(raw) || raw.length > 512) throw failure();
        const value: unknown = JSON.parse(raw.toString());
        if (!object(value)) throw failure();
        resolve(value);
      } catch { reject(failure()); }
    };
    ws.once("message", message);
    ws.once("close", closed);
    ws.once("error", closed);
  });
}

export async function acceptLocal(ws: WebSocket, channel: LocalChannel, key: string) {
  const timer = setTimeout(() => ws.terminate(), AUTH_MS).unref();
  ws.on("error", () => ws.terminate());
  try {
    const hello = await next(ws);
    if (hello.t !== "hello" || hello.v !== 1 || !isNonce(hello.nonce)) throw failure();
    const client = hello.nonce, server = nonce();
    const auth = next(ws);
    ws.send(JSON.stringify({ t: "challenge", nonce: server, proof: localProof(key, channel, "listener", client, server) }));
    const answer = await auth;
    if (answer.t !== "authenticate" || !correct(answer.proof, localProof(key, channel, "connector", client, server))) throw failure();
    ws.send('{"t":"ready"}');
    return { pushAck: channel === "os" && answer.pushAck === true };
  } catch (error) {
    ws.terminate();
    throw error;
  } finally { clearTimeout(timer); }
}

export async function connectLocal(configured: string, resource: string, channel: LocalChannel, key: string, capabilities?: { pushAck?: true }) {
  const path = privateSocketPath(configured);
  let socket: number | undefined, ws: WebSocket;
  const release = () => { if (socket !== undefined) closeSync(socket); socket = undefined; };
  if (HANDOFF) {
    const dir = socketDir(path);
    try { socket = openSync(at(dir, basename(path)), O_PATH | constants.O_NOFOLLOW); } finally { closeSync(dir); }
  }
  try {
    // Off Linux, development only: checked and connected by name, as before this hardening.
    privateSocket(socket === undefined ? lstatSync(path) : fstatSync(socket));
    const target = socket === undefined ? path : at(socket);
    ws = new WebSocket("ws://localhost" + resource, {
      createConnection: () => createConnection(target), handshakeTimeout: AUTH_MS, followRedirects: false,
      maxPayload: 768 * 1024, perMessageDeflate: false,
    });
  } catch (error) { release(); throw error; }
  const timer = setTimeout(() => ws.terminate(), AUTH_MS).unref();
  ws.on("error", () => ws.terminate());
  try {
    await new Promise<void>((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("close", () => reject(failure()));
    }).finally(release);
    const client = nonce(), challenge = next(ws);
    ws.send(JSON.stringify({ t: "hello", v: 1, nonce: client }));
    const answer = await challenge;
    if (answer.t !== "challenge" || !isNonce(answer.nonce) ||
        !correct(answer.proof, localProof(key, channel, "listener", client, answer.nonce))) throw failure();
    const ready = next(ws);
    ws.send(JSON.stringify({ t: "authenticate", proof: localProof(key, channel, "connector", client, answer.nonce), ...capabilities }));
    if ((await ready).t !== "ready") throw failure();
    return ws;
  } catch (error) {
    ws.terminate();
    throw error;
  } finally { clearTimeout(timer); }
}
