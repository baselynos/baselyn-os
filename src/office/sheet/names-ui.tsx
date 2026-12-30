// The Name Manager: every name in the workbook (what it refers to, where it's seen), and a form to add, change or
// delete one. What names are and how they're worked out lives in names.ts and engine.ts.
import { useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import type { Book, Name } from "./model.ts";
import { formulaProblem } from "./formula.ts";
import { evaluate } from "./engine.ts";
import { nameProblem, nameTarget, shownName, visibleNames } from "./names.ts";
import { Pop } from "./parts";
import { confirmBox } from "../../components/Dialog";
import { IconButton } from "../../components/ui";

export function NameManager({ book, si, at, here, onSave, onDelete, onGo, onClose }: {
  book: Book; si: number; at: { x: number; y: number }; here: string; // `here`: the selection as an absolute reference, for a new name
  onSave: (old: Name | null, next: Name) => void; onDelete: (n: Name) => void; onGo: (n: Name) => void; onClose: () => void;
}) {
  const list = visibleNames(book).slice().sort((a, b) => shownName(a).localeCompare(shownName(b)));
  const [edit, setEdit] = useState<Name | "new" | null>(list.length ? null : "new");
  const [name, setName] = useState("");
  const [ref, setRef] = useState(`=${here}`);
  const [scope, setScope] = useState<string>("book");
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const open = (n: Name | "new") => {
    setEdit(n); setErr(null);
    if (n === "new") { setName(""); setRef(`=${here}`); setScope("book"); setNote(""); return; }
    setName(shownName(n)); setRef(`=${n.ref}`); setScope(n.sid === undefined ? "book" : String(n.sid)); setNote(n.a?.comment ?? "");
  };
  const save = () => {
    const old = edit === "new" ? null : edit, sid = scope === "book" ? undefined : Number(scope);
    // Excel's own names (Print_Area…) keep their real name; any other name follows the naming rules
    const builtIn = !!old && /^_xlnm\./i.test(old.name) && name.trim() === shownName(old), real = builtIn ? old!.name : name.trim();
    const bad = builtIn ? null : nameProblem(book, real, sid, old ?? undefined);
    if (bad) { setErr(bad); return; }
    const f = ref.trim().replace(/^=/, "");
    if (!f) { setErr("Type what the name refers to, like =Sheet1!$A$1:$A$10 or =0.08."); return; }
    const fp = formulaProblem(f);
    if (fp) { setErr(fp); return; }
    const { comment: _c, ...rest } = old?.a ?? {};
    onSave(old, { name: real, ref: f, ...(sid !== undefined ? { sid } : {}), ...(old?.hidden ? { hidden: 1 as const } : {}), ...(note || Object.keys(rest).length ? { a: { ...rest, ...(note ? { comment: note } : {}) } } : {}) });
    setEdit(null);
  };
  // a range says how big it is; a value or a formula, what it comes to
  const value = (n: Name) => {
    const t = nameTarget(book, n);
    if (t) { const k = (t.rect.r2 - t.rect.r1 + 1) * (t.rect.c2 - t.rect.c1 + 1); return k === 1 ? "1 cell" : `${k.toLocaleString("en-US")} cells`; }
    const v = evaluate(book, Math.max(0, book.sheets.findIndex((s) => s.id === n.sid)), n.name);
    return v === null ? "" : String(v);
  };
  return (
    <Pop at={at} onClose={onClose} label="Names" wide>
      <div className="sh-cf sh-cf-list">
        <div className="sh-pop-row"><b className="grow">Names in this workbook</b><button className="btn sm" onClick={() => open("new")}>New name</button></div>
        <div className="sh-cf-rows">
          {list.map((n) => (
            <div key={`${n.name}:${n.sid ?? ""}`} className={`sh-cf-row${edit === n ? " on" : ""}`}>
              <button className="sh-name-go grow ellipsis" title="Go there" onClick={() => onGo(n)}><b>{shownName(n)}</b></button>
              <span className="mono dim ellipsis sh-name-ref" title={`=${n.ref}`}>={n.ref}</span>
              <span className="dim sh-name-scope">{n.sid === undefined ? "Workbook" : book.sheets.find((s) => s.id === n.sid)?.name ?? "?"}</span>
              <span className="mono sh-name-val ellipsis" title={value(n)}>{value(n)}</span>
              <IconButton label={`Edit ${shownName(n)}`} title="Edit" onClick={() => open(n)} icon={<Pencil size={13} />} />
              <IconButton label={`Delete ${shownName(n)}`} title="Delete" onClick={async () => { if (await confirmBox({ title: `Delete the name “${shownName(n)}”?`, body: "Formulas that use it will show #NAME?.", yes: "Delete", danger: true })) onDelete(n); }} icon={<Trash2 size={13} />} />
            </div>
          ))}
          {!list.length && <div className="dim sh-more">No names yet. A name stands for cells (or a value) in formulas: =SUM(Sales) instead of =SUM(B2:B90).</div>}
        </div>
        {edit && <div className="sh-dv-part">
          <b>{edit === "new" ? "New name" : `Edit ${shownName(edit)}`}</b>
          <label className="sh-cf-field"><span className="dim">Name</span><input className="input sm" value={name} onChange={(e) => setName(e.target.value)} autoFocus spellCheck={false} placeholder="Sales" /></label>
          <label className="sh-cf-field"><span className="dim">Refers to</span><div className="sh-pop-row"><input className="input sm mono grow" value={ref} onChange={(e) => setRef(e.target.value)} spellCheck={false} /><button className="btn sm" title="Point the name at the cells picked in the sheet" onClick={() => setRef(`=${here}`)}>Use the selection</button></div></label>
          <label className="sh-cf-field"><span className="dim">Seen from</span>
            <select className="select sm" value={scope} onChange={(e) => setScope(e.target.value)}><option value="book">The whole workbook</option>{book.sheets.map((s) => <option key={s.id} value={String(s.id)}>Only the sheet {s.name}</option>)}</select>
          </label>
          <label className="sh-cf-field"><span className="dim">Comment (optional)</span><input className="input sm" value={note} onChange={(e) => setNote(e.target.value)} maxLength={255} /></label>
          {err && <div className="sh-cf-err" role="alert">{err}</div>}
          <div className="sh-pop-row"><button className="btn sm primary" onClick={save}>{edit === "new" ? "Add name" : "Save"}</button><span className="grow" /><button className="btn sm ghost" onClick={() => setEdit(null)}>Cancel</button></div>
        </div>}
        {err && !edit && <div className="sh-cf-err" role="alert">{err}</div>}
        <div className="sh-pop-row"><span className="dim grow">{si >= 0 ? "Pick a name to go to its cells." : ""}</span><button className="btn sm ghost" onClick={onClose}>Close</button></div>
      </div>
    </Pop>
  );
}
