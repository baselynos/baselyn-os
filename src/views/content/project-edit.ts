// One video's own fields (name, status, next step, blocker, ship date), edited in more than one place on its page.
// Edits stay in this tab even when the view closes or the page reloads; reopening offers to try again.
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { put, type Project } from "../../lib/api";
import { draftKey, readDraft, writeDraft } from "../../lib/drafts";
import { pendingSave } from "../../lib/pending-save";
import { isDemo, demoNet } from "../../lib/demo-mode";

type ProjectPatch = Partial<Project>;
const saves = new Map<string, ReturnType<typeof pendingSave<ProjectPatch, Project>>>();

export function useProjectEdit(p: Project, onSaved?: (p: Project) => void) {
  const key = draftKey("content", p.id);
  const saver = useMemo(() => {
    let current = saves.get(key);
    if (!current) {
      const demo = isDemo();
      let demoProject = p;
      current = pendingSave<ProjectPatch, Project>(readDraft(key, {}), async (patch) => {
        if (demo) return (demoProject = { ...demoProject, ...patch, fields: { ...demoProject.fields, ...patch.fields } });
        if (demoNet()) throw new Error("Return from demo mode to save these changes.");
        return put<Project>(`/os/api/content/${p.id}`, patch);
      }, (patch) => writeDraft(key, patch));
      saves.set(key, current);
    }
    return current;
  }, [key]);
  const saved = useSyncExternalStore(saver.subscribe, saver.snapshot);
  const base = saved.result && saved.result.updatedAt >= p.updatedAt ? saved.result : p;
  const draft: Project = { ...base, ...saved.pending, fields: { ...base.fields, ...saved.pending.fields } };
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  useEffect(() => { if (saved.result && saved.result.updatedAt >= p.updatedAt) onSavedRef.current?.(saved.result); }, [saved.result]);
  const flush = () => { clearTimeout(timer.current); return saver.flush(); };
  const set = (k: keyof Project, v: any, now = false) => {
    saver.edit({ [k]: v });
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, now ? 0 : 700);
  };
  const setField = (k: keyof Project["fields"], v: any, now = false) => set("fields", { ...saver.snapshot().pending.fields, [k]: v }, now);
  useEffect(() => () => { clearTimeout(timer.current); void saver.flush(); }, [saver]);
  return { draft, saved, saver, set, setField, flush, hold: () => clearTimeout(timer.current) };
}
