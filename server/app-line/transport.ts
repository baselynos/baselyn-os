import { createServer } from "node:http";
import { join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { config, DATA } from "../config.ts";
import * as features from "../features.ts";
import { acceptLocal, connectLocal, listenLocal } from "./local.ts";
import { secret } from "../child-env.ts";

export const OS_RESOURCE = "/os/api/app-line/local";
export const ADMIN_RESOURCE = "/internal/os/v1";
const adminKey = secret("BWAPP_ADMIN_KEY") ?? "";
const localKey = secret("BWOS_APP_LINE_LOCAL_KEY") ?? "";
const usableKey = (value: string) => /^[a-f0-9]{64}$/.test(value) && value !== config.auth.token
  && !config.agentKeys.has(value) && !config.users.has(value);
export const localDevelopment = !config.appLine.configured && process.env.NODE_ENV === "test" && process.env.BWOS_APP_LINE_DEV === "1";

export async function connectAdmin() {
  const path = config.appLine.adminSocket;
  if (!path || !usableKey(adminKey) || adminKey === localKey) throw new Error("Phone line unavailable");
  return connectLocal(path, ADMIN_RESOURCE, "admin", adminKey);
}

export async function listenForLine(attach: (ws: WebSocket, development: boolean, pushAck: boolean) => void) {
  const development = localDevelopment;
  const path = development ? join(DATA, "app-line", "sockets", "os.sock") : config.appLine.osSocket;
  if (!path) return;
  if (!usableKey(localKey) || localKey === adminKey) {
    console.error("The phone socket could not start. Check that the OS phone line key is set, valid, and separate from the other keys.");
    return;
  }

  const server = createServer((_, res) => res.writeHead(404).end());
  const wss = new WebSocketServer({ noServer: true, maxPayload: 96 * 1024, perMessageDeflate: false });
  server.on("upgrade", (req, socket, head) => {
    if (req.url !== OS_RESOURCE || wss.clients.size || !features.on("appLine") || req.headers.origin || req.headers.authorization
        || Object.keys(req.headers).some((name) => name === "forwarded" || name === "x-real-ip" || name.startsWith("x-forwarded-"))) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      void acceptLocal(ws, "os", localKey).then(({ pushAck }) => {
        if (features.on("appLine") && server.listening) attach(ws, development, pushAck);
        else ws.terminate();
      }, () => {});
    });
  });
  try { await listenLocal(server, path); }
  catch {
    server.close();
    wss.close();
    console.error("[app-line] Could not start the private phone socket.");
    return;
  }
  return async () => {
    const closed = new Promise<void>((done) => server.close(() => done()));
    server.closeAllConnections();
    for (const ws of wss.clients) ws.terminate();
    await Promise.all([closed, new Promise<void>((done) => wss.close(() => done()))]);
  };
}
