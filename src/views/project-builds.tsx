// Shelf → Builds (server/project-builds.ts, src/lib/project-builds.ts): a project's app builds, one card per platform.
// Android builds are logged .apk files in the project's Builds folder (a version and release notes); iPhone builds are
// TestFlight links. The newest logged build of each is on top with a QR code to scan from this screen; older ones fold
// under it. An .apk put in Builds that nobody logged yet waits in its own "New in Builds folder" list and never takes
// Latest, so the OS and the share page agree on the latest build. Nothing is on the share link until the owner turns
// "Share on link" on for that build.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, Download, ExternalLink, Lock, Plus, TriangleAlert, Upload, X } from "lucide-react";
import { toast, useStore } from "../lib/store";
import { api, del, patch, post } from "../lib/api";
import { Button, copyText, Field, FoldButton, IconButton, Loading, Menu, Seg, Switch } from "../components/ui";
import { openMenu, type MenuItem } from "../components/ContextMenu";
import { useConfirm } from "../components/Dialog";
import type { BwProject } from "../lib/projects";
import {
  APK_UPLOAD_MAX, BUILD_GLYPH, BUILD_LABEL_MAX, BUILD_NOTES_MAX, BUILD_PLATFORMS, INSTALL_HINT, PLATFORM_LABEL, buildSize, byPlatform, shortPrint, testflightUrl,
  type BuildPlatform, type BuildsAnswer, type BuildView,
} from "../lib/project-builds";
import { qrPath } from "../lib/qr-svg";
import type { ShelfBar } from "./project-shelf";
import "./project-builds.css";

type D = (a: any) => void;
type FormStart = Partial<BuildView> & { platform: BuildPlatform };
const abs = (url: string) => new URL(url, location.origin).href;
/** Who logged it, as a name (an agent's id, "mira", reads "Mira"). */
const who = (by: string) => (by ? by[0].toUpperCase() + by.slice(1) : by);
/** A build's day as people read it ("Dec 11, 2026"): its YYYY-MM-DD, never shifted by a time zone. */
const dayText = (date: string) => {
  const at = new Date(`${date}T12:00:00Z`);
  return Number.isNaN(at.getTime()) ? date : at.toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
};
const PIN_WORDS = "Visitors download it after signing in with the collaborator PIN.";

