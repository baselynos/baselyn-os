// "Who thinks about this, on which model, how hard": the helper menu (Codex, Claude, the crew agents: only the ones that
// work on this OS, from the server's list, so a CLI nobody signed in to never shows) plus, for Codex
// and Claude, a model menu — Codex's list is live from the owner's ChatGPT plan, Claude's are the versions Claude Code
// knows (server/models.ts) — and an effort menu for models that have effort levels. Model and effort travel as one
// value, "<model>@<effort>", so every view that passes `model` passes the effort too. Remembered per helper.
import { useEffect, useState } from "react";
import { api, type ModelOpt, type Thinker } from "../lib/api";
import { onDemoChange } from "../lib/demo-mode";

// one list for every picker on screen: asked again when it's over 30 s old as a picker opens, every minute and when
// the window comes back while one is open, and right away when Settings → Sign-ins re-checks or tests
// (refreshThinkers), so a CLI signed in since shows without a reload
// (an answer to a request from before demo mode went on or off is dropped: it's the other mode's list; so is one
// that comes back after a newer one did)
let cache: { at: number; list: Promise<Thinker[] | null> } | null = null, gen = 0, latest: Thinker[] | null = null, asked = 0, shown = 0;
const subs = new Set<(l: Thinker[] | null) => void>();
function fetchThinkers() {
  const g = gen, n = ++asked;
  const list = api<Thinker[]>("/os/api/thinkers").then((l) => (g === gen ? l : null), () => { if (g === gen && n === asked) cache = null; return null; });
  cache = { at: Date.now(), list };
  list.then((l) => { if (l && g === gen && n > shown) { shown = n; latest = l; subs.forEach((f) => f(l)); } });
  return list;
}
export const refreshThinkers = () => { fetchThinkers(); };
let timer: ReturnType<typeof setInterval> | null = null;
const stale = () => { if (!cache || Date.now() - cache.at > 30_000) fetchThinkers(); };
const onShow = () => { if (!document.hidden) stale(); };
function follow() {
  if (timer) return;
  timer = setInterval(() => { if (!document.hidden) fetchThinkers(); }, 60_000);
  window.addEventListener("focus", stale);
  document.addEventListener("visibilitychange", onShow);
}
function unfollow() {
  if (subs.size || !timer) return;
  clearInterval(timer); timer = null;
  window.removeEventListener("focus", stale);
  document.removeEventListener("visibilitychange", onShow);
}
onDemoChange(() => { cache = null; latest = null; gen++; });
/** The last list the server gave, for code outside a component (null before the first answer). */
export const knownThinkers = () => latest;
/** The helpers that work on this OS; null until the server has said. */
export function useThinkers() {
  const [list, setList] = useState<Thinker[] | null>(null);
  useEffect(() => {
    subs.add(setList); follow();
    const g = gen;
    (cache && Date.now() - cache.at < 30_000 ? cache.list : fetchThinkers()).then(() => { if (latest && g === gen) setList(latest); }); // the newest answer
    return () => { subs.delete(setList); unfollow(); };
  }, []);
  return list;
}

const key = (via: string) => `bwos.model.${via}`;
export function useModel(via: string) {
  const read = (v: string) => { try { return localStorage.getItem(key(v)) ?? ""; } catch { return ""; } };
  const [model, setModelState] = useState(() => read(via));
  useEffect(() => setModelState(read(via)), [via]);
  const setModel = (m: string) => { setModelState(m); try { localStorage.setItem(key(via), m); } catch {} };
  return [model, setModel] as const;
}

const NONE = "No helper is signed in on this OS. Sign in Codex or Claude in Settings → Sign-ins, or give an agent a key.";

/** Drop-in for the old helper <select>, with the model menu next to it when the helper has models. `helpers` narrows
 *  the list for a job only some can do (null while that list is still loading); without it, every helper that works.
 *  A pick that isn't on the list (signed out since, or never here) moves to the first one that is. */
