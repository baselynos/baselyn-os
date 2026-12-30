// Drafts belong to this browser tab, signed-in person and demo mode. A setter stays bound to its key, including
// inside an upload/save that finishes after navigation. Memory also holds transient File objects until reload.
import { useCallback, useSyncExternalStore, type SetStateAction } from "react";
import { isDemo } from "./demo-mode.ts";
import { ME } from "./instance.ts";

const values = new Map<string, unknown>();
const listeners = new Map<string, Set<() => void>>();
export const draftKey = (...parts: (string | null)[]) => `bwos.draft.v1:${JSON.stringify([ME.role, ME.name, isDemo(), ...parts])}`;

export function readDraft<T>(key: string, initial: T): T {
  if (!values.has(key)) {
    let value = initial;
    try { const saved = sessionStorage.getItem(key); if (saved !== null) value = JSON.parse(saved); } catch {}
    values.set(key, value);
  }
  return values.get(key) as T;
}
export function writeDraft<T>(key: string, value: T, persist: false | ((value: T) => unknown) = (v) => v) {
  values.set(key, value);
  try { if (persist) { const json = JSON.stringify(persist(value)); if (json === undefined) sessionStorage.removeItem(key); else sessionStorage.setItem(key, json); } } catch {} // still survives navigation if storage is full/disabled
  listeners.get(key)?.forEach((f) => f());
}
/** Some operations may go ahead only when their draft survives a reload. */
export function writeCheckedDraft<T>(key: string, value: T): boolean {
  try {
    const json = JSON.stringify(value);
    sessionStorage.setItem(key, json);
    if (sessionStorage.getItem(key) !== json) return false;
  } catch { return false; }
  values.set(key, value);
  listeners.get(key)?.forEach((f) => f());
  return true;
}

/** After a send: the draft goes back to `to` only while it's still exactly what was sent. Anything changed while the
 *  send was on its way (another mode picked, a reply started or stopped) stays as it is. True when it went back. */
export function settleDraft<T>(key: string, sent: T, to: T, persist?: false | ((value: T) => unknown)) {
  if (JSON.stringify(readDraft(key, to)) !== JSON.stringify(sent)) return false;
  writeDraft(key, to, persist);
  return true;
}
export function useDraft<T>(key: string, initial: T, persist?: false | ((value: T) => unknown)) {
  const subscribe = useCallback((f: () => void) => {
    const set = listeners.get(key) ?? new Set();
    listeners.set(key, set); set.add(f);
    return () => { set.delete(f); if (!set.size) listeners.delete(key); };
  }, [key]);
  const value = useSyncExternalStore(subscribe, () => readDraft(key, initial));
  const set = (next: SetStateAction<T>) => writeDraft(key, typeof next === "function" ? (next as (v: T) => T)(readDraft(key, initial)) : next, persist);
  return [value, set] as const;
}

/** Only the marker is restored after reload. The selected text stays in memory. */
export const rememberForward = <T extends { attachment: string | null }>(draft: T | null) =>
  draft && { attachment: draft.attachment };

export function withoutSentFiles<T extends { id: string }>(files: T[], sent: readonly { id: string }[]): T[] {
  const ids = new Set(sent.map((file) => file.id));
  return files.filter((file) => !ids.has(file.id));
}

/** A storage failure saving a forward's marker must not leave a restorable note or file list by itself. */
export function rememberWithForward<T>(key: string, value: T) {
  const marker = rememberForward(readDraft<{ attachment: string | null } | null>(key, null));
  if (!marker) return value;
  try { if (sessionStorage.getItem(key) === JSON.stringify(marker)) return value; } catch {}
}
