// Changing a line of the page's own text: the dialog that opens when the Edit text tool clicks a line. It says plainly
// whether the new words keep the line's own font or are retyped in the closest standard one (textedit.ts decides).
import { useEffect, useId, useState } from "react";
import { Loader2, TextCursorInput } from "lucide-react";
import type { TextLine } from "./textedit.ts";
import { Button } from "../../components/ui";
import { Dialog } from "../../components/Dialog";

export function EditLineDialog({ line, start, check, onSave, onClose }: { line: TextLine; start: string; check: (text: string) => Promise<boolean>; onSave: (text: string, reuse: boolean) => void; onClose: () => void }) {
  const [text, setText] = useState(start), [reuse, setReuse] = useState<boolean | null>(null);
  const form = useId();
  useEffect(() => { let live = true; setReuse(null); const t = setTimeout(() => { check(text).then((r) => live && setReuse(r), () => live && setReuse(false)); }, 250); return () => { live = false; clearTimeout(t); }; }, [text]);
  const name = line.base.replace(/^[A-Z]{6}\+/, "") || "its font", std = `${line.font}${line.bold ? " Bold" : ""}${line.italic ? (line.font === "Times" ? " Italic" : " Oblique") : ""}`;
  return (
    <Dialog title="Change This Line" icon={<TextCursorInput size={14} aria-hidden />} onClose={onClose} keepOnOutside={text !== start}
      footer={<><span className="grow" /><Button kind="ghost" onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" form={form} disabled={reuse === null}>Change it</Button></>}>
      <form id={form} className="pdf-form" onSubmit={(e) => { e.preventDefault(); if (reuse !== null) onSave(text, reuse); }}>
          <p className="dim pdf-note">Was: <span className="mono">{line.text}</span></p>
          <label><span className="label">New words</span><input className="input" value={text} onChange={(e) => setText(e.target.value)} data-autofocus /></label>
          <p className="pdf-note" role="status">
            {reuse === null ? <><Loader2 size={12} className="spin" /> Checking the font…</>
              : reuse ? `Kept in the line's own font (${name}), ${Math.round(line.size * 10) / 10} pt.`
              : `${line.inForm ? "This line sits inside a reusable block of the page" : !(line.embedded || line.standard) ? `Its font (${name}) isn't in the file` : `Its font (${name}) doesn't have all of these letters in this file`}, so the line is retyped in ${std}, the closest standard font, at ${Math.round(line.size * 10) / 10} pt in the same colour.`}
          </p>
          <p className="dim pdf-note">The old words are taken out of the page when the file saves, not covered over. Leave it empty to take the line out.</p>
      </form>
    </Dialog>
  );
}
