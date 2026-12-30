// Demo mode on someone else's OS (Kira's, Robin's): the sample asks come from that OS's own agent, never the owner's crew.
// The page's instance is set before demo.ts loads, the way the server writes it (window.__BWOS_INSTANCE__).
import { test } from "node:test";
import assert from "node:assert/strict";

test("demo asks on another person's OS come from its own agent", async () => {
  (globalThis as any).window = { __BWOS_INSTANCE__: { instance: {
    product: "Kira OS", owner: "Kira", agent: "Alix", agentProfile: "default", agentId: "alix", profiles: [{ id: "default", name: "Alix" }],
  } } };
  try {
    const { demoAsks } = await import("../src/lib/demo.ts");
    const all = [...demoAsks().waiting, ...demoAsks().recent];
    assert.ok(all.length >= 2);
    assert.deepEqual([...new Set(all.map((a) => a.agent))], ["Alix"]);
    assert.deepEqual([...new Set(all.map((a) => a.agentId))], ["alix"]);
    for (const name of ["Mira", "Otto", "Jade", "Apollo", "Vulcan"]) assert.ok(!JSON.stringify(all).includes(`"${name}"`), `no ${name}`);
  } finally { delete (globalThis as any).window; }
});

test("the demo Library on another person's OS has its own agent's and owner's folders", async () => {
  (globalThis as any).window = { __BWOS_INSTANCE__: { instance: {
    product: "Kira OS", owner: "Kira", agent: "Alix", agentProfile: "default", agentId: "alix", profiles: [{ id: "default", name: "Alix" }],
  } } };
  try {
    const { demoAssets, demoLibraryTree } = await import("../src/lib/demo-library.ts?another");
    const text = JSON.stringify([demoAssets(), demoLibraryTree()]);
    const paths = demoAssets().map((a) => a.path.toLowerCase()).join("\n");
    for (const name of ["Mira", "Otto", "Jade", "Apollo", "Vulcan", "Bruce"]) {
      assert.ok(!text.includes(name), `no ${name}`);
      assert.ok(!paths.includes(name.toLowerCase()), `no ${name.toLowerCase()} in a file or folder name`);
    }
    assert.ok(demoAssets().some((a) => a.path.startsWith("Inbox/Alix/")));
    assert.ok(demoAssets().some((a) => a.path.startsWith("Inbox/Kira/From Kira/")));
  } finally { delete (globalThis as any).window; }
});
