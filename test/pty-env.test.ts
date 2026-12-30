import assert from "node:assert/strict";
import { on, once } from "node:events";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { WebSocket } from "ws";
import { TOKEN, client, configure, sandbox, start, stop } from "./helpers.ts";

test("a spawned browser terminal has no OS auth or relay credentials in its environment", async (t) => {
  const box = await sandbox();
  const home = join(box.dir, "home");
  mkdirSync(home);
  configure(box, (c) => { c.terminals = true; c.workspaces = [{ name: "Home", path: home }]; });
  const keys = ["BWOS_DESKTOP_AGENT_KEYS", "BWOS_DESKTOP_AGENT_KEY", "BWOS_TEST_DESKTOP_AGENT_KEYS", "BWOS_TOKEN",
    "BWOS_USERS", "BWOS_AGENT_KEYS", "BWOS_APP_LINE_LOCAL_KEY", "BWOS_NOTES_RELAY_KEY", "BWAPP_ADMIN_KEY", "HERMES_KEY_DEFAULT"];
  const env = Object.fromEntries(keys.map((key) => [key, "disposable-value"]));
  // EDITOR is a terminal convenience (server/child-env.ts TERMINAL_EXTRAS): the one name here a terminal keeps
  const child = await start(box, { ...env, BWOS_TOKEN: TOKEN, HOME: home, SHELL: "/bin/sh", EDITOR: "present" });
  let socket: WebSocket | undefined;
  let terminalId: string | undefined;
  t.after(async () => {
    socket?.terminate();
    if (terminalId) await client(box).raw("DELETE", `/os/api/pty/${terminalId}`).catch(() => {});
    await stop(child);
  });
  const api = client(box);
  const created = await api.post("/os/api/pty", { agent: "shell" });
  assert.equal(created.status, 200);
  terminalId = created.data.id;
  const path = `/os/pty/${terminalId}`;
  const ws = new WebSocket(box.base.replace(/^http/, "ws") + path, { headers: { Cookie: `bwos=${TOKEN}` } });
  socket = ws;
  const deadline = AbortSignal.timeout(5_000);
  await once(ws, "open", { signal: deadline });
  const check = `console.log("PTY_"+"CHECK="+JSON.stringify(${JSON.stringify([...keys, "EDITOR"])}.filter(k=>k in process.env)))`;
  const outputEvents = on(ws, "message", { signal: deadline });
  ws.send(`"${process.execPath}" -e '${check}'\r`);
  let output = "";
  for await (const [data] of outputEvents) {
    output += String(data);
    if (/PTY_CHECK=.*\r?\n/.test(output)) break;
  }
  assert.match(output, /PTY_CHECK=\["EDITOR"\]/);
});
