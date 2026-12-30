// The secret card (server/secret-asks.ts, docs/SECRET-CARD.md): an agent's request for a key or password, answered
// privately, and the /secret box a chat opens to hand one over unasked. The value lives only in this card's or box's
// state: sent once with Save, gone when the card is answered, set aside or closed. Never a draft, never chat text.
// The card shows in the agent's chat, Command → Needs you and Crew → Approvals. Once saved, the chat shows one quiet
// receipt row from the OS (the note the OS sent the agent, server/chat-blocks.ts secretBlock), never the owner's words.
import { useEffect, useId, useRef, useState, type ClipboardEvent, type DragEvent, type ReactNode, type RefObject } from "react";
import { KeyRound, Lock, ShieldCheck } from "lucide-react";
import { Button } from "../components/ui";
import { Dialog } from "../components/Dialog";
import { useData } from "../lib/data";
import { isPhone } from "../lib/viewport";
import { api, ApiError, post, type SecretCardData, type SecretGiven } from "../lib/api";
import { plainError } from "../lib/plain-error";
import {
  isOsPlace, lineSay, lostSay, NEVER_HERE, NO_FILER, osPlace, placeLabel, PRIVATE_LINE, readSay, receiptLabel, replaceSay, sealedSay, setAsideSay, whereLines, type Place,
} from "../lib/secret-card";
import { ago, stamp } from "../lib/format";
import "./approvals.css";

// what was saved or set aside here, shown as one quiet receipt row for a while wherever the card was (the poll drops the
// card itself); in a chat only until the OS's own receipt is in its history. A save from the /secret box (`box`) shows
// only in its own chat; one with the agent not told (`told: false`) never gets an OS receipt, so its row stays a while.
const settled = new Map<string, { c: SecretCardData; say: string; kind: "saved" | "set aside"; at: number; told?: boolean; box?: boolean }>();
const KEEP_MS = 10 * 60_000;

/** A save from the /secret box: its quiet row in that chat at once (fix pass 2, J5), "<Agent> told name only" until
 *  the OS's own receipt comes into the chat's history, or "<Agent> not told". */
export function boxSaved(x: { id: string; profile: string; talk: string | null; agent: string; say: string; told: boolean }) {
  const c = { id: x.id, agent: x.agent, profile: x.profile, talk: x.talk, name: "", place: null, why: "", byOwner: true, where: [], replaces: null,
    read: null, sealed: null, filed: "yes", loaded: "yes", created: new Date().toISOString(), saving: false, frozen: true, taken: false, replaceable: false,
    status: null } satisfies SecretCardData;
  settled.set(x.id, { c, say: x.say, kind: "saved", at: Date.now(), told: x.told, box: true });
}

const placeOf = (p: string | null): Place => {
  if (!p) return { kind: "none" };
  if (p === "agent") return { kind: "agent", env: "" };
  const id = p.slice(3);
  return p.startsWith("os:") && isOsPlace(id) ? { kind: "os", id } : { kind: "none" };
};
/** Where it goes, in one line above the box: known before anything is typed. The card's own `where` lines say whether a
 *  password manager gets a copy; the place says the rest. */
function goesSay(c: SecretCardData, place: Place): string {
  const filed = c.where.length > 0 && !c.where.includes(NO_FILER);
  if (place.kind === "none") return filed ? "Saved in the password manager only." : "This can't be saved yet: no password manager is connected.";
  const checks = place.kind === "os" ? osPlace(place.id).checks : undefined;
  return `Saved in ${placeLabel(place, c.agent)}${filed ? ", with a copy in the password manager." : " only: no password manager is connected."}${
    checks ? ` ${checks} checks it first, and a key it refuses isn't saved.` : ""}`;
}
const ONE_LINE = (place: Place, agent: string) => lineSay(place, agent, "line");
/** A pasted or dropped value with a line break is refused as it arrives: a one-line box would quietly drop the breaks. */
function guardLines(text: string, refuse: () => void) {
  if (!/[\r\n]/.test(text)) return false;
  refuse();
  return true;
}