export function HelperPick({ via, onVia, model = "", onModel, helpers, title = "Who does this", className = "select sm", none = NONE,
  automatic, disabled = false }: {
  via: string; onVia: (v: string) => void; model?: string; onModel?: (m: string) => void; helpers?: { id: string; name: string }[] | null; title?: string; className?: string;
  automatic?: string; disabled?: boolean;
  none?: string; // what the empty picker says, for a job only some helpers can do
}) {
  const thinkers = useThinkers();
  const list = helpers === undefined ? thinkers : helpers;
  const listed = !!list?.some((h) => h.id === via);
  useEffect(() => { if (!automatic && list?.length && !listed) onVia(list[0].id); }, [list?.length ? list[0].id : "", listed, automatic]);
  // a view's own list (polled) can bring back a helper signed in since this list came: ask again for its models
  const unknown = (helpers ?? []).filter((h) => thinkers && !thinkers.some((t) => t.id === h.id)).map((h) => h.id).join(",");
  useEffect(() => { if (unknown && (!cache || Date.now() - cache.at > 5_000)) fetchThinkers(); }, [unknown]);
  if (!list) return <span className="helper-pick"><select className={className} disabled title={title}><option>…</option></select></span>;
  if (!list.length && !automatic) return <span className="helper-pick"><select className={className} disabled title={none}><option>No helper signed in</option></select></span>;
  const t = thinkers?.find((x) => x.id === via);
  const models = t?.models ?? [];
  const at = model.lastIndexOf("@");
  const [id, effort] = at > 0 ? [model.slice(0, at), model.slice(at + 1)] : [model, ""];
  const cur: ModelOpt | undefined = models.find((m) => m.id === id || m.aliases?.includes(id)); // old "opus" etc. → its version
  const def = t?.defaultModel ? models.find((m) => m.id === t.defaultModel)?.name ?? t.defaultModel : null;
  // on "Default", Codex says which model that is, so its effort levels can be offered too (picking one names it)
  const effModel = cur ?? models.find((m) => m.id === t?.defaultModel);
  const efforts = effModel?.efforts ?? [];
  const effNow = cur && efforts.some((e) => e.id === effort) ? effort : "";
  const effDef = effModel?.defaultEffort ? efforts.find((e) => e.id === effModel.defaultEffort)?.name ?? null : null;
  // a new model keeps the effort if it has that level too
  const pickModel = (next: string) => {
    const m = models.find((x) => x.id === next);
    onModel?.(next && effNow && m?.efforts?.some((e) => e.id === effNow) ? `${next}@${effNow}` : next);
  };
  return (
    <span className="helper-pick">
      <select className={className} value={via} disabled={disabled} onChange={(e) => onVia(e.target.value)} title={`${title} — ${t?.note ?? "pick a helper"}`}>
        {automatic && <option value="">{automatic}{list[0] ? ` · ${list[0].name}` : ""}</option>}
        {automatic && via && !listed && <option value={via} disabled>Saved helper unavailable</option>}
        {list.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
      </select>
      {onModel && models.length > 0 && (
        <select className={className} value={cur?.id ?? ""} onChange={(e) => pickModel(e.target.value)}
          title={`Which ${t?.name} model answers${def ? ` (default: ${def})` : ""}. Bigger models think harder and take longer.`}>
          <option value="">{def ? `Default · ${def}` : "Default model"}</option>
          {models.map((m) => <option key={m.id} value={m.id} title={m.note}>{m.name}{m.note ? ` — ${m.note}` : ""}</option>)}
        </select>
      )}
      {onModel && effModel && efforts.length > 0 && (
        <select className={`${className} effort-pick`} value={effNow} onChange={(e) => onModel(e.target.value ? `${effModel.id}@${e.target.value}` : cur?.id ?? "")}
          title={`How hard ${effModel.name} thinks. Higher is slower and uses more of the plan.${effDef ? ` Default: ${effDef}.` : ""}`}>
          <option value="">{effDef ? `Default effort (${effDef})` : "Default effort"}</option>
          {efforts.map((e) => <option key={e.id} value={e.id} title={e.note}>{e.name} effort</option>)}
        </select>
      )}
    </span>
  );
}
