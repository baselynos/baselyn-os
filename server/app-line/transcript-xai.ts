import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { childEnv } from "../child-env.ts";
import { ROOT } from "../config.ts";
import { redact } from "../redact.ts";
import { observe } from "../signin-watch.ts";
import { xai } from "../video.ts";
import type { Speaker, Segment } from "./protocol/messages.ts";
import type { PartInput, Transcript } from "./transcript.ts";

type XaiLine = { t0: number; t1: number; speaker: number; text: string };
type Reply = { ok?: boolean; signedIn?: boolean; lines?: XaiLine[] };
const exec = promisify(execFile);

async function hear(signIn: NonNullable<ReturnType<typeof xai>>, part: PartInput & { format: string }, signal: AbortSignal) {
  signal.throwIfAborted();
  const helper = (process.env.NODE_ENV === "test" && process.env.BWOS_XAI_HEAR_HELPER) || join(ROOT, "server", "xai-hear.py");
  const running = exec(signIn.python, ["-I", "-B", helper, signIn.hermes], {
    env: childEnv({ bare: true, extra: { HOME: homedir() } }), signal, killSignal: "SIGKILL", maxBuffer: 32 * 1024 * 1024,
  });
  running.child.stdin?.on("error", () => {}); // The helper may exit before stdin closes.
  running.child.stdin?.end(JSON.stringify({ file: part.abs, format: part.format }));
  const { stdout, ok } = await running.then(({ stdout }) => ({ stdout, ok: true }),
    (error: { stdout?: string }) => ({ stdout: error.stdout ?? "", ok: false }));
  const reply = JSON.parse(stdout) as Reply;
  if (reply.signedIn === false) observe("xai-oauth", false, "Sign in again to xAI on Hermes.");
  if (!ok || reply.ok !== true || !Array.isArray(reply.lines)) throw new Error("xAI didn't return a timed transcript.");
  observe("xai-oauth", true);
  return reply.lines;
}

export async function transcriptByXai(parts: (PartInput & { format: string })[], signIn: NonNullable<ReturnType<typeof xai>>): Promise<Transcript> {
  // A shared deadline covers all parts, including a new sign-in or a retry, before falling back to home.
  const signal = AbortSignal.timeout(10 * 60_000);
  const speakers = new Map<string, Speaker>();
  const segments: Segment[] = [];
  let person = parts.some(({ side }) => side === "you") ? 2 : 1, caller = 1;
  for (const [index, part] of parts.entries()) {
    const lines = await hear(signIn, part, signal);
    for (const { t0, t1, speaker, text } of lines) {
      const id = part.side === "you" ? "you" : `speaker-${index + 1}-${speaker}`;
      if (!speakers.has(id)) {
        // Only the explicitly labelled mic track can identify the owner. xAI's speaker numbers are local to one file.
        const kind = part.side === "you" ? "you" : part.side === "them" || part.kind === "phone-call" ? "phone" : "room";
        let label = "You";
        if (kind === "room") label = `Person ${person++}`;
        if (kind === "phone") {
          label = caller === 1 ? "On the phone" : `On the phone ${caller}`;
          caller++;
        }
        speakers.set(id, { id, label, kind, guess: null, sure: part.side === "them" });
      }
      segments.push({ t0: part.offset + t0, t1: part.offset + t1, speaker: id, text: redact(text), marked: false });
    }
  }
  segments.sort((a, b) => a.t0 - b.t0 || a.t1 - b.t1);
  return { speakers: [...speakers.values()], segments };
}