/** The quiet receipt row: shield, "Secret saved · Mira told name only" (or "Mira not told"), then what was done. */
export function SecretReceipt({ agent, kind, say, told = true }: { agent: string; kind: "saved" | "set aside"; say: string; told?: boolean }) {
  return (
    <div className="secret-receipt" role="status">
      <ShieldCheck size={15} className="secret-receipt-icon" aria-hidden />
      <div className="secret-receipt-body">
        <div className="secret-receipt-label">{receiptLabel(agent, kind, told)}</div>
        <div className="secret-receipt-say">{say}</div>
      </div>
    </div>
  );
}

/** The value box: the value, a Show / Hide switch inside its right end, outlined red while a refusal stands. `sent`: a
 *  value from it is on its way, and it's closed until the answer is in: a correction typed meanwhile would go with the
 *  receipt for the one before it. */
function ValueBox({ value, onChange, show, onShow, bad, label, onEnter, onLineBreak, autoFocus, sent }: {
  value: string; onChange: (v: string) => void; show: boolean; onShow: () => void; bad: boolean; label: string;
  onEnter: () => void; onLineBreak: () => void; autoFocus?: boolean; sent: boolean;
}) {
  // (closing it drops the keyboard's place: sent with Enter and refused, the place is back in the box to correct it)
  const box = useRef<HTMLInputElement>(null), entered = useRef(false);
  useEffect(() => {
    if (sent || !entered.current) return;
    entered.current = false;
    if (!document.activeElement || document.activeElement === document.body || document.activeElement.tagName === "DIALOG") box.current?.focus({ preventScroll: true });
  }, [sent]);
  const paste = (e: ClipboardEvent<HTMLInputElement>) => { if (guardLines(e.clipboardData.getData("text"), onLineBreak)) e.preventDefault(); };
  const drop = (e: DragEvent<HTMLInputElement>) => { if (guardLines(e.dataTransfer.getData("text"), onLineBreak)) e.preventDefault(); };
  return (
    <div className={`secret-value${bad ? " bad" : ""}`}>
      {/* no <form>, no autocomplete: nothing offers to keep it, suggest it or fill it in */}
      <input ref={box} className="input code" type={show ? "text" : "password"} value={value} disabled={sent} onChange={(e) => onChange(e.target.value)} aria-label={label}
        aria-invalid={bad || undefined} placeholder="Type or paste it here" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
        data-1p-ignore="" data-lpignore="true" data-bwignore="" autoFocus={autoFocus} onPaste={paste} onDrop={drop}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); entered.current = true; onEnter(); } }} />
      <button className="secret-show" type="button" onClick={onShow} aria-pressed={show} aria-label={show ? "Hide the value" : "Show the value"}>{show ? "Hide" : "Show"}</button>
    </div>
  );
}

/** "Something is already saved as …": Or save under a new name (its own box and button), and Replace it when the
 *  password manager lets this OS replace that item: the risky choice, set apart by a line (fix pass 2, J2). */
function TakenChoices({ name, replaceable, frozen, busy, onRename, onReplace }: {
  name: string; replaceable: boolean; frozen: boolean; busy: boolean; onRename: (name: string) => void; onReplace: () => void;
}) {
  const [rename, setRename] = useState(name);
  const id = useId(); // (J6: every card and the box has its own)
  const edited = rename.trim() !== name && rename.trim().length >= 3;
  return (
    <div className="secret-taken">
      {!frozen && <>
        <label className="secret-taken-label" htmlFor={id}>Or save under a new name</label>
        <div className="secret-taken-row">
          {/* typing here keeps this open: it only changes the new name */}
          <input id={id} className="input" value={rename} maxLength={80} disabled={busy} onChange={(e) => setRename(e.target.value)} aria-label="Save it under a new name"
            onKeyDown={(e) => { if (e.key === "Enter" && edited && !busy) { e.preventDefault(); onRename(rename.trim()); } }} />
          <Button kind={edited ? "primary" : "default"} className="ap-btn" disabled={!edited || busy} onClick={() => onRename(rename.trim())}>Save with new name</Button>
        </div>
      </>}
      {replaceable && <div className={`secret-taken-risk${frozen ? " alone" : ""}`}>
        <Button kind="ghost" danger className="ap-btn secret-replace" disabled={busy} onClick={onReplace}>Replace it</Button>
      </div>}
    </div>
  );
}

