// Join Codes: the line is invite only, and this is where its host lets somebody in (server/message-joining.ts). One code,
// one person, once. Shown only to an owner the line calls its host (`network.lineHost`).
import { useEffect, useState } from "react";
import { Dialog } from "../components/Dialog";
import { Button, copyText, Field, Loading } from "../components/ui";
import { api, del, post } from "../lib/api";
import { PRODUCT } from "../lib/instance";
import type { JoinCode } from "../lib/messages";
import { said } from "../lib/messages-data";
import { toast, useStore } from "../lib/store";

const AT = "/os/api/messages/network/codes";
type Answer = { codes: JoinCode[]; code?: string; ref?: string }; // `code` and its `ref`: right after it was made
const day = (at: number) => new Date(at).toLocaleDateString(undefined, { month: "long", day: "numeric" });

export function JoinCodes({ onClose }: { onClose: () => void }) {
  const { d } = useStore();
  const [codes, setCodes] = useState<JoinCode[]>();
  const [made, setMade] = useState<JoinCode & { code: string }>();
  const [who, setWho] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ask = async (run: () => Promise<Answer>, otherwise: string) => {
    setBusy(true); setError("");
    try {
      const r = await run();
      setCodes(r.codes);
      return r;
    } catch (e) { setError(said(e, otherwise)); }
    finally { setBusy(false); }
  };
  // (loading the list locks nothing: a name can be typed meanwhile)
  useEffect(() => { api<Answer>(AT).then((r) => setCodes((had) => had ?? r.codes), (e) => setError(said(e, "Couldn’t load the codes. Close this and try again."))); }, []);
  const make = async () => {
    const r = await ask(() => post<Answer>(AT, { who: who.trim() }), "Couldn’t make a code. Try again in a moment."), mine = r?.codes.find((c) => c.ref === r.ref);
    if (!r?.code || !mine) return;
    setMade({ ...mine, code: r.code });
    setWho("");
  };
  const cancel = async (c: JoinCode) => {
    // (one that's still on screen goes with it: nobody should send a code that lets nobody in)
    if (await ask(() => del<Answer>(`${AT}/${encodeURIComponent(c.ref)}`), "Couldn’t cancel that code. Try again in a moment.")) setMade((m) => m?.ref === c.ref ? undefined : m);
  };
  const copy = async (text: string) => { const ok = await copyText(text); toast(d, ok ? "Copied." : "Couldn’t copy. Select the code and copy it.", !ok); };
  return <Dialog title="Join Codes" busy={busy} onClose={onClose}>
    <div className="msg-stack">
      <p className="msg-p">The line is invite only. Each code lets in one person, once, within two weeks.</p>
      {made ? <div className="msg-join">
        <output className="msg-join-code" aria-label="The new join code">{made.code}</output>
        <p className="msg-p">Send it to {made.who || "them"} now. For safety it isn’t shown again.</p>
        <div className="msg-actions">
          <Button size="lg" kind="primary" onClick={() => void copy(made.code)}>Copy code</Button>
          <Button size="lg" onClick={() => void copy(`Your join code for Messages in ${PRODUCT}: ${made.code}\n\nOpen Messages, then Message Privacy. Turn on “Use online Messages”, pick a username and save. It asks for this code. It works once, until ${day(made.expires)}.`)}>Copy with steps</Button>
          <Button size="lg" kind="ghost" onClick={() => setMade(undefined)}>Make another</Button>
        </div>
      </div> : <form className="msg-join-new" onSubmit={(e) => { e.preventDefault(); if (!busy) void make(); }}>
        <Field label="Who is it for?"><input className="input" autoComplete="off" maxLength={60} placeholder="A name, so you know whose is whose" value={who} disabled={busy} onChange={(e) => setWho(e.target.value)} /></Field>
        <Button type="submit" size="lg" kind="primary" disabled={busy || !who.trim()}>Make a code</Button>
      </form>}
      {!codes && !error && <Loading label="Loading codes…" />}
      {!!codes?.length && <div>{codes.map((c) => <div className="list-row flush" key={c.ref}>
        <span className="list-row-main"><span className="list-row-title">{c.who || "No name"}</span>
          <span className="list-row-meta">{c.used ? `Joined ${day(c.used)}` : `Not used yet. Good until ${day(c.expires)}`}</span></span>
        {!c.used && <Button size="lg" kind="ghost" disabled={busy} aria-label={`Cancel the code for ${c.who || "no name"}`} onClick={() => void cancel(c)}>Cancel</Button>}
      </div>)}</div>}
      {error && <p role="alert" className="msg-field-bad">{error}</p>}
    </div>
  </Dialog>;
}
