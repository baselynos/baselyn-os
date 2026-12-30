// Office home (the "office" view): start something new, or pick up a recent file. The editors open in their own tabs.
import { useCallback, useEffect, useRef, useState } from "react";
import { FileSpreadsheet, FileText, Plus, Presentation, Upload, X } from "lucide-react";
import { useStore, toast } from "../lib/store";
import { useScope } from "../lib/projects";
import { del } from "../lib/api";
import { ago, bytes } from "../lib/format";
import { DEMO_BLOCKED, isDemo } from "../lib/demo-mode";
import { Empty, EmptyLine, IconButton, Loading, Menu, PageHead, Sec } from "../components/ui";
import { openMenu } from "../components/ContextMenu";
import { SideTop } from "../components/SideSection";
import { KIND_LABEL, OFFICE_EXT, officeKind, officeOn, type OfficeFolder, type OfficeRecent } from "../lib/office";
import { createFile } from "./file";
import { KIND_ICON, useOfficeRecent } from "./recent";
import { newOfficeFile, officeFolders, officeRecent, openOffice, type NewKind } from "./open";
import "./office.css";

const NEW: { kind: NewKind; label: string; hint: string; icon: typeof FileText }[] = [
  { kind: "doc", label: "Document", hint: "Essays, letters and reports. A Word file; PDF too.", icon: FileText },
  { kind: "sheet", label: "Spreadsheet", hint: "Budgets and tables with formulas. An Excel file.", icon: FileSpreadsheet },
  { kind: "deck", label: "Presentation", hint: "Slides you can present here. PowerPoint and PDF too.", icon: Presentation },
];
/** Off the list of recent files; the file itself stays where it is. */
const forget = (d: (a: any) => void, r: OfficeRecent, reload: () => void) =>
  del(`/os/api/office/recent?loc=${encodeURIComponent(r.loc)}`).then(reload, (e: any) => toast(d, e.message, true));
const FORGET = "Take it off this list (the file stays)";


function useFolders() {
  const scope = useScope();
  const [f, setF] = useState<{ default: OfficeFolder | null; folders: OfficeFolder[] } | null>(null);
  useEffect(() => { officeFolders(scope && !scope.demo ? scope.id : null).then(setF).catch(() => setF({ default: null, folders: [] })); }, [scope?.id]);
  return f;
}

export function OfficeSide() {
  const { s, d } = useStore();
  const { rows, reload } = useOfficeRecent();
  const folders = useFolders();
  if (!officeOn()) return <div className="row dim">Office is turned off on this install.</div>;
  return (
    <>
      <SideTop help={s.demo ? "Your recent files. These are samples: edits stay on screen, nothing is saved." : `Your recent files. New ones go to ${folders?.default?.label ?? "the Library"}. Any Word, Excel, PowerPoint or PDF file in Files, the Library or a project opens here too.`}>
        <Menu label="New file" icon={<Plus size={14} />} align="end" items={NEW.map((n) => ({ label: `New ${n.label.toLowerCase()}`, onClick: () => { void newOfficeFile(d, n.kind, folders?.default?.loc ?? null, folders?.default?.label); } }))} />
      </SideTop>
      {(rows ?? []).map((r) => { const Icon = KIND_ICON[r.kind], open = () => openOffice(d, r.loc, r.name); return (
        <button key={r.loc} className={`row ${s.active === `office:${r.loc}` ? "selected" : ""}`} title={`${r.name}, in ${r.where}`} data-ctx="" onClick={open}
          onContextMenu={(e) => openMenu(e, [{ label: "Open", onClick: open }, { label: FORGET, onClick: () => { void forget(d, r, reload); } }], r.name)}>
          <Icon size={14} /> <span className="ellipsis">{r.name}</span>
        </button>
      ); })}
    </>
  );
}

export function OfficeMain() {
  const { d } = useStore();
  const { rows, reload } = useOfficeRecent();
  const folders = useFolders();
  const [dest, setDest] = useState<string>("");
  const input = useRef<HTMLInputElement>(null);
  if (!officeOn()) return <Empty title="Office is off">Office is turned off on this install.</Empty>;
  const target = folders?.folders.find((f) => f.loc === dest) ?? folders?.default ?? null;
  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    if (isDemo()) return toast(d, DEMO_BLOCKED);
    if (!target) return toast(d, "There's nowhere to put it: the Library isn't reachable.", true);
    for (const f of [...files]) {
      if (!officeKind(f.name)) { toast(d, `${f.name}: Office opens ${Object.keys(OFFICE_EXT).map((e) => `.${e}`).join(", ")}`, true); continue; }
      try { const m = await createFile(target.loc, f.name, f); openOffice(d, m.loc, m.name); } catch (e: any) { toast(d, `${f.name}: ${e.message}`, true); }
    }
    reload();
  };
  return (
    <div className="page of-home">
      <PageHead title="Office"
        help="Write, calculate, present and sign without leaving the OS. Everything is an ordinary file in your folders, so it opens in Word, Excel and PowerPoint too."
        actions={target ? <label className="of-home-where">New files go to{" "}
          {folders && folders.folders.length > 1 ? (
            <select className="select sm" value={target.loc} onChange={(e) => setDest(e.target.value)} aria-label="Where new files are saved">
              {folders.folders.map((f) => <option key={f.loc} value={f.loc}>{f.label}</option>)}
            </select>
          ) : <b>{target.label}</b>}
        </label> : undefined} />
      <div className="of-new">
        {NEW.map((n) => (
          <button key={n.kind} className="of-new-tile" onClick={() => newOfficeFile(d, n.kind, target?.loc ?? null, target?.label)}>
            <n.icon size={26} strokeWidth={1.6} />
            <b>New {n.label.toLowerCase()}</b>
            <span className="help">{n.hint}</span>
          </button>
        ))}
        <button className="of-new-tile" onClick={() => input.current?.click()}>
          <Upload size={26} strokeWidth={1.6} />
          <b>Open from this device</b>
          <span className="help">Word, Excel, PowerPoint, PDF, CSV, Markdown or text. A copy goes to {target?.label ?? "the Library"}; the one on this device stays as it is.</span>
        </button>
        <input ref={input} type="file" hidden multiple accept={Object.keys(OFFICE_EXT).map((e) => `.${e}`).join(",")} onChange={(e) => { upload(e.target.files); e.target.value = ""; }} />
      </div>
      {!rows ? <Loading /> : !rows.length ? <EmptyLine>Files you open here are listed here. Start one above, or open one from Files, the Library or a project.</EmptyLine> : (
        <div className="side-twin">
          <Sec label="Recent" />
          <div className="panel">
            {rows.map((r) => { const Icon = KIND_ICON[r.kind]; return (
              <div key={r.loc} className="list-row of-recent">
                <Icon size={16} className="muted" aria-hidden />
                <button type="button" className="list-row-main" onClick={() => openOffice(d, r.loc, r.name)} title={`${KIND_LABEL[r.kind]}, ${bytes(r.size)}`}>
                  <span className="list-row-title ellipsis">{r.name}</span>
                  <span className="list-row-meta ellipsis">{r.where}</span>
                </button>
                <span className="list-row-meta">{ago(r.at)}</span>
                <span className="row-acts"><IconButton label={FORGET} icon={<X size={14} />} onClick={() => { void forget(d, r, reload); }} /></span>
              </div>
            ); })}
          </div>
        </div>
      )}
    </div>
  );
}