/** `tone`: "unsure" for "couldn't confirm" (neither a failure nor a success: calm, its first sentence bold, J1),
 *  "confirm" for a replace waiting on one more press (amber, J3); a refusal otherwise (red). */
type Problem = { text: string; refused?: boolean; tone?: "unsure" | "confirm" };
/** The strip under the value box. */
function Strip({ p }: { p: Problem }) {
  if (p.tone === "unsure") {
    const cut = p.text.indexOf(". ");
    const head = cut < 0 ? p.text : p.text.slice(0, cut + 1), rest = cut < 0 ? "" : p.text.slice(cut + 2);
    return <div className="secret-strip unsure" role="status"><strong>{head}</strong>{rest ? " " : ""}{rest}</div>;
  }
  return <div className={`secret-strip${p.tone === "confirm" ? " confirm" : ""}`} role="alert">{p.text}</div>;
}
/** What a failed save's answer means for the strip: words, whether the value itself is refused, and its tone. */
function problemOf(e: unknown, name: string): Problem {
  const data = e instanceof ApiError ? e.data : null;
  const unsure = !answered(e) || data?.unknown === true;
  return { text: answered(e) ? plainError(e, lostSay(name)) : lostSay(name), refused: data?.refused === true,
    tone: unsure ? "unsure" : typeof data?.replaces === "string" ? "confirm" : undefined };
}
/** A refusal or the taken choices can land below what's on screen (under a phone's chat box, past the box's fold):
 *  brought into view, two frames on (the browser's scroll anchoring settles the strip coming back first, and would undo
 *  a scroll made sooner). */
function useInView(ref: RefObject<HTMLElement | null>, on: unknown, also: unknown) {
  useEffect(() => {
    if (!on) return;
    let inner = 0;
    const outer = requestAnimationFrame(() => { inner = requestAnimationFrame(() => ref.current?.scrollIntoView({ block: "nearest" })); });
    return () => { cancelAnimationFrame(outer); cancelAnimationFrame(inner); };
  }, [on, also]);
}
/** An answer the server gave in its own plain words, or none (the reply was lost, a proxy answered): then the save may
 *  have happened in full, in part or not at all, and the words say so, never "Nothing was saved" (fix pass 2, B5). */
const answered = (e: unknown): e is ApiError => e instanceof ApiError && e.plain;

/** One request. `chat`: the profile of the chat it's shown in (the server refuses another agent's request there);
 *  `talk`: that chat, where the OS tells the agent once it's saved (a request that named no chat). */
