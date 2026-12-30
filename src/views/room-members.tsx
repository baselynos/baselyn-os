// Who can be in a room, and how each one shows (server/rooms.ts): Hermes agents, the helpers signed in on this computer
// (Claude, Codex: each with a model and effort the owner picks per room) and the AIs connected in Settings → Connect an
// AI. Shared by Start a room, a room's own member bar, and Bring someone in (views/bring-in.tsx).
import { Check, Cpu, Plug } from "lucide-react";
import { Portrait, Seg } from "../components/ui";
import { agentId } from "../lib/instance";
import type { ModelOpt } from "../lib/api";

export type MemberKind = "agent" | "helper" | "connector";
export type RosterMember = { id: string; name: string; kind: MemberKind; note: string; models?: ModelOpt[]; defaultModel?: string | null; model?: string; local?: boolean };
export type MemberInfo = { kind: MemberKind; name: string; model: string | null; gone?: boolean; local?: boolean };

export const KIND_LABEL: Record<MemberKind, string> = { agent: "Agent", helper: "On this computer", connector: "Connected AI" };
const GROUPS: { kind: MemberKind; label: string; hint: string }[] = [
  { kind: "agent", label: "Agents", hint: "" },
  { kind: "helper", label: "On This Computer", hint: "They see only what's said in the room." },
  { kind: "connector", label: "Connected AIs", hint: "They see the room's words, never your files." },
];

/** A member's face: an agent's portrait, or a tinted initial with a small mark for a helper or a connected AI. */
export function MemberFace({ id, name, kind, working }: { id: string; name: string; kind: MemberKind; working?: boolean }) {
  if (kind === "agent") return <Portrait id={agentId(id)} name={name} size="sm" working={working} />;
  return (
    <span className="room-face-wrap">
      <Portrait id={id} name={name} size="sm" working={working} local />
      <span className={`room-face-mark ${kind}`} aria-hidden>{kind === "helper" ? <Cpu size={9} /> : <Plug size={9} />}</span>
    </span>
  );
}

/** A short badge: the model a member answers with, or what kind of member it is. */
export function ModelBadge({ text, title }: { text: string | null | undefined; title?: string }) {
  if (!text) return null;
  return <span className="room-badge" title={title ?? "The model this member answers with"}>{text}</span>;
}

/** Model and effort for a helper in a room: "<model>" or "<model>@<effort>", "" for its own default. */
export function ModelPick({ member, value, onChange, compact }: { member: RosterMember; value: string; onChange: (v: string) => void; compact?: boolean }) {
  const models = member.models ?? [];
  if (!models.length) return <span className="dim room-model-none">{member.defaultModel ? `Default · ${member.defaultModel}` : "Its default model"}</span>;
  const at = value.lastIndexOf("@");
  const [id, effort] = at > 0 ? [value.slice(0, at), value.slice(at + 1)] : [value, ""];
  const cur = models.find((m) => m.id === id || m.aliases?.includes(id));
  const def = member.defaultModel ? models.find((m) => m.id === member.defaultModel)?.name ?? member.defaultModel : null;
  const efforts = cur?.efforts ?? [];
  const cls = `select ${compact ? "sm" : ""}`;
  return (
    <span className="room-model-pick" onClick={(e) => e.stopPropagation()}>
      <select className={cls} aria-label={`${member.name}'s model`} value={cur?.id ?? ""}
        onChange={(e) => { const next = e.target.value; const m = models.find((x) => x.id === next); onChange(next && effort && m?.efforts?.some((x) => x.id === effort) ? `${next}@${effort}` : next); }}>
        <option value="">{def ? `Default · ${def}` : "Default model"}</option>
        {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
      </select>
      {cur && efforts.length > 0 && (
        <select className={`${cls} effort-pick`} aria-label={`How hard ${member.name} thinks`} value={efforts.some((e) => e.id === effort) ? effort : ""}
          onChange={(e) => onChange(e.target.value ? `${cur.id}@${e.target.value}` : cur.id)}>
          <option value="">Default effort</option>
          {efforts.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
        </select>
      )}
    </span>
  );
}

/** Who can be in, grouped by kind, a row each: tap to put someone in or take them out; a helper that's in gets its model menu. */
export function MemberPicker({ roster, picked, onToggle, models, onModel, mark }: {
  roster: RosterMember[]; picked: string[]; onToggle: (id: string) => void; models: Record<string, string>; onModel: (id: string, v: string) => void;
  mark?: Record<string, string>; // a word under a member's name ("In this chat")
}) {
  return (
    <div className="room-pick-groups">
      {GROUPS.map((g) => {
        const list = roster.filter((m) => m.kind === g.kind);
        if (!list.length) return null;
        return (
          <section key={g.kind} className="room-pick-group" aria-label={g.label}>
            <div className="room-pick-head"><span className="label">{g.label}</span>{g.hint && <span className="dim">{g.hint}</span>}</div>
            <div className="panel room-pick">
              {list.map((m) => {
                const on = picked.includes(m.id);
                return (
                  <div key={m.id} className={`room-pick-card ${on ? "on" : ""}`}>
                    <button className="room-pick-line" aria-pressed={on} onClick={() => onToggle(m.id)} title={m.note}>
                      <MemberFace id={m.id} name={m.name} kind={m.kind} />
                      <span className="room-pick-text">
                        <span className="room-pick-name">{m.name}</span>
                        {(mark?.[m.id] ?? (m.kind === "connector" ? m.model : null)) && <span className="room-pick-note">{mark?.[m.id] ?? m.model}</span>}
                      </span>
                      <span className="room-pick-mark" aria-hidden>{on && <Check size={13} />}</span>
                    </button>
                    {on && m.kind === "helper" && <ModelPick member={m} value={models[m.id] ?? ""} onChange={(v) => onModel(m.id, v)} compact />}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** "Chat together" or "Deliberate", and what the picked one does. */
const MODES = { chat: ["Chat together", "Everyone talks; @mention who should answer."], deliberate: ["Deliberate & propose a plan", "Each member gives a take, then the lead writes one plan for you to OK."] } as const;
export function ModeSeg({ value, onChange }: { value: "chat" | "deliberate"; onChange: (v: "chat" | "deliberate") => void }) {
  return (
    <div className="room-mode">
      <Seg label="How the room works" value={value} onChange={onChange} options={(["chat", "deliberate"] as const).map((id) => ({ id, label: MODES[id][0] }))} />
      <p className="room-mode-hint">{MODES[value][1]}</p>
    </div>
  );
}
