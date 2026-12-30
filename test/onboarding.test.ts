// First-run tactile onboarding walkthrough (server/onboarding.ts):
//   - Owner-only route protection
//   - Auto-launch safety (only fresh non-stock installs with onboarding.auto: true)
//   - Student tracks (CS vs Everyday Basics), starter blocks, idempotent Notion-style Pages starter hub seeding
//   - Owner profile visibility in /os/api/agent/capabilities, preview safety (applyFeatures: false), and skip
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { AGENT_KEY, TOKEN, sandbox, start, stop, type Box } from "./helpers.ts";

function patchConfig(box: Box, patch: Record<string, unknown>) {
  const file = join(box.dir, "config.json");
  const cur = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...cur, ...patch }));
}

const servers: ReturnType<typeof start> extends Promise<infer S> ? S[] : never[] = [];
after(async () => {
  for (const s of servers) await stop(s);
});

const ownerHeaders = { cookie: `bwos=${TOKEN}`, "content-type": "application/json" };
const agentHeaders = { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" };

test("stock/default install stays non-pending and rejects agent keys", async () => {
  const box: Box = await sandbox();
  const srv = await start(box);
  servers.push(srv);

  // Agent key cannot access owner-only onboarding routes
  const agentGet = await fetch(`${box.base}/os/api/onboarding`, { headers: agentHeaders });
  assert.equal(agentGet.status, 403);
  const agentComplete = await fetch(`${box.base}/os/api/onboarding/complete`, {
    method: "POST",
    headers: agentHeaders,
    body: JSON.stringify({ role: "student", focus: "cs" }),
  });
  assert.equal(agentComplete.status, 403);

  // Stock install defaults to pending: false so existing OSes are never interrupted
  const res = await fetch(`${box.base}/os/api/onboarding`, { headers: ownerHeaders });
  assert.equal(res.status, 200);
  const st: any = await res.json();
  assert.equal(st.pending, false);
  assert.equal(st.alreadySetUp, true);

  // Preview completion with applyFeatures: false must not flip live features
  const beforeFeat: any = await (await fetch(`${box.base}/os/api/features`, { headers: ownerHeaders })).json();
  const preview = await fetch(`${box.base}/os/api/onboarding/complete`, {
    method: "POST",
    headers: ownerHeaders,
    body: JSON.stringify({ role: "student", focus: "basics", blocks: ["school"], experience: "simple", applyFeatures: false }),
  });
  assert.equal(preview.status, 200);
  const afterFeat: any = await (await fetch(`${box.base}/os/api/features`, { headers: ownerHeaders })).json();
  assert.deepEqual(afterFeat.features, beforeFeat.features);
});

test("fresh student CS onboarding activates starter blocks, seeds editable Pages hub once, and updates capabilities", async () => {
  const box: Box = await sandbox();
  patchConfig(box, {
    instance: { product: "Study OS", owner: "Alex", pronoun: "they" },
    onboarding: { auto: true },
  });
  const srv = await start(box);
  servers.push(srv);

  // 1. Fresh non-stock install with onboarding.auto: true starts pending
  const initRes = await fetch(`${box.base}/os/api/onboarding`, { headers: ownerHeaders });
  assert.equal(initRes.status, 200);
  const init: any = await initRes.json();
  assert.equal(init.pending, true);
  assert.equal(init.alreadySetUp, false);
  assert.equal(init.product, "Study OS");

  // 2. Complete as CS student who wants Notion-style Pages, Video Library, Canvas Classes, and Dev Tools
  const completeRes = await fetch(`${box.base}/os/api/onboarding/complete`, {
    method: "POST",
    headers: ownerHeaders,
    body: JSON.stringify({
      role: "student",
      focus: "cs",
      blocks: ["school", "pages", "youtube", "devtools"],
      experience: "builder",
      applyFeatures: true,
      skippedAgent: true,
    }),
  });
  assert.equal(completeRes.status, 200);
  const done: any = await completeRes.json();
  assert.equal(done.ok, true);
  assert.equal(done.status.pending, false);
  assert.equal(done.status.saved.role, "student");
  assert.equal(done.status.saved.focus, "cs");
  assert.equal(done.features.features.school, true);
  assert.equal(done.features.features.pages, true);
  assert.equal(done.features.features.youtube, true);
  assert.equal(done.features.features.terminal, true);
  assert.equal(done.features.features.files, true);
  assert.equal(done.features.features.projects, true);
  assert.equal(done.features.features.finance, false);
  assert.equal(done.seededPages.length, 2, "should seed CS Semester Hub page + Assignments & Labs database");

  // 3. Starter Pages exist in Pages tree
  const treeRes = await fetch(`${box.base}/os/api/pages`, { headers: ownerHeaders });
  assert.equal(treeRes.status, 200);
  const tree: any = await treeRes.json();
  assert.ok(tree.pages.some((p: any) => p.title === "CS Semester Hub" && p.kind === "page"));
  assert.ok(tree.pages.some((p: any) => p.title === "Assignments & Labs" && p.kind === "db"));

  // 4. Re-running onboarding with applyFeatures: true does NOT duplicate starter pages, and switching to Everyday Basics hides Terminal & Files
  const basicsRes = await fetch(`${box.base}/os/api/onboarding/complete`, {
    method: "POST",
    headers: ownerHeaders,
    body: JSON.stringify({
      role: "student",
      focus: "basics",
      blocks: ["school", "pages", "office"],
      experience: "simple",
      applyFeatures: true,
    }),
  });
  assert.equal(basicsRes.status, 200);
  const basics: any = await basicsRes.json();
  assert.equal(basics.seededPages.length, 0, "starter hub seeding must be idempotent");
  assert.equal(basics.features.features.school, true);
  assert.equal(basics.features.features.office, true);
  assert.equal(basics.features.features.terminal, false);
  assert.equal(basics.features.features.files, false);

  // 5. Connected AI agents see the saved ownerProfile in /os/api/agent/capabilities
  const capRes = await fetch(`${box.base}/os/api/agent/capabilities`, { headers: agentHeaders });
  assert.equal(capRes.status, 200);
  const cap: any = await capRes.json();
  assert.equal(cap.ownerProfile?.role, "student");
  assert.equal(cap.ownerProfile?.focus, "basics");
  assert.equal(cap.ownerProfile?.experience, "simple");
  assert.ok(cap.ownerProfile?.hint.includes("Simple mode"));
});

test("skipping onboarding clears pending without changing feature switches", async () => {
  const box: Box = await sandbox();
  patchConfig(box, {
    instance: { product: "Quick OS", owner: "Sam", pronoun: "they" },
    onboarding: { auto: true },
  });
  const srv = await start(box);
  servers.push(srv);

  const beforeFeat: any = await (await fetch(`${box.base}/os/api/features`, { headers: ownerHeaders })).json();
  const skipRes = await fetch(`${box.base}/os/api/onboarding/skip`, { method: "POST", headers: ownerHeaders, body: "{}" });
  assert.equal(skipRes.status, 200);
  const skipped: any = await skipRes.json();
  assert.equal(skipped.pending, false);
  assert.equal(skipped.saved.completed, true);

  const afterFeat: any = await (await fetch(`${box.base}/os/api/features`, { headers: ownerHeaders })).json();
  assert.deepEqual(afterFeat.features, beforeFeat.features);
});
