// Links, the part a person touches: the box to add or change a cell's link (an address, an email, or a place in this
// workbook such as Sheet2!A1; the words to show; a tip). How links are kept and saved is in links.ts.
import { useState } from "react";
import { readAddress, safeUrl, type Link } from "./links.ts";
import { Pop } from "./parts";

export function LinkEditor({ at, where, link, text, onSave, onRemove, onClose }: {
  at: { x: number; y: number }; where: string; link?: Link; text: string;
  onSave: (link: Omit<Link, "at">, text?: string) => string | null; onRemove: () => void; onClose: () => void;
}) {
  const [addr, setAddr] = useState(link?.url ?? link?.loc ?? ""), [shown, setShown] = useState(text), [tip, setTip] = useState(link?.tip ?? "");
  const [err, setErr] = useState<string | null>(null);
  const save = () => {
    const a = readAddress(addr);
    if (!a) { setErr("Type a web address, an email or a place in this workbook (Sheet2!A1)."); return; }
    if (a.url && !safeUrl(a.url)) { setErr("Only web (https) and email links can be added here."); return; }
    const bad = onSave({ ...(link?.a ? { a: link.a } : {}), ...a, ...(tip.trim() ? { tip: tip.trim() } : {}) }, shown !== text ? shown : undefined);
    if (bad) setErr(bad); else onClose();
  };
  return (
    <Pop at={at} onClose={onClose} label="Link">
      <div className="sh-note-ed">
        <div className="label sh-pop-title">{link ? "Edit link" : "Link"} · {where}</div>
        <label className="sh-cf-field"><span className="dim">Address</span>
          <input className="input sm" autoFocus value={addr} placeholder="https://… , name@example.com or Sheet2!A1" spellCheck={false} onChange={(e) => { setAddr(e.target.value); setErr(null); }} onKeyDown={(e) => { if (e.key === "Enter") save(); }} />
        </label>
        <label className="sh-cf-field"><span className="dim">Text to show</span>
          <input className="input sm" value={shown} placeholder="The address" onChange={(e) => setShown(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") save(); }} />
        </label>
        <label className="sh-cf-field"><span className="dim">Tip (shown when the mouse rests on it)</span>
          <input className="input sm" value={tip} onChange={(e) => setTip(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") save(); }} />
        </label>
        {err && <div className="sh-cf-err">{err}</div>}
        <div className="sh-pop-row">
          {link && <button className="btn sm" onClick={() => { onRemove(); onClose(); }}>Remove link</button>}
          <span className="grow" />
          <button className="btn sm ghost" onClick={onClose}>Cancel</button>
          <button className="btn sm primary" onClick={save}>{link ? "Save" : "Add link"}</button>
        </div>
      </div>
    </Pop>
  );
}
