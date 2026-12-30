#!/usr/bin/env node
// bwos-mcp — Bruce Works OS as an MCP server (stdio), for Claude Code, Codex, Hermes or any MCP client. Its tools are
// the OS's own catalog for this agent (GET /os/api/agent/actions): `ig.upload` becomes `bwos_ig_upload`, and so on.
// Same key and rules as the `bwos` CLI (AGENTS.md §10). No dependencies; JSON-RPC 2.0, one message per line.
import { createInterface } from "node:readline";
import { agentName, baseUrl, catalog, desktopAgentKey, errorText, isDesktopBrowserPath, run } from "./bwos-lib.mjs";

const VERSION = "1.0.0";
const tool = (a) => `bwos_${a.name.replace(/\./g, "_")}`;
const SCHEMA = { string: { type: "string" }, number: { type: "number" }, boolean: { type: "boolean" }, array: { type: "array", items: {} }, object: { type: "object" } };

let cached = null, told = null; // `told`: the tools the client was last given
const names = (cat) => cat.actions.map(tool).join(" ");
async function actions() {
  if (cached && Date.now() - cached.at < 60_000) return cached.cat;
  const cat = await catalog();
  if (!desktopAgentKey()) cat.actions = cat.actions.filter((a) => !isDesktopBrowserPath(a.path));
  cached = { at: Date.now(), cat };
  // An area was switched on or off, or the OS has only just started: the client asks for the tools again.
  if (told !== null && told !== names(cat)) { told = null; send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }); }
  return cat;
}
// A client can start before the OS does (both start with the computer). It gets its tools as soon as the OS answers.
let waiting = null;
function untilReady() {
  waiting ??= setInterval(() => actions().then(() => { clearInterval(waiting); waiting = null; }, () => {}), 2_000).unref();
}

function toolOf(a) {
  const properties = {}, required = [];
  for (const [k, p] of Object.entries(a.params ?? {})) {
    properties[k] = { ...SCHEMA[p.type], description: p.desc };
    if (p.required) required.push(k);
  }
  if (a.upload) { properties.file = { type: "string", description: `${a.upload}: absolute path on this machine` }; required.push("file"); }
  if (a.uploadOr) properties.file = { type: "string", description: `${a.uploadOr}: absolute path on this machine` };
  return {
    name: tool(a),
    description: `${a.summary}${a.upload ? " Uploads a local file." : ""} (${a.method} ${a.path})`,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
    annotations: { readOnlyHint: a.method === "GET", destructiveHint: false, idempotentHint: a.method === "GET", openWorldHint: false },
  };
}

const STATUS_TOOL = { name: "bwos_status", description: "Why the Baselyn OS tools aren't available (connection or key).", inputSchema: { type: "object", properties: {} } };

async function handle(msg) {
  const { id, method, params } = msg;
  switch (method) {
    case "initialize": {
      // the OS's own name once it answers (another person's OS isn't "Baselyn OS" if they renamed it)
      let os = "Baselyn OS", rules = "", brief = "";
      try {
        const c = await actions();
        os = c.product || os;
        if (typeof c.brief === "string" && c.brief.trim()) brief = ` ${c.brief.trim()}`;
        rules = ` Rules: ${c.rules.join(" ")}`;
      } catch (e) { rules = ` Not reachable yet: ${e.message}`; }
      const instructions = `${os} (${baseUrl()}) as agent "${agentName()}".${brief}${rules}`;
      return { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "bruce-works-os", version: VERSION }, instructions };
    }
    case "ping":
      return {};
    case "tools/list": {
      told = null;
      try { const cat = await actions(); told = names(cat); return { tools: cat.actions.map(toolOf) }; }
      catch { told = ""; untilReady(); return { tools: [STATUS_TOOL] }; }
    }
    case "tools/call": {
      const name = params?.name, args = params?.arguments ?? {};
      const text = (t, isError = false) => ({ content: [{ type: "text", text: typeof t === "string" ? t : JSON.stringify(t, null, 2) }], isError });
      if (name === STATUS_TOOL.name) {
        try { const c = await actions(); return text(`Connected to ${baseUrl()} as ${c.agent}. ${c.actions.length} tools.`); } catch (e) { return text(e.message, true); }
      }
      try {
        const a = (await actions()).actions.find((x) => tool(x) === name);
        if (!a) return text(`no tool ${name}`, true);
        const r = await run(a, args);
        return r.status >= 400 ? text(errorText(r), true) : text(r.data);
      } catch (e) { return text(e.message, true); }
    }
    default:
      if (id === undefined) return undefined; // a notification (initialized, cancelled…): nothing to answer
      throw Object.assign(new Error(`method not found: ${method}`), { rpc: -32601 });
  }
}

const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
createInterface({ input: process.stdin }).on("line", async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }); }
  try {
    const result = await handle(msg);
    if (msg.id !== undefined && result !== undefined) send({ jsonrpc: "2.0", id: msg.id, result });
  } catch (e) {
    if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, error: { code: e.rpc ?? -32603, message: e.message } });
  }
});
