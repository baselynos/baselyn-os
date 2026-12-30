// Save a copy with a password (gap list #6): a new copy of what's on screen, protected with AES-256 (the Standard
// security handler's revision 6, ISO 32000-2 §7.6.4; ops.ts protectCopy): an open password, a permissions password
// and what the copy may be used for. The open file is never changed; a signed PDF is refused (a protected copy is
// written whole, which breaks its signatures), with an unsigned copy offered instead. A password with an accented letter
// written as one character (ä, é, ö) is refused unless "use it anyway" is ticked: Apple's Preview doesn't open such a
// copy (model.ts composedLetters), so nobody makes one they can't open on their own Mac without knowing. Nothing typed
// here is kept: the passwords live in this dialog's state only, and go to the worker with the copy.
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { stemOf } from "../../lib/office";
import { runOps } from "./run.ts";
import { composedLetters, passwordChanged, preparePassword } from "./model.ts";
import type { CopyRights } from "./ops.ts";
import type { Saver } from "../file";

import { Dialog } from "../../components/Dialog";
import { Button, PasswordInput } from "../../components/ui";

const SAME = "The two don't match.";
/** (Gate review) Whether this page can encrypt: WebCrypto's subtle is there only in a secure context (https, or this
 *  machine itself). On the plain http address nothing is attempted, and the dialog says where to go instead. */
