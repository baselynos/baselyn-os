// Crew chat: which model answers, how hard it thinks, and how full the context is — per conversation (server/crew-runtime.ts).
// Model chip and picker list carry each maker's official small mono mark (MakerMark); reasoning keeps a native select.
import { Check, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { onDemoChange } from "../lib/demo-mode";
import { usePhone } from "../lib/viewport";
import { MakerMark } from "./MakerMark";
import { Popover } from "./ui";

export type CrewModel = { id: string; provider: string; efforts: string[]; window: number | null; compressAt: number | null };
export type CrewCatalog = {
  providers: { id: string; name: string; models: CrewModel[] }[];
  default: { model: string; provider: string; effort: string; efforts: string[]; window: number | null; compressAt: number | null };
  error?: string;
};
export type CrewChoice = { model: string; provider: string; effort: string };
export type CrewTurn = { prompt: number; calls: number; model: string; provider: string; at: number; rotated?: boolean };
export type CrewState = CrewChoice & { pinned: { model: string; provider: string } | null; last: CrewTurn | null };
export const NO_CHOICE: CrewChoice = { model: "", provider: "", effort: "" };

const cats = new Map<string, Promise<CrewCatalog | null>>();
onDemoChange(() => cats.clear()); // demo mode has its own (made-up) menus
export function useCrewCatalog(profile: string) {
  const [cat, setCat] = useState<CrewCatalog | null>(null);
  useEffect(() => {
    let live = true;
    setCat(null);
    if (!cats.has(profile)) {
      cats.set(profile, api<CrewCatalog>(`/os/api/comms/${profile}/models`)
        .then((c) => { if (c.error) cats.delete(profile); return c; })
        .catch(() => { cats.delete(profile); return null; }));
    }
    cats.get(profile)!.then((c) => live && setCat(c));
    return () => { live = false; };
  }, [profile]);
  return cat;
}

export function useCrewSession(profile: string, session: string | null, rev: number) {
  const [st, setSt] = useState<CrewState | null>(null);
  useEffect(() => {
    if (!session) { setSt(null); return; }
    let live = true;
    api<CrewState>(`/os/api/comms/${profile}/sessions/${encodeURIComponent(session)}/runtime`).then((x) => live && setSt(x)).catch(() => live && setSt(null));
    return () => { live = false; };
  }, [profile, session, rev]);
  return [st, setSt] as const;
}

export const findModel = (cat: CrewCatalog | null, provider: string, id: string) =>
  cat?.providers.find((p) => p.id === provider)?.models.find((m) => m.id === id) ?? null;

/** What this chat actually runs on: the pick, or the profile's own default. */
export function effective(cat: CrewCatalog | null, c: CrewChoice) {
  const d = cat?.default;
  if (c.model) {
    const m = findModel(cat, c.provider, c.model);
    return { model: c.model, provider: c.provider, efforts: m?.efforts ?? [], window: m?.window ?? null, compressAt: m?.compressAt ?? null, isDefault: false };
  }
  return { model: d?.model ?? "", provider: d?.provider ?? "", efforts: d?.efforts ?? [], window: d?.window ?? null, compressAt: d?.compressAt ?? null, isDefault: true };
}

export const EFFORT_LABEL: Record<string, string> = { none: "Off", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max", ultra: "Ultra" };
export const tokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, "")}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n));

/** Plain-words context report: shared by the meter's tooltip and /context. */
export function contextLines(cat: CrewCatalog | null, c: CrewChoice, last: CrewTurn | null, name: string) {
  const e = effective(cat, c);
  const out: string[] = [];
  if (last) {
    out.push(`The last reply here sent about ${tokens(last.prompt)} tokens of context${last.calls > 1 ? ` (averaged over ${last.calls} model calls, so the end of that turn ran a bit higher)` : ""}.`);
    if (last.model && last.model !== e.model) out.push(`That reply came from ${last.model}.`);
    if (last.rotated) out.push("Hermes compressed this conversation during that reply.");
  } else out.push(`How full it is shows after ${name}'s next reply in this chat.`);
  out.push(e.window ? `Window: ${tokens(e.window)} on ${e.model || "her default"}.` : `Hermes doesn't report the window for ${e.model || "this model"}.`);
  if (e.compressAt) out.push(`Hermes compresses the conversation by itself at about ${tokens(e.compressAt)}.`);
  if (e.provider === "openai-codex" && e.window && !e.model.endsWith("-900k") && cat?.providers.some((p) => p.models.some((m) => m.id === e.model + "-900k"))) out.push(`${e.model}-900k runs the same model with a 900K window.`);
  return out;
}