/** A QR code drawn in the page (no picture service): black on white whatever the theme. */
function QrCode({ text, label, size = 152 }: { text: string; label: string; size?: number }) {
  const q = qrPath(text);
  if (!q) return null;
  return (
    <svg className="bq-svg" width={size} height={size} viewBox={`0 0 ${q.size} ${q.size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={q.size} height={q.size} fill="#ffffff" />
      <path fill="#000000" d={q.d} />
    </svg>
  );
}
/** Each platform's own glyph (the share page draws the same one). */
function Glyph({ platform }: { platform: BuildPlatform }) {
  const { rect, d } = BUILD_GLYPH[platform];
  return (
    <svg viewBox="0 0 32 32" width={18} height={18} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <rect {...rect} />
      <path d={d} />
    </svg>
  );
}

export function BuildsPart({ p, bar }: { p: BwProject; bar: ShelfBar }) {
  const { d } = useStore();
  const [rev, setRev] = useState(0);
  const [data, setData] = useState<BuildsAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<FormStart | null>(null);
  const [upload, setUpload] = useState<null | { name: string; pct: number }>(null);
  const [ref] = useState(p.ref); // the folder this tab was opened on: another that takes the id meanwhile gets nothing
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let on = true;
    api<BuildsAnswer>(`/os/api/projects/${p.id}/builds`).then((x) => { if (on) { setData(x); setError(null); } }, (e) => { if (on) setError(e.message); });
    return () => { on = false; };
  }, [p.id, p.ref, rev]);
  const reload = () => setRev((r) => r + 1);
  const canUpload = data?.uploadSupported !== false;

  const send = (file: File) => {
    if (!/\.apk$/i.test(file.name)) return toast(d, "Choose an Android app file (it ends in .apk).", true);
    if (file.size > APK_UPLOAD_MAX) return toast(d, "Android app files can be up to 1 GB here.", true);
    // XMLHttpRequest, not fetch: a big file shows how far it's got
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/os/api/projects/${p.id}/builds/upload?name=${encodeURIComponent(file.name)}&ref=${encodeURIComponent(ref ?? "")}`);
    xhr.setRequestHeader("content-type", "application/vnd.android.package-archive");
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) setUpload({ name: file.name, pct: Math.round((e.loaded / e.total) * 100) }); };
    xhr.onload = () => {
      setUpload(null);
      let body: any = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* not words to show */ }
      if (xhr.status !== 200) return toast(d, typeof body?.error === "string" && body.error.trim() ? body.error : "The build couldn't be uploaded. Try again.", true);
      toast(d, `Uploaded to Builds as ${body.file}`);
      reload();
      setForm({ platform: "android", file: body.file, found: true });
    };
    xhr.onerror = () => { setUpload(null); toast(d, "The upload stopped. Check the connection and try again.", true); };
    setUpload({ name: file.name, pct: 0 });
    xhr.send(file);
  };

  const groups = data ? byPlatform(data.builds) : [];
  const usableFound = data?.builds.filter((b) => b.found && (b.now?.state === "ok" || b.now?.state === "working")) ?? [];
  return (
    <div className="bq">
      <input ref={picker} type="file" accept=".apk,application/vnd.android.package-archive" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) send(f); }} />
      {bar(<>
        {!form && <Button size="sm" icon={<Plus size={13} />} onClick={() => setForm({ platform: "android" })}>Add build</Button>}
        {canUpload && <Menu label="More" align="end" items={[{ label: "Upload APK", disabled: !!upload, onClick: () => picker.current?.click() }]} />}
      </>)}
      {upload && (
        <div className="panel bq-upload" role="status" aria-live="polite">
          <span className="shelf-name ellipsis">Uploading {upload.name}</span>
          <span className="bq-bar" aria-hidden="true"><span style={{ width: `${upload.pct}%` }} /></span>
          <span className="list-row-meta">{upload.pct}%</span>
        </div>
      )}
      {form && <BuildForm p={p} start={form} found={usableFound} projectRef={ref} onDone={(saved) => { setForm(null); if (saved) reload(); }} />}
      {error && <div className="banner alert shelf-banner">{error}</div>}
      {!data && !error ? <Loading label="Loading the builds…" /> : data && <>
        {data.builds.length > 0 && <p className="shelf-say">Nothing goes on the share link until you turn it on for a build.</p>}
        <div className="bq-grid">
          {BUILD_PLATFORMS.map((platform) => {
            const g = groups.find((x) => x.platform === platform)!;
            return (
              <PlatformCard key={platform} platform={platform} latest={g.latest} older={g.older} found={g.found} data={data} p={p} d={d} projectRef={ref}
                canUpload={canUpload} onChange={reload} onEdit={(b) => setForm(b)} onAdd={() => setForm({ platform })} onUpload={() => picker.current?.click()} />
            );
          })}
        </div>
      </>}
    </div>
  );
}

function PlatformCard({ platform, latest, older, found, data, p, d, projectRef, canUpload, onChange, onEdit, onAdd, onUpload }: {
  platform: BuildPlatform; latest: BuildView | null; older: BuildView[]; found: BuildView[]; data: BuildsAnswer; p: BwProject; d: D; projectRef?: string;
  canUpload: boolean; onChange: () => void; onEdit: (b: FormStart) => void; onAdd: () => void; onUpload: () => void;
}) {
  const [old, setOld] = useState(false);
  return (
    <section className={`panel bq-card ${platform}`} aria-label={`${PLATFORM_LABEL[platform]} builds`}>
      <header className="bq-head">
        <span className="bq-icon" aria-hidden="true"><Glyph platform={platform} /></span>
        <span className="bq-platform">{PLATFORM_LABEL[platform]}</span>
      </header>
      {latest ? <BuildBlock b={latest} data={data} p={p} d={d} projectRef={projectRef} onChange={onChange} onEdit={onEdit} latest />
        : !found.length && (
          <div className="bq-empty">
            {platform === "android"
              ? <><p>Put an Android app file (.apk) in this project’s <b>Builds</b> folder{canUpload ? ", or upload one here" : ""}.</p>{canUpload && <Button size="sm" onClick={onUpload}>Upload APK</Button>}</>
              : <><p>Add the TestFlight link testers open for an iPhone build.</p><Button size="sm" onClick={onAdd}>Add iPhone build</Button></>}
          </div>
        )}
      {found.length > 0 && <FoundList found={found} first={!latest} onEdit={onEdit} />}
      {older.length > 0 && (
        <div className="bq-older">
          <FoldButton quiet open={old} onToggle={setOld} label="Older builds" count={older.length} />
          {old && <div className="bq-older-list">
            {older.map((b) => <BuildBlock key={b.id} b={b} data={data} p={p} d={d} projectRef={projectRef} onChange={onChange} onEdit={onEdit} />)}
          </div>}
        </div>
      )}
    </section>
  );
}