export const canProtect = () => typeof window === "undefined" || !!window.isSecureContext;
/** The OS's own https address, from its config (the first domain it answers on), or null when it has none. */
function useSecureUrl(): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { let live = true; fetch("/os/api/config", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)).then((c) => { if (live && typeof c?.httpsUrl === "string" && /^https:\/\//.test(c.httpsUrl)) setUrl(c.httpsUrl); }, () => {}); return () => { live = false; }; }, []);
  return url;
}
export function ProtectDialog({ name, where, signed, current, saver, onUnsigned, onClose, toast }: {
  name: string; where: string; signed: boolean; current: () => Promise<{ bytes: Uint8Array; password?: string }>; saver: Saver;
  onUnsigned: () => void; onClose: () => void; toast: (msg: string, bad?: boolean) => void;
}) {
  const [open, setOpen] = useState(""), [open2, setOpen2] = useState(""), [owner, setOwner] = useState(""), [owner2, setOwner2] = useState("");
  const [rights, setRights] = useState<CopyRights>({ print: "high", copy: true, edit: true, comment: true, fill: true, assemble: true });
  const [anyway, setAnyway] = useState(false), [busy, setBusy] = useState(""), [done, setDone] = useState<string | null>(null);
  const secure = canProtect(), secureUrl = useSecureUrl();
  const restricted = rights.print !== "high" || !rights.copy || !rights.edit || !rights.comment || !rights.fill || !rights.assemble;
  const unusable = (() => { for (const [p, what] of [[open, "open password"], ...(restricted ? [[owner, "permissions password"]] : [])] as [string, string][]) { if (!p) continue; try { preparePassword(p, what); } catch (e: any) { return String(e?.message ?? e).replace(/ Nothing was saved\.$/, ""); } } return null; })();
  const problem = !open && !restricted ? "Give it an open password, or turn off something it may be used for: as it is, it wouldn't be protected at all."
    : open !== open2 ? `Open password: ${SAME}` : restricted && owner !== owner2 ? `Permissions password: ${SAME}`
    : restricted && owner && owner === open ? "The permissions password has to differ from the open password, or anyone who opens it could lift the restrictions."
    : unusable ?? "";
  // (Codex's review of #6) a password the PDF standard's preparation changes (Ｐａｓｓ is Pass; other spaces, joiners)
  // opens the copy only spelt as prepared, and Chrome and Apple's Preview take it as typed; an accented letter written
  // as one character Preview doesn't take either. Both refused unless "use it anyway" is ticked
  const changed = [open, ...(restricted ? [owner] : [])].some((p) => p && passwordChanged(p) === true), accented = [open, ...(restricted ? [owner] : [])].some((p) => p && composedLetters(p));
  const blocked = !!problem || (changed && !anyway);
  const set = (k: keyof CopyRights) => (e: React.ChangeEvent<HTMLInputElement>) => setRights((r) => ({ ...r, [k]: e.target.checked }));
  const go = async () => {
    setBusy("Protecting the copy…");
    try {
      const c = await current();
      const bytes = await runOps("protectCopy", c.bytes, null, { password: c.password, open, ...(restricted && owner ? { owner } : {}), rights });
      const m = await saver.exportFile(`${stemOf(name).replace(/ \(protected\)( \d+)?$/, "")} (protected).pdf`, bytes, { quiet: true });
      setOpen(""); setOpen2(""); setOwner(""); setOwner2(""); // (nothing typed stays on screen)
      setDone(`Saved as ${m?.name ?? "a download"}${m ? ` in ${m.where}` : ""}, protected with AES-256. ${open ? "It asks for its open password when it's opened." : "It opens without a password."}${restricted ? ` What it may be used for is limited${owner ? " until its permissions password is given" : ", and with no permissions password nobody can lift that, you included"}.` : ""} ${name} isn't changed.${open || owner ? " Keep the password somewhere safe: without it, nobody can get it back." : ""}`);
    } catch (e: any) { toast(e?.message ?? String(e), true); }
    finally { setBusy(""); }
  };
  // (each one its own Show: PasswordInput; "new-password", so the browser never fills a saved one in)
  const pw = (label: string, value: string, onChange: (v: string) => void, hint?: string) => (
    <label><span className="label">{label}</span>
      <PasswordInput label={label} autoComplete="new-password" value={value} onChange={onChange} placeholder={hint} /></label>
  );
  return (
    <Dialog title="Save a Copy with a Password" label="Save a copy with a password" onClose={onClose} busy={!!busy} className="pdf-modal" bodyClassName="pdf-form" footer={<>{busy && <span className="pdf-busy mono dim" role="status"><Loader2 size={12} className="spin" /> {busy}</span>}<span className="grow" />
          {!secure ? <Button kind="primary" onClick={onClose}>Close</Button>
            : signed ? <><Button kind="ghost" onClick={onClose}>Cancel</Button><Button kind="primary" onClick={() => { onClose(); onUnsigned(); }}>Make an unsigned copy</Button></>
            : done ? <Button kind="primary" onClick={onClose}>Done</Button>
            : <><Button kind="ghost" onClick={onClose} disabled={!!busy}>Cancel</Button><Button kind="primary" disabled={!!busy || blocked} onClick={go}>Save the protected copy</Button></>}
        </>}>
          {!secure ? <>
            <p role="alert">Password protection needs the secure address{secureUrl ? <> (<a href={secureUrl} target="_blank" rel="noreferrer">{secureUrl.replace(/\/$/, "")}</a>)</> : " (the OS's https:// address)"}. On this plain http one the browser won't encrypt, so nothing was attempted.</p>
            <p className="dim pdf-note">Open the OS there and save the copy from that page. {name} isn't changed.</p>
          </> : signed ? <>
            <p>This PDF is digitally signed. A password-protected copy is written whole, which would break its signatures, so it isn't made from this file.</p>
            <p className="dim pdf-note">You can make an unsigned copy of it, as it is on screen now, and protect that one. This file and its signatures stay as they are.</p>
          </> : done ? <p role="status">{done}</p> : <>
            <p className="dim pdf-note">A new copy of what's on screen, protected with AES-256. {name} isn't changed.</p>
            {pw("Open password", open, setOpen, "Leave empty to open without one")}
            {pw("Open password again", open2, setOpen2)}
            <div className="pdf-with" role="group" aria-label="What the copy may be used for"><span className="label">What the copy may be used for</span>
              <label>Printing <select className="select" value={rights.print} onChange={(e) => setRights((r) => ({ ...r, print: e.target.value as CopyRights["print"] }))}><option value="high">Allowed</option><option value="low">Low quality only</option><option value="none">Not allowed</option></select></label>
              <label><input type="checkbox" checked={rights.copy} onChange={set("copy")} /> Copying its words and pictures</label>
              <label><input type="checkbox" checked={rights.edit} onChange={set("edit")} /> Changing it</label>
              <label><input type="checkbox" checked={rights.comment} onChange={set("comment")} /> Comments (and filling in its form)</label>
              <label><input type="checkbox" checked={rights.fill || rights.comment} disabled={rights.comment} onChange={set("fill")} /> Filling in its form{rights.comment ? " (comments include it)" : ""}</label>
              <label><input type="checkbox" checked={rights.assemble} onChange={set("assemble")} /> Adding, deleting and moving pages</label>
            </div>
            {restricted && <>
              {pw("Permissions password", owner, setOwner, "Lifts the limits above")}
              {pw("Permissions password again", owner2, setOwner2)}
              <p className="dim pdf-note">{owner ? "Whoever has it can lift the limits." : "With none, nobody can lift the limits, you included."} Most readers keep to these limits; not every one does, so they aren't a lock the way the open password is.</p>
            </>}
            {changed && <>
              <p className="pdf-note" role="alert">{accented
                ? "A password has a letter with an accent in it (ä, é, ö…). The copy would be written as the PDF standard says, but Apple's Preview, on a Mac or an iPhone, can't open it with that password, and other readers may not either."
                : "A password has characters the PDF standard changes before it's used (wide letters like Ｐａｓｓ become Pass; other spaces become plain ones; joining marks go). The copy would open only with it spelt the standard's way, and Chrome and Apple's Preview take it as typed, so they wouldn't open it."} Plain letters, digits and punctuation open everywhere.</p>
              <div className="pdf-with"><label><input type="checkbox" checked={anyway} onChange={(e) => setAnyway(e.target.checked)} /> Use it anyway: some readers may not open the copy</label></div>
            </>}
            {problem && (open || open2 || owner || owner2 || restricted) && <p className="pdf-note" role="alert">{problem}</p>}
          </>}
        </Dialog>
  );
}