export function SecretCard({ c, chat, talk }: { c: SecretCardData; chat?: string; talk?: string | null }) {
  const { reloadSecrets } = useData();
  const [value, setValue] = useState("");
  const [show, setShow] = useState(false);
  const [name, setName] = useState(c.name);
  // (`frozen`: what the save's own answer said about the name; the card's copy `c` can be from mid-save, when the name
  //  reads as held for a moment, and the "save under a new name" row would be missing until the next refresh)
  const [taken, setTaken] = useState<{ name: string; replaceable: boolean; frozen?: boolean } | null>(c.taken ? { name: c.name, replaceable: c.replaceable } : null);
  const [warn, setWarn] = useState<string | null>(null); // "This replaces …", when a key was set there since the card opened
  const [busy, setBusy] = useState<"save" | "close" | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  // "saving" as the list last said it: that list may have been read during this card's own save, so from the moment
  // that save ends it isn't believed until the list is read again (a fresh read is a new object)
  const seen = useRef(c);
  seen.current = c;
  const [readDuring, setReadDuring] = useState<SecretCardData | null>(null);
  const elsewhere = c.saving && c !== readDuring;
  const done = settled.get(c.id);
  const place = placeOf(c.place);
  // a refusal or the taken choice can land under a phone's chat box: bring it into view
  const said = useRef<HTMLDivElement>(null);
  useInView(said, problem, taken);
  const finish = (say: string, kind: "saved" | "set aside") => {
    setValue("");
    settled.set(c.id, { c, say, kind, at: Date.now() });
    reloadSecrets();
  };
  const save = async (opts: { replace?: boolean; rename?: string } = {}) => {
    // (while the taken choices are open, they are the way on: the top Save and Enter are off, J2)
    if (!value || busy || (taken && !opts.replace && !opts.rename)) return;
    const nm = opts.rename ?? name;
    setBusy("save"); setProblem(null);
    try {
      const r = await post<SecretGiven>(`/os/api/secrets/asks/${c.id}/give`, {
        value, agent: chat ?? c.profile ?? undefined, ...(talk ? { talk } : {}), ...(nm !== c.name ? { name: nm } : {}),
        ...(opts.replace ? { replace: true } : {}), ...(c.replaces || warn ? { warned: true } : {}),
      });
      finish(r.say, "saved");
    } catch (e) {
      const data = e instanceof ApiError ? e.data : null;
      if (opts.rename) setName(nm);
      setTaken(data?.taken === true ? { name: nm, replaceable: data.replaceable !== false, ...(typeof data.frozen === "boolean" ? { frozen: data.frozen } : {}) } : null);
      if (typeof data?.replaces === "string") setWarn(data.replaces);
      setProblem(problemOf(e, nm));
      reloadSecrets();
    } finally { setReadDuring(seen.current); setBusy(null); }
  };
  const close = async () => {
    setBusy("close"); setProblem(null);
    try {
      const r = await post<{ message: string; state?: "saved"; say?: string }>(`/os/api/secrets/asks/${c.id}/close`, {});
      // (saved meanwhile, elsewhere: its receipt, not "set aside")
      if (r.state === "saved" && r.say) finish(r.say, "saved");
      else finish(setAsideSay(c.name, c.filed), "set aside");
    } catch (e) { setProblem({ text: plainError(e, "Couldn't set it aside. Try again.") }); }
    finally { setBusy(null); }
  };
  if (done) return <SecretReceipt agent={c.agent} kind={done.kind} say={done.say} told={done.told} />;
  const read = c.profile ? readSay(place.kind === "agent" ? place : { kind: "none" }, c.agent) : null;
  const sealed = sealedSay(place, c.agent);
  const replaces = warn ?? c.replaces;
  const working = !!busy || elsewhere;
  // where it stands, as the list says: not while this card's own save runs, and not from a list read during it (mid-hook
  // it reads "couldn't confirm" for a moment) until the list is read again
  const status = !busy && c !== readDuring ? c.status : null;
  // when that's "couldn't confirm" (filed or loaded, unknown): the calm strip, and the button is Try again
  const statusUnsure = !!status && (c.filed === "unknown" || c.loaded === "started");
  const unsure = problem ? problem.tone === "unsure" : statusUnsure;
  // (Try again while it's unsure, J1; when the save overwrites a key the button keeps the danger look either way, J3)
  const main = busy === "save" || elsewhere ? "Saving…" : unsure ? "Try again" : replaces ? "Replace key" : "Save";
  return (
    <article id={`secret-${c.id}`} className="ap-card secret-card" aria-label={c.byOwner ? "A secret you started handing over" : `${c.agent} is asking for a secret`}>
      <div className="ap-head">
        <KeyRound size={15} className="signal-text" />
        <span className="ap-who">{c.byOwner ? "Finish handing over a secret" : `${c.agent} is asking for a secret`}</span>
        <span className="ap-clock secret-clock mono" title={stamp(c.created)}>{ago(c.created)}</span>
      </div>
      <div className="ap-title">{name}</div>
      {c.why && <div className="secret-why"><span className="secret-says">{c.agent} says:</span> {c.why}</div>}
      {/* (the same words just came back as this save's refusal: once, under the box) */}
      {status && status !== problem?.text && (statusUnsure ? <Strip p={{ text: status, tone: "unsure" }} /> : <div className="secret-status" role="status">{status}</div>)}
      <div className="secret-goes">{goesSay(c, place)}</div>
      {read && <div className="secret-read">{read}</div>}
      {/* (the warning once: in the strip when a save just asked for one more press, J3) */}
      {replaces && problem?.tone !== "confirm" && <div className="secret-replaces">{replaces}</div>}
      <ValueBox value={value} onChange={(v) => { setValue(v); if (problem?.refused) setProblem(null); }} show={show} onShow={() => setShow(!show)}
        bad={!!problem?.refused} sent={!!busy} label={`The value to save as ${name}`} onEnter={() => void save()}
        onLineBreak={() => setProblem({ text: ONE_LINE(place, c.agent), refused: true })} />
      {problem && <Strip p={problem} />}
      {/* what's always true of this box: who can see it, and what never goes in it */}
      <div className="secret-rules"><Lock size={13} aria-hidden /><span>{PRIVATE_LINE}. {sealed} {NEVER_HERE}</span></div>
      {/* (a refusal brings these into view, the strip right above them: what to do about it is in reach) */}
      <div className="secret-buttons" ref={taken ? undefined : said}>
        <Button className="ap-btn" disabled={working} onClick={close}>{busy === "close" ? "Setting aside…" : "Not now"}</Button>
        {/* (off while the taken choices are open, so there's never a second live Save, J2; a replace is the danger look, J3) */}
        <Button kind={replaces ? "danger" : "primary"} className="ap-btn" disabled={!value || working || !!taken} onClick={() => save()}>{main}</Button>
      </div>
      {taken && <div ref={said}><TakenChoices name={taken.name} replaceable={taken.replaceable} frozen={taken.frozen ?? c.frozen} busy={working}
        onRename={(nm) => void save({ rename: nm })} onReplace={() => void save({ replace: true })} /></div>}
    </article>
  );
}

