// "Bring someone in" (a Crew chat's menu): turn this chat into a room. The owner picks who joins (other agents, Claude
// or Codex on this computer on the model they pick, the AIs connected in Settings → Connect an AI), whether they chat
// together or deliberate and propose a plan, the lead and an optional opening message. The server reads this chat
// (server/rooms.ts fromChat: the OS's own blocks off, secrets redacted, the newest part only) and every newcomer gets it
// on their first turn. When the chat is a project's and its running note ("Where we left off") can be read, a tick box
// offers a snapshot of it: the note as it reads now goes with the catch-up, and a later edit never reaches the room.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { UserPlus } from "lucide-react";
import { Dialog } from "../components/Dialog";
import { Button, Field } from "../components/ui";
import { api, post } from "../lib/api";
import { useStore } from "../lib/store";
import { holdsSecretLine, SECRET_NOT_CHAT } from "../lib/secret-line";
import { openRoom, useRooms } from "./rooms";
import { MemberPicker, ModeSeg } from "./room-members";

type Props = { profile: string; session: string; title: string | null; agentName: string };

export function BringIn(p: Props & { close: () => void }) { return createPortal(<BringInBox {...p} />, document.body); }

function BringInBox({ profile, session, title, agentName, close }: Props & { close: () => void }) {
  const { d } = useStore();
  const { roster, reload } = useRooms();
  const [pick, setPick] = useState<string[]>([profile]);
  const [models, setModels] = useState<Record<string, string>>({});
  const [mode, setMode] = useState<"chat" | "deliberate">("chat");
  const [lead, setLead] = useState<string>(profile);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState<string | null>(null); // said in here: a toast would be behind this box
  // the project's note, if this chat has one that can be read now: offered as a snapshot, never ticked to start with
  // (a room can hold AIs outside this OS: what the project note says goes to them only when the owner ticks it)
  const [hasNote, setHasNote] = useState(false);
  const [withNote, setWithNote] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    api<{ state: string }>(`/os/api/comms/${encodeURIComponent(profile)}/sessions/${encodeURIComponent(session)}/note`)
      .then((n) => { if (live) setHasNote(n.state === "ok"); }).catch(() => {});
    return () => { live = false; };
  }, [profile, session]);

  // focus starts on the first person to pick (the Dialog keeps it inside, and Escape, the X and the dark area close it)
  useEffect(() => {
    box.current?.querySelector<HTMLElement>(".room-pick-line[aria-pressed='false'], .room-pick-line")?.focus();
  }, []);

  // the chat's own agent first, marked; anyone else as the room lists them
  const own = roster.find((m) => m.id === profile);
  const list = own ? roster : [{ id: profile, name: agentName, kind: "agent" as const, note: "" }, ...roster];
  const newcomers = pick.filter((m) => m !== profile);
  const toggle = (id: string) => setPick((p) => {
    const next = p.includes(id) ? p.filter((x) => x !== id) : [...p, id];
    if (!next.includes(lead)) setLead(next.includes(profile) ? profile : next[0] ?? "");
    return next;
  });
  const nm = (id: string) => list.find((m) => m.id === id)?.name ?? id;

  const go = async () => {
    if (!newcomers.length || busy) return;
    if (holdsSecretLine(text)) return setBad(SECRET_NOT_CHAT);
    setBusy(true); setBad(null);
    try {
      const r = await post<{ id: string }>("/os/api/rooms/from-chat", { profile, session, title, members: pick, models, mode, lead: lead || null, text: text.trim(), includeNote: hasNote && withNote });
      await reload();
      close();
      openRoom(d, r.id);
    } catch (e: any) { setBad(e.message); setBusy(false); }
  };

  return (
    <Dialog title="Bring Someone In" icon={<UserPlus size={15} />} className="bring-in" bodyClassName="bring-in-body" busy={busy} onClose={close}
      footer={<>
        <span className="dim bring-in-sum">{newcomers.length ? `${newcomers.map(nm).join(", ")} join${newcomers.length === 1 ? "s" : ""} ${pick.includes(profile) ? `you and ${agentName}` : "you"}` : `Pick who joins you${pick.includes(profile) ? ` and ${agentName}` : ""}`}</span>
        <span className="grow" />
        <Button kind="ghost" className="bring-in-act" disabled={busy} onClick={close}>Cancel</Button>
        <Button kind="primary" className="bring-in-act" disabled={!newcomers.length || busy} onClick={go}>
          {busy ? "Starting…" : mode === "deliberate" ? "Start and deliberate" : text.trim() ? "Start the room and send" : "Start the room"}
        </Button>
      </>}>
        <div ref={box} className="bring-in-inner">
          <p className="muted bring-in-lede">
            This chat becomes a room. Everyone you add reads what's been said here so far.
          </p>
          {roster.length === 0 && <div className="muted bring-in-empty">No one else is reachable right now. Sign in Claude or Codex (Settings → Sign-ins), or connect an AI in Settings → Connect an AI.</div>}
          <MemberPicker roster={list} picked={pick} onToggle={toggle} models={models} onModel={(id, v) => setModels((m) => ({ ...m, [id]: v }))} mark={{ [profile]: "In this chat" }} />
          <div className="bring-in-section">
            <div className="label">How they answer</div>
            <ModeSeg value={mode} onChange={setMode} />
          </div>
          <div className="bring-in-row">
            <Field label="Lead" className="bring-in-field" hint={mode === "deliberate" ? "Reads every take and writes the plan." : "Answers when you don't @mention anyone, and hands work out."}>
              <select className="select" value={lead} onChange={(e) => setLead(e.target.value)}>
                <option value="">{mode === "deliberate" ? "No lead · the first member" : "No lead · everyone answers"}</option>
                {pick.map((m) => <option key={m} value={m}>{nm(m)}</option>)}
              </select>
            </Field>
          </div>
          {hasNote && (
            <label className="bring-in-note">
              <input type="checkbox" checked={withNote} onChange={(e) => setWithNote(e.target.checked)} />
              <span>
                <span className="bring-in-note-t">Include a snapshot of the project note</span>
                <span className="bring-in-hint">"Where we left off" as it reads now. Later edits to the note don't reach the room.</span>
              </span>
            </label>
          )}
          <label className="bring-in-field">
            <span className="label">Opening message <span className="dim">(optional)</span></span>
            <textarea data-draft="" className="input bring-in-text" rows={3} value={text} onChange={(e) => setText(e.target.value)}
              placeholder={mode === "deliberate" ? "What should they think through? Leave it empty to have them weigh in on the chat as it stands." : `What should they pick up? Leave it empty to start the room and write first yourself.`} />
          </label>
          {bad && <div className="banner alert" role="alert">{bad}</div>}
        </div>
    </Dialog>
  );
}