/** .apk files in Builds that nobody logged yet: they wait here (never as Latest) until someone adds their details. */
function FoundList({ found, first, onEdit }: { found: BuildView[]; first: boolean; onEdit: (b: FormStart) => void }) {
  return (
    <div className="bq-new" role="group" aria-label="New in Builds folder">
      <div className="bq-new-head">
        <span className="label">New in Builds folder</span>
        {first && <span className="list-row-meta">Not logged yet</span>}
      </div>
      <p className="muted bq-hint">Add a version and release notes to log one. Only logged builds can go on the share link.</p>
      <ul className="bq-new-list">
        {found.map((b) => {
          const state = b.now?.state;
          const usable = state === "ok" || state === "working";
          return (
            <li key={b.id} className="list-row flush bq-new-row">
              <div className="bq-new-main">
                <span className="bq-new-name">{b.file}</span>
                <span className="bq-meta">{[dayText(b.date), b.now?.size != null ? buildSize(b.now.size) : null].filter(Boolean).join(" · ")}</span>
                {state === "not-apk" && <span className="bq-new-flag">Not a working Android app file</span>}
                {state === "too-big" && <span className="bq-new-flag">Over 1 GB, the most the OS reads</span>}
              </div>
              {usable && (
                <div className="bq-new-actions">
                  <Button size="sm" onClick={() => onEdit({ ...b, platform: "android" })}>Add details</Button>
                  {b.download && <a className="icon-btn" href={b.download} download={b.file ?? undefined} aria-label={`Download ${b.file}`} title="Download"><Download size={14} /></a>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function BuildBlock({ b, data, p, d, projectRef, onChange, onEdit, latest = false }: {
  b: BuildView; data: BuildsAnswer; p: BwProject; d: D; projectRef?: string; onChange: () => void; onEdit: (b: FormStart) => void; latest?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const state = b.now?.state ?? null;
  const print = b.now?.sha256 ?? b.sha256;
  const size = b.now?.size ?? b.size;
  const copy = async (text: string) => { const ok = await copyText(text); toast(d, ok ? "Copied." : "Couldn’t copy. Try again.", !ok); };
  const run = async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try { await work(); if (done) toast(d, done); onChange(); } catch (e: any) { toast(d, e.message, true); }
    setBusy(false);
  };
  const share = async (on: boolean) => {
    // taking a build off the link takes it away from testers: asked first
    if (!on && !(await confirm({ title: `Take “${b.label}” off the share link?`, body: "People with the project’s share link can’t see or install this build any more. You can share it again later.", yes: "Take off link", danger: true }))) return;
    void run(() => patch(`/os/api/projects/${p.id}/builds/${b.id}`, { shared: on, projectRef }), on ? "Shared on the project’s link" : "Taken off the share link");
  };
  const takeOff = async () => {
    if (!(await confirm({ title: `Take “${b.label}” off this list?`, body: `It comes off Builds${b.shared ? " and off the share link, so testers can’t install it from there any more" : ""}.${b.file ? " Its file stays in the Builds folder." : ""}`, yes: "Take off list", danger: true }))) return;
    run(() => del(`/os/api/projects/${p.id}/builds/${b.id}?ref=${encodeURIComponent(projectRef ?? "")}`), "Taken off the list");
  };
  const refresh = () => run(() => patch(`/os/api/projects/${p.id}/builds/${b.id}`, { refresh: true, projectRef }), "Now using the file as it is");
  const qrText = b.link ? abs(b.link.url) : "";
  const linkWords = b.link?.kind === "share" ? "the project’s visitor page" : b.link?.kind === "testflight" ? "TestFlight" : "the OS (signed in)";
  const keeps = b.shared && b.sharedCopy ? " The share link still hands out the copy that was shared." : "";

  const warnings: ReactNode[] = [];
  if (state === "changed") warnings.push(<span key="c">This file in Builds changed since the build was logged.{keeps} <button type="button" className="linkish" disabled={busy} onClick={refresh}>Use the file as it is now</button></span>);
  if (state === "missing") warnings.push(<span key="m">The file isn’t in the Builds folder any more.{keeps}</span>);
  if (state === "not-apk") warnings.push(<span key="n">This file isn’t a working Android app file.</span>);
  if (state === "too-big") warnings.push(<span key="t">This file is over 1 GB, the most the OS reads.</span>);
  if (b.shared && b.platform === "android" && b.sharedCopy === false) warnings.push(<span key="k">The OS doesn’t hold a copy of this build to hand out. Turn Share on link off and on again.</span>);
  if (b.onLink && data.link.blocked) warnings.push(<span key="b">No web address for sharing passed its last check, so there’s no share link or QR code for this build. Check them in Settings → Web addresses for sharing.</span>);
  if (b.shared && !data.link.url) warnings.push(<span key="l">Turn on this project’s share link (Share, on the project page) for it to show there.</span>);
  if (b.shared && b.platform === "android" && data.link.url && !data.link.pin) warnings.push(<span key="p"><Lock size={11} /> Visitors need the collaborator PIN to download it. Set one in Share → Collaborator Sign-In.</span>);
  // sharing needs a file that's the one logged (or a build already shared, to turn it off)
  const [details, setDetails] = useState(false);
  const menu: MenuItem[] = [
    ...(b.link ? [{ label: "Copy link", hint: `opens ${linkWords}`, onClick: () => void copy(qrText) }] : []),
    { label: "Edit", disabled: busy, onClick: () => onEdit(b) },
    "sep", { label: "Take off list", danger: true, disabled: busy, onClick: () => void takeOff() },
  ];
  const canShare = b.platform === "ios" || b.shared || state === "ok" || state === "working";

  return (
    <article className={`bq-build${latest ? " latest" : ""}`} data-ctx="" onContextMenu={(e) => openMenu(e, menu, b.label)}>
      <div className="bq-main">
        <h4 className="bq-label">{b.label}</h4>
        <div className="bq-meta">{[dayText(b.date), size !== null ? buildSize(size) : null, b.by ? `by ${who(b.by)}` : null].filter(Boolean).join(" · ")}</div>
        {b.notes && <p className="bq-notes">{b.notes}</p>}
        <div className="bq-actions">
          {b.platform === "android"
            ? b.download && <a className={`btn${latest ? " primary" : ""}`} href={b.download} download={b.file ?? undefined}><Download size={13} /> Download APK</a>
            : b.testflight && <a className={`btn${latest ? " primary" : ""}`} href={b.testflight} target="_blank" rel="noreferrer noopener"><ExternalLink size={13} /> Open TestFlight</a>}
          <Menu label={`More for ${b.label}`} items={menu} title={b.label} align="end" />
        </div>
        {state === "working" && <div className="muted bq-hint">Working out the file’s fingerprint…</div>}
        {canShare && (
          <div className="bq-share">
            <Switch checked={b.shared} disabled={busy} label={`Share ${b.label} on the project’s link`} onChange={(on) => void share(on)} />
            <span><b>Share on link</b>{latest && <span className="muted"> {b.platform === "android" ? PIN_WORDS : "Visitors see the TestFlight link."}</span>}</span>
          </div>
        )}
        {warnings.length > 0 && <div className="bq-warn"><TriangleAlert size={13} /><div>{warnings}</div></div>}
        {(b.file || print || latest) && <div className="bq-details">
          <FoldButton quiet open={details} onToggle={setDetails} label="Details" />
          {details && <div className="bq-details-in">
            {latest && <p>{INSTALL_HINT[b.platform]}</p>}
            {b.file && <p>File: {b.file}</p>}
            {print && <p className="bq-print"><span>File fingerprint</span> <code className="code" title={print}>{shortPrint(print)}</code>
              <IconButton icon={<Copy size={13} />} label="Copy the full file fingerprint" title="Copy the full file fingerprint, to check a download is this exact file" onClick={() => void copy(print)} /></p>}
          </div>}
        </div>}
      </div>
      {latest && qrText && (
        <figure className="bq-qr">
          <QrCode text={qrText} label={`QR code: opens ${linkWords}`} />
          <figcaption>Scan to open {b.link!.kind === "testflight" ? "in TestFlight" : b.link!.kind === "share" ? "the share page" : "on a signed-in phone"}</figcaption>
        </figure>
      )}
    </article>
  );
}

function BuildForm({ p, start, found, projectRef, onDone }: {
  p: BwProject; start: FormStart; found: BuildView[]; projectRef?: string; onDone: (saved: boolean) => void;
}) {
  const { d } = useStore();
  const editing = start.id && !start.found ? start.id : null;
  // Add details on one file in Builds: that file, on Android, nothing to switch
  const forFile = !editing && !!start.found && !!start.file;
  const [platform, setPlatform] = useState<BuildPlatform>(start.platform);
  const files = [...new Set([...(start.file ? [start.file] : []), ...found.map((b) => b.file!).filter(Boolean)])];
  const [file, setFile] = useState(start.file ?? files[0] ?? "");
  const [label, setLabel] = useState(start.found ? "" : start.label ?? "");
  const [testflight, setTestflight] = useState(start.testflight ?? "");
  const [date, setDate] = useState(start.date ?? new Date().toLocaleDateString("en-CA"));
  const [notes, setNotes] = useState(start.notes ?? "");
  const [shared, setShared] = useState(!!start.shared);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLSelectElement>(null), tfRef = useRef<HTMLInputElement>(null), versionRef = useRef<HTMLInputElement>(null);
  // the first thing to fill in has the focus: the file or the TestFlight link when adding, the version when editing
  useEffect(() => {
    (editing || forFile ? versionRef.current : platform === "android" ? fileRef.current ?? versionRef.current : tfRef.current)?.focus();
  }, [editing, forFile, platform]);
  const tfOk = platform !== "ios" || !!testflightUrl(testflight);
  const tfBad = platform === "ios" && !!testflight && !tfOk;
  const ready = editing ? !!label.trim() : platform === "android" ? !!file : !!label.trim() && tfOk;
  const save = async () => {
    setBusy(true);
    try {
      if (editing) await patch(`/os/api/projects/${p.id}/builds/${editing}`, { label, notes, date, projectRef });
      else await post(`/os/api/projects/${p.id}/builds`, {
        platform, label: label.trim() || undefined, notes, date, shared, projectRef,
        ...(platform === "android" ? { file } : { testflight: testflight.trim() }),
      });
      toast(d, editing ? "Build saved" : shared ? "Build added and shared on the link" : "Build added");
      onDone(true);
    } catch (e: any) { toast(d, e.message, true); }
    setBusy(false);
  };
  return (
    <form className="panel panel-body shelf-form bq-form" onSubmit={(e) => { e.preventDefault(); if (ready) save(); }}>
      {!editing && !forFile && (
        <div className="field shelf-form-wide">
          <span className="label">Platform</span>
          <Seg className="shelf-seg" label="Platform" value={platform} onChange={setPlatform} options={BUILD_PLATFORMS.map((x) => ({ id: x, label: PLATFORM_LABEL[x] }))} />
        </div>
      )}
      {!editing && platform === "android" && (
        <label className="field shelf-form-wide"><span className="label">App file in Builds</span>
          <select ref={fileRef} className="select" value={file} onChange={(e) => setFile(e.target.value)} disabled={!files.length || forFile}>
            {files.length ? files.map((f) => <option key={f} value={f}>Builds/{f}</option>) : <option value="">No new app files in Builds. Upload one first.</option>}
          </select>
        </label>
      )}
      {!editing && platform === "ios" && (
        <Field className="shelf-form-wide" label="TestFlight link" error={tfBad ? "Use the public TestFlight link, like https://testflight.apple.com/join/AbCd1234." : undefined}>
          <input ref={tfRef} className="input" value={testflight} inputMode="url" onChange={(e) => setTestflight(e.target.value)} placeholder="https://testflight.apple.com/join/…" />
        </Field>
      )}
      <label className="field"><span className="label">Version</span><input ref={versionRef} className="input" value={label} maxLength={BUILD_LABEL_MAX} onChange={(e) => setLabel(e.target.value)} placeholder="1.0 (Build 12)" /></label>
      <label className="field"><span className="label">Date</span><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
      <label className="field shelf-form-wide"><span className="label">Release notes (optional)</span>
        <textarea data-draft="" className="textarea bq-notes-input" value={notes} maxLength={BUILD_NOTES_MAX} rows={4} onChange={(e) => setNotes(e.target.value)} placeholder="What changed, and what to test" />
      </label>
      {!editing && (
        <label className="bq-share shelf-form-wide">
          <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} />
          <span><b>Share on link</b><span className="muted"> {platform === "android" ? PIN_WORDS : "Visitors see the TestFlight link."} Off unless you tick it.</span></span>
        </label>
      )}
      <div className="shelf-form-wide shelf-actions">
        <Button kind="ghost" size="sm" onClick={() => onDone(false)} disabled={busy}>Cancel</Button>
        <Button kind="primary" size="sm" type="submit" icon={<Check size={12} />} disabled={busy || !ready}>{editing ? "Save" : "Add build"}</Button>
      </div>
    </form>
  );
}