/** The models there are to pick from, as a list box's options: the default first, then each maker's. */
function ModelOptions({ cat, choice, pick }: { cat: CrewCatalog; choice: CrewChoice; pick: (provider: string, model: string) => void }) {
  const def = cat.default;
  const unlisted = !!(choice.model && !findModel(cat, choice.provider, choice.model));
  return (
    <>
      <button type="button" role="option" aria-selected={!choice.model}
        className={`crew-model-opt ${!choice.model ? "on" : ""}`}
        onClick={() => pick("", "")}>
        <MakerMark provider={def.provider} model={def.model} size={16} room={12} />
        <span className="crew-model-opt-name">{def.model ? `${def.model} (default)` : "Default model"}</span>
        {!choice.model && <Check size={13} className="crew-model-tick" aria-hidden="true" />}
      </button>
      {unlisted && (
        <button type="button" role="option" aria-selected={true} className="crew-model-opt on"
          onClick={() => pick(choice.provider, choice.model)}>
          <MakerMark provider={choice.provider} model={choice.model} size={16} room={12} />
          <span className="crew-model-opt-name">{choice.model}</span>
          <Check size={13} className="crew-model-tick" aria-hidden="true" />
        </button>
      )}
      {cat.providers.map((p) => (
        <div key={p.id} className="crew-model-group" role="group" aria-label={p.name}>
          <div className="crew-model-head">{p.name}</div>
          {p.models.map((m) => {
            const active = choice.model === m.id && choice.provider === p.id;
            return (
              <button key={m.id} type="button" role="option" aria-selected={active}
                className={`crew-model-opt ${active ? "on" : ""}`}
                onClick={() => pick(p.id, m.id)}>
                <MakerMark provider={p.id} model={m.id} size={16} room={12} />
                <span className="crew-model-opt-name">{m.id}</span>
                {m.window ? <span className="crew-model-win">{tokens(m.window)}</span> : null}
                {active && <Check size={13} className="crew-model-tick" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      ))}
    </>
  );
}

function CrewModelPick({ cat, choice, name, onChange }: {
  cat: CrewCatalog; choice: CrewChoice; name: string; onChange: (patch: Partial<CrewChoice>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; bottom?: number; top?: number; maxH: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const def = cat.default;
  const e = effective(cat, choice);
  const label = choice.model || def.model || "Default model";

  useEffect(() => {
    if (!open) return;
    const place = () => {
      const r = btnRef.current?.getBoundingClientRect();
      if (!r) return;
      const w = Math.min(310, window.innerWidth - 16);
      const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
      const above = r.top - 12, below = window.innerHeight - r.bottom - 12;
      if (above >= 180 || above >= below) setPos({ left, bottom: window.innerHeight - r.top + 4, maxH: Math.min(340, Math.max(120, above)) });
      else setPos({ left, top: r.bottom + 4, maxH: Math.min(340, Math.max(120, below)) });
    };
    place();
    const down = (ev: MouseEvent) => {
      const t = ev.target as Node;
      if (!btnRef.current?.contains(t) && !popRef.current?.contains(t)) setOpen(false);
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") { setOpen(false); btnRef.current?.focus(); }
    };
    const close = (ev: Event) => {
      if (popRef.current?.contains(ev.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", close, true);
    };
  }, [open]);

  const pick = (provider: string, model: string) => {
    onChange({ provider, model });
    setOpen(false);
    btnRef.current?.focus();
  };

  return (
    <>
      <button ref={btnRef} type="button" className="select sm crew-model-btn"
        aria-haspopup="listbox" aria-expanded={open}
        aria-label={`Model for ${name}: ${label}${choice.model ? "" : " (the default)"}`}
        title={`Which model ${name} answers with in this conversation${def.model ? ` (default: ${def.model})` : ""}. It stays on it until you change it.`}
        onClick={() => setOpen((x) => !x)}>
        <MakerMark provider={e.provider} model={e.model} size={13} room={5} />
        <span className="crew-model-label">{label}</span>
        <ChevronDown size={11} className="crew-model-chev" aria-hidden="true" />
      </button>
      {open && pos && createPortal(
        <div ref={popRef} className="crew-model-pop" role="listbox" aria-label={`Models for ${name}`}
          style={{ left: pos.left, ...(pos.bottom !== undefined ? { bottom: pos.bottom } : { top: pos.top }), maxHeight: pos.maxH }}>
          <ModelOptions cat={cat} choice={choice} pick={pick} />
        </div>,
        document.body,
      )}
    </>
  );
}

/** How hard the agent thinks, in this conversation. */
function EffortPick({ cat, choice, name, onChange }: { cat: CrewCatalog; choice: CrewChoice; name: string; onChange: (patch: Partial<CrewChoice>) => void }) {
  const e = effective(cat, choice), def = cat.default;
  return (
    <select className="select sm" value={e.efforts.includes(choice.effort) ? choice.effort : ""} onChange={(ev) => onChange({ effort: ev.target.value })}
      aria-label={`How hard ${name} thinks`} title={`How hard ${name} thinks before answering, in this conversation${def.effort ? ` (default: ${EFFORT_LABEL[def.effort] ?? def.effort})` : ""}. Higher is slower and uses more of the plan.`}>
      <option value="">Default effort</option>
      {e.efforts.map((x) => <option key={x} value={x}>{EFFORT_LABEL[x] ?? x} effort</option>)}
    </select>
  );
}

/** How full the chat is: the words, and its bar when the model's window is known. */
function ContextMeter({ window, compressAt, used }: { window: number | null; compressAt: number | null; used: number }) {
  return (
    <>
      <span>{window ? `${Math.min(100, Math.round((used / window) * 100))}% full` : `${tokens(used)} used`}</span>
      {window ? (
        <i className="crew-ctx-bar">
          <b style={{ width: `${Math.min(100, (used / window) * 100)}%` }} />
          {compressAt ? <u style={{ left: `${Math.min(100, (compressAt / window) * 100)}%` }} /> : null}
        </i>
      ) : null}
    </>
  );
}

/** On a phone all three are one button (the maker's mark; the model's name once something is typed) and its sheet: three
 *  controls made the message box two rows taller than what's typed in it.
 *  A chat that's nearly full still says so on the button. */
function CrewPhonePick({ cat, choice, name, used, warn, onChange, onInfo }: {
  cat: CrewCatalog; choice: CrewChoice; name: string; used: number; warn: boolean; onChange: (patch: Partial<CrewChoice>) => void; onInfo: () => void;
}) {
  const [btn, setBtn] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const e = effective(cat, choice);
  const effort = e.efforts.includes(choice.effort) ? EFFORT_LABEL[choice.effort] ?? choice.effort : "";
  const label = `${e.model || "Default model"}${effort ? ` · ${effort}` : ""}`;
  const full = warn && e.window ? Math.min(100, Math.round((used / e.window) * 100)) : null;
  return (
    <>
      <button ref={setBtn} type="button" className="select sm crew-model-btn" aria-haspopup="dialog" aria-expanded={open}
        aria-label={`Model for ${name}: ${label}${choice.model ? "" : " (the default)"}${full === null ? "" : `. This chat is ${full}% full`}`}
        onClick={() => setOpen((x) => !x)}>
        <MakerMark provider={e.provider} model={e.model} size={16} room={5} />
        {full !== null && <span className="crew-model-full">{full}%</span>}
        <span className="crew-model-label">{label}</span>
        <ChevronDown size={11} className="crew-model-chev" aria-hidden="true" />
      </button>
      {open && btn && (
        <Popover anchor={btn} onClose={() => setOpen(false)} label={`Model for ${name}`} prefer="above">
          {e.efforts.length > 0 && <div className="crew-sheet-row"><span>How hard {name} thinks</span><EffortPick cat={cat} choice={choice} name={name} onChange={onChange} /></div>}
          {used > 0 && (
            <button type="button" className={`crew-sheet-row crew-ctx ${warn ? "warn" : ""}`} onClick={() => { setOpen(false); onInfo(); }}>
              <span>How full this chat is</span><span className="crew-sheet-full"><ContextMeter window={e.window} compressAt={e.compressAt} used={used} /></span>
            </button>
          )}
          {cat.providers.length > 0 && (
            <div className="crew-sheet-models" role="listbox" aria-label={`Models for ${name}`}>
              <ModelOptions cat={cat} choice={choice} pick={(provider, model) => { onChange({ provider, model }); setOpen(false); }} />
            </div>
          )}
        </Popover>
      )}
    </>
  );
}

export function CrewRuntimePick({ cat, choice, last, name, onChange, onInfo }: {
  cat: CrewCatalog | null; choice: CrewChoice; last: CrewTurn | null; name: string;
  onChange: (patch: Partial<CrewChoice>) => void; onInfo: () => void;
}) {
  const phone = usePhone();
  if (!cat) return null;
  const e = effective(cat, choice);
  const used = last?.prompt ?? 0;
  const warn = !!(e.compressAt && used >= e.compressAt * 0.85);
  if (phone) {
    if (!cat.providers.length && !e.efforts.length && !used) return null;
    return <span className="crew-pick"><CrewPhonePick cat={cat} choice={choice} name={name} used={used} warn={warn} onChange={onChange} onInfo={onInfo} /></span>;
  }
  return (
    <span className="crew-pick">
      {cat.providers.length > 0 && <CrewModelPick cat={cat} choice={choice} name={name} onChange={onChange} />}
      {e.efforts.length > 0 && <EffortPick cat={cat} choice={choice} name={name} onChange={onChange} />}
      {/* how full the chat is, once there's a reply to say it from (/context says it any time) */}
      {used > 0 && <button type="button" className={`crew-ctx ${warn ? "warn" : ""}`} onClick={onInfo} title={contextLines(cat, choice, last, name).join("\n")}>
        <ContextMeter window={e.window} compressAt={e.compressAt} used={used} />
      </button>}
    </span>
  );
}
