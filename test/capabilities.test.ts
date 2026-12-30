// Live OS capabilities map (server/capabilities.ts, GET /os/api/agent/capabilities, and bwos-mcp initialize brief).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { AGENT_KEY, TOKEN, sandbox, start, stop, type Box } from "./helpers.ts";

const REPO = resolve(import.meta.dirname, "..");
const servers: ReturnType<typeof start> extends Promise<infer S> ? S[] : never[] = [];
after(async () => {
  for (const s of servers) await stop(s);
});

function mcpInitialize(url: string, key: string): Promise<any> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [join(REPO, "scripts", "bwos-mcp.mjs")], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, BWOS_URL: url, BWOS_AGENT_KEY: key },
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`bwos-mcp timed out: ${err}`));
    }, 10_000);
    child.stdout.on("data", (chunk) => {
      out += chunk.toString("utf8");
      const nl = out.indexOf("\n");
      if (nl >= 0) {
        clearTimeout(timer);
        const line = out.slice(0, nl);
        child.kill();
        try {
          resolvePromise(JSON.parse(line));
        } catch (e) {
          reject(e);
        }
      }
    });
    child.stderr.on("data", (chunk) => { err += chunk.toString("utf8"); });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1.0" } } }) + "\n");
  });
}

test("capabilities endpoint and MCP initialize brief reflect live OS areas", async () => {
  const box: Box = await sandbox();
  const srv = await start(box);
  servers.push(srv);

  const agentHeaders = { authorization: `Bearer ${AGENT_KEY}` };
  const ownerHeaders = { cookie: `bwos=${TOKEN}`, "content-type": "application/json" };

  // 1. /os/api/agent/actions includes capabilities action + prompt brief
  const actionsRes = await fetch(`${box.base}/os/api/agent/actions`, { headers: agentHeaders });
  assert.equal(actionsRes.status, 200);
  const actionsJson: any = await actionsRes.json();
  assert.ok(actionsJson.actions.some((a: any) => a.name === "capabilities"), "capabilities action must be listed");
  assert.equal(typeof actionsJson.brief, "string");
  assert.ok(actionsJson.brief.includes("bwos_capabilities"), "brief should direct agents to bwos_capabilities");
  assert.ok(actionsJson.brief.includes("Projects"), "brief should list active built-in areas");

  // 2. /os/api/agent/capabilities returns live areas, actions grouped by area, and extend guidance
  const capRes = await fetch(`${box.base}/os/api/agent/capabilities`, { headers: agentHeaders });
  assert.equal(capRes.status, 200);
  const cap: any = await capRes.json();
  assert.ok(cap.counts.on > 5);
  assert.equal(typeof cap.extend.checkFirst, "string");
  assert.equal(typeof cap.extend.buildAddon, "string");
  assert.equal(typeof cap.extend.customizeLook, "string");

  const projects = cap.areas.find((a: any) => a.id === "projects");
  assert.equal(projects?.status, "on");
  assert.ok(projects.actions.includes("projects.handoff"), "projects.handoff should map to projects area");

  const pagesBefore = cap.areas.find((a: any) => a.id === "pages");
  assert.equal(pagesBefore?.status, "off", "pages starts off by default");

  // 3. Flipping feature switches updates capabilities immediately
  const flipRes = await fetch(`${box.base}/os/api/features`, {
    method: "PUT",
    headers: ownerHeaders,
    body: JSON.stringify({ pages: true, jot: false }),
  });
  assert.equal(flipRes.status, 200);

  const capAfter: any = await (await fetch(`${box.base}/os/api/agent/capabilities`, { headers: agentHeaders })).json();
  assert.equal(capAfter.areas.find((a: any) => a.id === "pages")?.status, "on");
  assert.equal(capAfter.areas.find((a: any) => a.id === "jot")?.status, "off");

  // 4. bwos-mcp initialize includes the live capability brief in instructions
  const init = await mcpInitialize(box.base, AGENT_KEY);
  assert.equal(init.id, 1);
  assert.equal(typeof init.result?.instructions, "string");
  assert.ok(init.result.instructions.includes("bwos_capabilities"), "MCP initialize instructions should guide agents to bwos_capabilities");
  assert.ok(init.result.instructions.includes("Pages"), "MCP initialize instructions should reflect newly enabled Pages");
});