/** Command's Needs you, where every waiting request has its card; `id` scrolls to that one. */

/** The waiting requests, oldest first: all of them, or one agent's (in its chat: the ones raised there or anywhere).
 *  `shown`: the requests whose OS receipt is already in the chat's history (their quiet row here goes). */
export function SecretCards({ profile, session, empty, shown: inHistory }: { profile?: string; session?: string | null; empty?: ReactNode; shown?: ReadonlySet<string> }) {
  const { pendingSecrets } = useData();
  const [, tick] = useState(0);
  for (const [id, x] of settled) if (Date.now() - x.at > KEEP_MS || inHistory?.has(id)) settled.delete(id);
  const mine = (c: SecretCardData) => profile === undefined || (c.profile === profile && (!c.talk || !session || c.talk === session));
  // (a box save's row: only in the chat it was saved in, never under Needs you)
  const own = (x: { c: SecretCardData; box?: boolean }) => !x.box || (profile !== undefined && x.c.profile === profile && x.c.talk === (session ?? null));
  const cards = [...pendingSecrets.filter((c) => !settled.has(c.id)), ...[...settled.values()].filter(own).map((x) => x.c)].filter(mine);
  const keeping = settled.size; // a quiet row goes after KEEP_MS even when nothing else re-renders this
  useEffect(() => { if (!keeping) return; const t = setTimeout(() => tick((n) => n + 1), KEEP_MS); return () => clearTimeout(t); }, [keeping]);
  if (!cards.length) return <>{empty ?? null}</>;
  return <div className="ap-list">{cards.map((c) => <SecretCard key={c.id} c={c} chat={profile} talk={session} />)}</div>;
}

