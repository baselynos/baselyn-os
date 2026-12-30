#!/usr/bin/env node
// bwos — Bruce Works OS from a terminal, for agents (Claude, Codex, Mira and the squad). It asks the OS what this
// agent may do (GET /os/api/agent/actions) and turns `bwos <area> <verb> …` into that request. AGENTS.md §10.
import { agentName, baseUrl, catalog, coerce, errorText, request, run } from "./bwos-lib.mjs";

const USAGE = `bwos — Baselyn OS for agents

  bwos                               what you can do (asks the OS)
  bwos <area> <verb> [values…] [--param value …] [file]
  bwos <area> <verb> --help          that action's parameters
  bwos call <METHOD> <path> [--json '{…}']   any /os/api/agent/* route

  Values fill the action's :params in order (e.g. the post code), then the file for an upload.
  --x @file.txt reads the value from a file. Lists: JSON or a,b,c. Objects: JSON. --json '{…}' sets several.

  Examples
    bwos sites add --group home --name "Open Design" --desc "Design workspace" --url http://192.168.1.20:7457
    bwos ig create --title "Studio Intro" --format reel --caption @caption.txt
    bwos ig upload IG-01 ./reel.mp4
    bwos library upload --folder "Inbox/Claude" ./notes.pdf

  Who and where: BWOS_AGENT (${agentName()}), BWOS_URL (${baseUrl()}), key from the Keychain or OS env.`;

// params: the action's own, once it's known. Then a flag that takes a value (any type but boolean, and --json /
// --file) takes the next word as it is, whatever it looks like ("--done", "--help", "--for=kira" are words), and one
// with no word after it is an error, never "true". Before the action is known (to find it), and for a flag it doesn't
// have, the next word is the value unless it's shaped like a flag.
function parse(argv, params = null) {
  const pos = [], flags = {};
  const takes = (k) => k === "json" || k === "file" || (params && Object.hasOwn(params, k) && params[k].type !== "boolean");
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") flags.help = true;
    else if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const k = eq > 0 ? a.slice(2, eq) : a.slice(2);
      let v;
      if (eq > 0) v = a.slice(eq + 1);
      else if (params && takes(k)) {
        if (argv[i + 1] === undefined) fail(`--${k} needs a value`);
        v = argv[++i];
      } else if (params && Object.hasOwn(params, k)) v = argv[i + 1] === "true" || argv[i + 1] === "false" ? argv[++i] : "true"; // a boolean
      else v = argv[i + 1] !== undefined && !/^--[A-Za-z][\w-]*(=|$)/.test(argv[i + 1]) ? argv[++i] : "true";
      flags[k] = v;
    } else pos.push(a);
  }
  return { pos, flags };
}

const out = (data) => process.stdout.write((typeof data === "string" ? data : JSON.stringify(data, null, 2)) + "\n");
const fail = (msg) => { process.stderr.write(`bwos: ${msg}\n`); process.exit(1); };

function describe(a) {
  const lines = [`bwos ${a.name.replace(".", " ")} — ${a.summary}`, `  ${a.method} ${a.path}`];
  for (const [k, p] of Object.entries(a.params ?? {})) lines.push(`  --${k.padEnd(10)} ${p.type}${p.required ? ", required" : ""}${p.in === "path" ? " (or as a value)" : ""}: ${p.desc}`);
  if (a.upload) lines.push(`  [file]       ${a.upload} (local path)`);
  if (a.uploadOr) lines.push(`  [file]       ${a.uploadOr} (local path)`);
  return lines.join("\n");
}

async function main() {
  let { pos, flags } = parse(process.argv.slice(2));
  if (!pos.length && flags.help) return out(USAGE);
  if (pos[0] === "call") {
    const [, method, path] = pos;
    if (!method || !path?.startsWith("/os/api/agent/")) fail("call takes a METHOD and an /os/api/agent/… path");
    const r = await request(method.toUpperCase(), path, { body: flags.json ? JSON.parse(flags.json) : undefined });
    if (r.status >= 400) fail(errorText(r));
    return out(r.data);
  }
  const cat = await catalog();
  if (!pos.length) {
    const width = Math.max(...cat.actions.map((a) => a.name.length)) + 2;
    return out([`${cat.product || "Baselyn OS"} — you are ${cat.agent}`, "", ...cat.rules.map((r) => `  · ${r}`), "",
      ...cat.actions.map((a) => `  bwos ${a.name.replace(".", " ").padEnd(width)}${a.summary}`), "", "bwos <area> <verb> --help for parameters. bwos --help for the syntax."].join("\n"));
  }
  // "projects links.add" or "projects links add": the longest name the words make (three words at most)
  const words = [3, 2, 1].find((n) => pos.length >= n && cat.actions.some((a) => a.name === pos.slice(0, n).join("."))) ?? 1;
  const name = pos.slice(0, words).join(".");
  const action = cat.actions.find((a) => a.name === name);
  if (!action) fail(`no action "${pos.slice(0, 2).join(" ")}" for ${cat.agent}. Run bwos to see what you can do.`);
  ({ pos, flags } = parse(process.argv.slice(2), action.params ?? {})); // again, now with the action's own params
  if (flags.help) return out(describe(action));
  const values = pos.slice(words);
  const args = {};
  if (flags.json) Object.assign(args, JSON.parse(flags.json));
  for (const [k, p] of Object.entries(action.params ?? {})) if (p.in === "path" && values.length && args[k] === undefined) args[k] = values.shift();
  if ((action.upload || action.uploadOr) && values.length) args.file = values.shift();
  if (values.length) fail(`too many values: ${values.join(" ")}`);
  for (const [k, v] of Object.entries(flags)) {
    if (k === "json") continue;
    if (k === "file") { args.file = v; continue; }
    const p = action.params?.[k];
    if (!p) fail(`${action.name} doesn't take --${k}. bwos ${name.replace(".", " ")} --help`);
    args[k] = coerce(v, p.type, p.literal === true);
  }
  const r = await run(action, args);
  if (r.status >= 400) fail(errorText(r));
  out(r.data);
}

main().catch((e) => fail(e.message));
