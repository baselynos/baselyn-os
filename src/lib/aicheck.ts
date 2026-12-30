// AI check (Winston AI, server/office-aicheck.ts), the parts School and the document editor share without either
// loading the other: whether this OS has a Winston key, what a score means, and handing a School check to the editor
// so "Show the lines" opens the document with its sentences already marked, without paying for a second check.
import { useEffect, useState } from "react";
import { api } from "./api";
import { isDemo, onDemoChange } from "./demo-mode";

// schoolWs: the School folder's Files workspace, so the editor knows a document there is schoolwork
export type AiStatus = { on: boolean; credits: number | null; at: string | null; schoolWs: number | null };
export * from "./aicheck-score";
import type { AiCheck } from "./aicheck-score";

// does this OS have a Winston key? (asked once; no answer = off)
let asked: Promise<AiStatus> | null = null;
onDemoChange(() => { asked = null; });
const OFF: AiStatus = { on: false, credits: null, at: null, schoolWs: null };
export function useAiCheck(): AiStatus {
  const [st, setSt] = useState<AiStatus>(OFF);
  useEffect(() => {
    if (isDemo()) { setSt({ ...OFF, on: true, credits: 2000 }); return; } // shown; a check in the editor makes a sample
    asked ??= api<AiStatus>("/os/api/office/aicheck").then((r) => ({ ...OFF, ...r, on: !!r.on }), () => { asked = null; return OFF; });
    let live = true;
    asked.then((v) => { if (live) setSt(v); });
    return () => { live = false; };
  }, []);
  return st;
}
/** A check that changed the credits left: the next panel to ask is told the new count. */
export const creditsNow = (left: number | null) => { if (left !== null && asked) asked = asked.then((s) => ({ ...s, credits: left, at: new Date().toISOString() })); };

// School → editor: a check made on School's page, for the document when it opens (or now, if it's open)
const waiting = new Map<string, AiCheck>();
const open = new Map<string, (c: AiCheck) => void>();
export function handOff(loc: string, check: AiCheck) {
  const take = open.get(loc);
  if (take) take(check); else waiting.set(loc, check);
}
/** The editor's side: take a check waiting for this document, and any that comes while it's open. */
export function takeHandOffs(loc: string, take: (c: AiCheck) => void): () => void {
  const now = waiting.get(loc);
  if (now) { waiting.delete(loc); take(now); }
  open.set(loc, take);
  return () => { if (open.get(loc) === take) open.delete(loc); };
}
