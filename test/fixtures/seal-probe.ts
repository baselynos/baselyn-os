// Run by test/child-env.test.ts as its own process, with fake secrets in its environment: seals first, exactly as
// server/index.ts does, then loads the modules that read a secret while they load (config.ts, the app-line transport)
// and reports, as one JSON line, whether each still got its value and whether anything could still see one in process.env.
import "../../server/seal.ts";
import { spawnSync } from "node:child_process";

const expect = JSON.parse(process.argv[2]) as Record<string, string>;
const names = Object.keys(expect);
const inEnv = () => names.filter((k) => k in process.env);
const afterSeal = inEnv();
// what a package that starts a process while it loads (sharp's detect-libc, a WASI fallback) would hand its child: all of process.env
const child = spawnSync(process.execPath, ["-e", `process.stdout.write(JSON.stringify(${JSON.stringify(names)}.filter((k) => k in process.env)))`], { env: process.env, encoding: "utf8" });
const { config, hermesKey } = await import("../../server/config.ts");
const transport = await import("../../server/app-line/transport.ts");
const { secret } = await import("../../server/child-env.ts");
let admin = "";
try { await transport.connectAdmin(); admin = "connected"; } catch (e: any) { admin = String(e?.message ?? e); }
process.stdout.write(JSON.stringify({
  afterSeal, childSaw: JSON.parse(child.stdout || "null"), afterLoad: inEnv(),
  token: config.auth.token === expect.BWOS_TOKEN,
  users: config.users.size,
  agentKey: config.agentKeys.get(expect.BWOS_AGENT_KEYS.split(":")[1]) ?? null,
  hermes: hermesKey("default") === expect.HERMES_KEY_DEFAULT,
  // the admin key is read at import time: with it, connectAdmin gets past "Phone line unavailable" to the missing socket
  admin,
  secrets: Object.fromEntries(names.map((k) => [k, secret(k) === expect[k]])),
}) + "\n");
process.exit(0);