const token = () => Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[b & 63]).join("");

/** The /secret box: hand a key over unasked, to this agent's own settings, one of the OS's services, or the password
 *  manager only, through the same hand-over as the card (filed, then loaded). Its token is made when it opens, so a
 *  retry is the same request. */
export function SecretBox({ profile, agent, talk, initialName, initialValue = "", onClose, onSaved }: {
  profile: string; agent: string; talk: string | null; initialName: string; initialValue?: string; onClose: () => void; onSaved: (r: SecretGiven, told: boolean) => void;
}) {
  const { secrets: info, reloadSecrets } = useData();
  const [tok] = useState(token);
  // opened as /secret SOME_NAME: the agent's own settings; opened bare: nothing chosen until a place is picked (J4)
  const [where, setWhere] = useState(initialName ? "agent" : "");
  const [env, setEnv] = useState(initialName);
  const [saveAs, setSaveAs] = useState(""); // the password manager's name for it: from the setting's name until renamed
  const [value, setValue] = useState(initialValue); // (a key caught on its way into chat: components/KeyGuard.tsx)
  const [show, setShow] = useState(false);
  const [tell, setTell] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [taken, setTaken] = useState<{ name: string; replaceable: boolean } | null>(null);
  const [warn, setWarn] = useState<string | null>(null);
  const [tried, setTried] = useState(false); // after a try that may have done something, the choices above stay as they were
  const [agentVars, setAgentVars] = useState<Set<string> | null>(null);
  const said = useRef<HTMLDivElement>(null);
  useInView(said, problem, taken); // (J7: the box scrolls, and on a phone what was said can sit past its fold)
  useEffect(() => {
    // (names only: whether this agent already has a setting by that name, for the warning)
    api<{ vars: { name: string }[] }>(`/os/api/vault/${encodeURIComponent(profile)}`).then((v) => setAgentVars(new Set(v.vars.map((x) => x.name)))).catch(() => setAgentVars(new Set()));
  }, [profile]);
  const picked = where !== "";
  const place: Place = where === "agent" ? { kind: "agent", env } : where === "file" ? { kind: "none" } : isOsPlace(where.slice(3)) ? { kind: "os", id: where.slice(3) as "finance.square" } : { kind: "none" };
  const name = saveAs || (where === "agent" ? (env ? `${env} for ${agent}` : "") : "");
  const isSet = place.kind === "os" ? !!info?.places.find((p) => p.id === where)?.set : place.kind === "agent" ? !!agentVars?.has(env) : false;
  const replaces = warn ?? (isSet ? replaceSay(place, agent) : null);
  const ready = picked && !!value && (where === "agent" ? env.length >= 2 : name.trim().length >= 3);
  const save = async (opts: { replace?: boolean; rename?: string } = {}) => {
    if (!ready || busy || (taken && !opts.replace && !opts.rename)) return;
    const nm = opts.rename ?? name;
    setBusy(true); setProblem(null);
    try {
      const r = await post<SecretGiven>("/os/api/secrets/give", {
        token: tok, name: nm, place: where === "file" ? "" : where, ...(where === "agent" ? { env } : {}), agent: profile, talk: talk ?? undefined, tell,
        value, ...(opts.replace ? { replace: true } : {}), ...(replaces ? { warned: true } : {}),
      });
      reloadSecrets();
      onSaved(r, tell);
    } catch (e) {
      const data = e instanceof ApiError ? e.data : null;
      if (opts.rename) setSaveAs(nm);
      setTaken(data?.taken === true ? { name: nm, replaceable: data.replaceable !== false } : null);
      if (typeof data?.replaces === "string") setWarn(data.replaces);
      // after anything that may have done something (or a reply that never came), the choices above stay as they were:
      // a retry goes where the first try went (the server refuses anything else, B2)
      if (data?.id || data?.taken || !answered(e)) setTried(true);
      setProblem(problemOf(e, nm));
      reloadSecrets();
    } finally { setBusy(false); }
  };
  const unsure = problem?.tone === "unsure";
  const main = busy ? "Saving…" : unsure ? "Try again" : replaces ? "Replace key" : "Save";
  const heading = where === "agent" ? `Save a Secret for ${agent}` : "Save a Secret";
  return (
    // the OS's dialog (X, Escape, the dark area, a swipe down on a phone; none of them while a save is out), with the
    // secret card's own rail and words
    <Dialog className="secret-box" bodyClassName="secret-box-body" label={heading} busy={busy} onClose={onClose}
      icon={<KeyRound size={15} className="signal-text" />} title={<span className="secret-box-head">{heading}</span>}
      footer={<div className="secret-buttons">
        <Button className="ap-btn" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button kind={replaces ? "danger" : "primary"} className="ap-btn" disabled={!ready || busy || !!taken} onClick={() => save()}>{main}</Button>
      </div>}>
        <div className="secret-private">{PRIVATE_LINE}</div>
        <label className="field secret-field"><span className="label">Where it goes</span>
          <select className="input" value={where} disabled={tried || busy} autoFocus={!picked} data-autofocus={!picked ? "" : undefined} onChange={(e) => { setWhere(e.target.value); setProblem(null); setTaken(null); setWarn(null); setSaveAs(""); }}>
            {!picked && <option value="" disabled>Choose where it goes</option>}
            {info?.places.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            {info?.filer && <option value="file">The password manager only</option>}
            {/* (last, and saying who can read it: the one choice that hands the value to the agent, J4) */}
            <option value="agent">{agent}'s own settings ({agent} can read it)</option>
          </select></label>
        {picked && <>
          <ul className="secret-where">{whereLines({ place, agent, filer: !!info?.filer }).map((l) => <li key={l}>{l}</li>)}</ul>
          {readSay(place, agent) && <div className="secret-read">{readSay(place, agent)}</div>}
          {sealedSay(place, agent) && <div className="secret-sealed">{sealedSay(place, agent)}</div>}
          {replaces && problem?.tone !== "confirm" && <div className="secret-replaces">{replaces}</div>}
        </>}
        <div className="secret-never">{NEVER_HERE}</div>
        {picked && (where === "agent"
          ? <label className="field secret-field"><span className="label">Name {agent} reads it by</span>
              <input className="input code" value={env} maxLength={64} autoFocus={!env} data-autofocus={!env ? "" : undefined} placeholder="WEATHER_KEY" disabled={tried || busy}
                onChange={(e) => { setEnv(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "_")); setWarn(null); }} /></label>
          : <label className="field secret-field"><span className="label">Save as</span>
              <input className="input" value={saveAs} maxLength={80} autoFocus data-autofocus="" placeholder="Square production token" disabled={tried || busy}
                onChange={(e) => setSaveAs(e.target.value)} /></label>)}
        <div className="field secret-field"><span className="label">Value</span>
          <ValueBox value={value} onChange={(v) => { setValue(v); if (problem?.refused) setProblem(null); }} show={show} onShow={() => setShow(!show)} bad={!!problem?.refused} sent={busy}
            label="The value" autoFocus={where === "agent" && !!env} onEnter={() => void save()} onLineBreak={() => setProblem({ text: ONE_LINE(place, agent), refused: true })} /></div>
        {(problem || taken) && <div className="secret-said" ref={said}>
          {problem && <Strip p={problem} />}
          {taken && <TakenChoices name={taken.name} replaceable={taken.replaceable} frozen={false} busy={busy}
            onRename={(nm) => void save({ rename: nm })} onReplace={() => void save({ replace: true })} />}
        </div>}
        <label className="secret-tell"><input type="checkbox" checked={tell} onChange={(e) => setTell(e.target.checked)} /> Tell {agent} it was saved (name only)</label>
    </Dialog>
  );
}
