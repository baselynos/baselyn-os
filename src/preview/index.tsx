import { outsideFileMarkdown } from "../lib/outside-markdown";
// File previews: one component for every place a file shows up (Files, the Library lightbox, project pages, the
// document drawer). <FilePreview source={…} /> never shows a blank pane: previewKind() (./kind.ts) picks a viewer from
// the name and size, and anything without one gets the info card. Rules it keeps:
//   • bytes come from the existing routes through the demo-aware helpers in lib/api.ts; text is capped at 2 MB and
//     says so; pictures, video and audio stream
//   • HTML shows rendered, inside the server's sandbox frame (./parts.tsx HtmlFrame, server/preview.ts), with a
//     Rendered / Source switch; the source is coloured text, never markup in the OS's own page
//   • everything that hands a file to Office asks officeOn() first
//   • demo mode: nothing is fetched. Sample pictures and sound come from the helpers; everything else is the card
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft, ChevronLeft, ChevronRight, Download, File, FileArchive, FileCode, FileText, Film, Globe, Image as ImageIcon,
  Monitor, Music, RefreshCw, Smartphone, Table, X,
} from "lucide-react";
import { useStore, toast } from "../lib/store";
import { useData } from "../lib/data";
import { api, htmlTabUrl, post, rawUrl, scaledUrl, fileRefName, fileRefQuery, type FileRef } from "../lib/api";
import { ago } from "../lib/format";
import { isDemo } from "../lib/demo-mode";
import { usePhone } from "../lib/viewport";
import { has } from "../lib/instance";
import { fileLoc, libLoc, linkedLoc, officeOn, opensInOffice, type Loc } from "../lib/office";
import { Button, copyText, IconButton, Markdown, Menu, Seg } from "../components/ui";
import type { MenuItem } from "../components/ContextMenu";
import { OfficeView } from "../office/Tab";
import { openOffice } from "../office/open";
import { previewKind, sizeText, type Preview, type Viewer } from "./kind";
import { Busy, CodeView, HtmlFrame, ImageView, InfoCard, JsonTree, MediaView, TableView, loadText, type Loaded } from "./parts";
import { ReadAloud, useDocumentReadingOn } from "./read-aloud";
import { PdfReadAloud } from "./read-pdf-button";
import "./preview.css";

export type PreviewSource = FileRef;
/** What the caller already knows about the file; with a size given, nothing is asked of the server first. */
export type PreviewMeta = { name?: string; size?: number; mtime?: string; abs?: string; where?: string };
type Spot = { library: string | null; files: { ws: number | string; path: string } | null };
type Info = { name: string; size: number; mtime: string | null; abs: string | null; where: string; editable: boolean; at: Spot | null };

export type FilePreviewProps = {
  source: PreviewSource;
  meta?: PreviewMeta;
  onClose?: () => void;
  onPrev?: (() => void) | null;  // undefined = no browsing here; null = at the end
  onNext?: (() => void) | null;
  position?: string;             // "3 / 12"
  onEditText?: () => void;       // the host's own text editor (Files: the notes editor), offered when the server says it can save there
  onOffice?: () => void;         // after the file was handed to Office (a lightbox closes itself)
  extra?: ReactNode;             // the host's own header button
  more?: MenuItem[];             // the host's own entries at the end of the ⋯ menu
  keys?: boolean;                // ← → Esc on the window (off where the host already listens)
};

const ICON: Record<Viewer, typeof File> = { image: ImageIcon, video: Film, audio: Music, office: FileText, markdown: FileText, html: Globe, json: FileCode, code: FileCode, table: Table, info: File };
const typing = (t: EventTarget | null) => { const el = t as HTMLElement | null; return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT|VIDEO|AUDIO)$/.test(el.tagName)); };

const DEVICE_WIDTH = 390, DEVICE_HEIGHT = 844;

/** Scale the stage, not the layout viewport. Mode changes resize the same live iframe. */
function HtmlStage({ device, children }: { device: boolean; children: ReactNode }) {
  const stage = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  useLayoutEffect(() => {
    if (!device || !stage.current) return;
    const watch = new ResizeObserver(([{ contentRect: { width, height } }]) => {
      setScale(Math.min(1, width / DEVICE_WIDTH, height / DEVICE_HEIGHT));
    });
    watch.observe(stage.current);
    return () => watch.disconnect();
  }, [device]);
  return (
    <div className={`pv-html-stage${device ? " device" : ""}`} ref={stage}>
      <div className="pv-html-window" style={device ? { width: DEVICE_WIDTH * scale, height: DEVICE_HEIGHT * scale } : undefined}>
        <div className="pv-html-viewport" style={device ? { width: DEVICE_WIDTH, height: DEVICE_HEIGHT, transform: `scale(${scale})` } : undefined}>{children}</div>
      </div>
    </div>
  );
}

export function FilePreview({ source, meta, onClose, onPrev, onNext, position, onEditText, onOffice, extra, more, keys = true }: FilePreviewProps) {
  const { s, d } = useStore();
  const { config } = useData();
  const phone = usePhone();
  const demo = isDemo();
  const readingOn = useDocumentReadingOn();
  const root = useRef<HTMLDivElement>(null);
  const srcKey = fileRefQuery(source);
  const given = meta?.size !== undefined;
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<"main" | "source">("main");
  const [asText, setAsText] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [dims, setDims] = useState("");
  const [text, setText] = useState<Loaded | null>(null);
  const [textErr, setTextErr] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [deviceFile, setDeviceFile] = useState<string | null>(null);
  const device = deviceFile === srcKey;

  // what it is: from the caller, or asked of the server (size, date, where it is, whether the notes editor can save it)
  useEffect(() => {
    setView("main"); setDeviceFile(null); setAsText(false); setFailed(null); setDims(""); setText(null); setTextErr(null); setError(null);
    const name = meta?.name ?? fileRefName(source);
    // what the caller knows shows at once; the server fills in the rest (where it is, what can open it)
    if (given || demo) setInfo({ name, size: meta?.size ?? 0, mtime: meta?.mtime ?? null, abs: meta?.abs ?? null, where: meta?.where ?? "", editable: false, at: null });
    else setInfo(null);
    if (demo) return;
    let live = true;
    api<Info>(`/os/api/preview/info?${srcKey}`).then((x) => { if (live) setInfo(x); }, (e) => { if (live && !given) setError(e.message); });
    return () => { live = false; };
  }, [srcKey, demo, nonce]);

  // demo mode: an Office type shows in its viewer only when Office has a made-up sample for it (src/office/demo.ts)
  const [demoOffice, setDemoOffice] = useState(false);
  useEffect(() => {
    setDemoOffice(false);
    if (!demo || source.kind === "doc") return;
    let live = true;
    import("../office/demo").then((m) => m.demoFile(source.kind === "files" ? fileLoc(source.ws, source.path) : libLoc(source.path))).then((x) => { if (live) setDemoOffice(!!x); }).catch(() => {});
    return () => { live = false; };
  }, [srcKey, demo]);

  // an agent's link (an absolute path) that is really inside the Library or a workspace is treated as that file, so its
  // page gets its stylesheet and pictures, and Office can open it
  const eff: FileRef = useMemo(() => {
    if (source.kind !== "doc" || !info?.at) return source;
    return info.at.files ? { kind: "files", ...info.at.files } : info.at.library ? { kind: "library", path: info.at.library } : source;
  }, [srcKey, info]);
  // a file a chat linked from outside them opens in Office read-only, addressed by that chat (server/linked.ts)
  const loc: Loc | null = eff.kind === "files" ? fileLoc(eff.ws, eff.path) : eff.kind === "library" ? libLoc(eff.path)
    : eff.kind === "doc" && eff.from ? linkedLoc(eff.from, eff.abs) : null;
  const name = info?.name ?? meta?.name ?? fileRefName(source);
  const p: Preview | null = info ? previewKind(name, info.size, officeOn()) : null;

  // the viewer in use: the table's pick, unless it failed on screen, there's nowhere to address it for Office, or demo mode
  let viewer: Viewer = p?.viewer ?? "info";
  let note = p?.note ?? null;
  if (p && viewer === "office" && !loc) { viewer = name.toLowerCase().endsWith(".csv") ? "table" : "info"; if (viewer === "info") note = "Office can't reach this file where it is."; }
  if (asText) { viewer = "code"; note = null; }
  if (failed) { viewer = "info"; note = failed; }
  if (demo && p && !["image", "video", "audio"].includes(viewer) && !(viewer === "office" && demoOffice)) { viewer = "info"; note = "A sample file: its contents aren't shown in demo mode."; }
  const needsText = !!p && !demo && (["markdown", "json", "code", "table"].includes(viewer) || (viewer === "html" && view === "source"));
  const cap = p ? (asText ? Math.min(info!.size, 2 * 1024 * 1024) : p.load) : 0;

  useEffect(() => {
    if (!needsText || text) return;
    let live = true;
    setTextErr(null);
    loadText(rawUrl(eff), cap).then((t) => {
      if (!live) return;
      if (t.binary) { setAsText(false); setFailed("This file isn't text, so there's nothing to show. Download it to open it elsewhere."); }
      else setText(t);
    }, (e) => { if (live) setTextErr(e.message); });
    return () => { live = false; };
  }, [needsText, srcKey, cap, nonce, !!text]);

  const parsed = useMemo(() => {
    if (viewer !== "json" || !text) return null;
    try { return { value: JSON.parse(text.text) as unknown, error: null }; } catch (e: any) { return { value: null, error: String(e?.message ?? e) }; }
  }, [viewer, text]);

  // ── what can be done with it ──
  const office = !!p?.office && officeOn() && !!loc && !demo;
  const toOffice = () => { if (loc) { openOffice(d, loc, name); onOffice?.(); } };
  const editInOffice = office && opensInOffice(name);
  const editAsText = !!onEditText && !!info?.editable && !editInOffice;
  // somewhere Files can open it, when this preview isn't in Files already
  const files = source.kind === "files" || !has("files") ? null : eff.kind === "files" ? { ws: eff.ws, path: eff.path } : info?.at?.files ?? null;
  const libPath = eff.kind === "library" ? eff.path : info?.at?.library ?? null;
  const openInFiles = () => { if (!files) return; d({ type: "open", tab: { id: `file:${files.ws}:${files.path}`, kind: "file", view: "files", title: name, payload: { ws: files.ws, path: files.path } } }); onClose?.(); };
  const copyPath = async () => toast(d, info?.abs && (await copyText(info.abs)) ? "Copied." : "Couldn’t copy. Try again.");
  const newTab = () => window.open(viewer === "html" || p?.viewer === "html" ? htmlTabUrl(eff) : rawUrl(eff), "_blank", "noopener,noreferrer");
  const save = () => { const a = document.createElement("a"); a.href = rawUrl(eff); a.download = name; document.body.appendChild(a); a.click(); a.remove(); };
  const reveal = () => { post("/os/api/library/reveal", { path: libPath }).then(() => toast(d, "Shown in Finder"), (e) => toast(d, e.message, true)); };
  const menu: MenuItem[] = [
    ...(!error ? [{ label: "Download", onClick: save }] : []),
    ...(files ? [{ label: "Open in Files", onClick: openInFiles }] : []),
    ...(office && !editInOffice ? [{ label: p!.office === "doc" ? "Open in Documents" : "Open in Office", onClick: toOffice }] : []),
    { label: p?.viewer === "html" ? "Open the page in a new tab" : "Open in a new tab", onClick: newTab },
    ...(config?.platform === "darwin" && libPath ? [{ label: "Show in Finder", onClick: reveal }] : []),
    ...(info?.abs ? [{ label: "Copy where it is", onClick: copyPath }] : []),
    ...(more?.length ? ["sep" as const, ...more] : []),
  ];

  useEffect(() => {
    if (!keys) return;
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      const over = document.querySelector('.ctx-menu, .palette-scrim, .modal-scrim, .lightbox, [role="dialog"]'); // something on top of this preview has the keys
      if (over && !over.contains(root.current)) return;
      // only when the keys are this preview's to take: focus in it, nowhere, or in the file list / tab strip beside it
      // (Esc in a title-bar menu or a popover must not close the file underneath)
      const at = e.target as HTMLElement | null;
      if (at && at !== document.body && !root.current?.contains(at) && !at.closest?.(".side")) return;
      if (e.key === "ArrowLeft" && onPrev) { e.preventDefault(); onPrev(); }
      else if (e.key === "ArrowRight" && onNext) { e.preventDefault(); onNext(); }
      else if (e.key === "Escape" && onClose) { e.preventDefault(); onClose(); }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [keys, onPrev, onNext, onClose]);

  const Icon = p?.viewer === "info" && /archive/i.test(p.type) ? FileArchive : ICON[p?.viewer ?? "info"];
  const sub = p ? [p.type, sizeText(info!.size), dims, info!.mtime && ago(info!.mtime), position ?? ""].filter(Boolean).join(" · ") : error ? "" : "Opening…";
  const switchable = !asText && !failed && (viewer === "markdown" || viewer === "html" || (viewer === "json" && !parsed?.error));
  const renderedHtml = !!p && viewer === "html" && view === "main";
  const interactiveHtml = renderedHtml && !s.demo && !demo;
  const reloadHtml = () => { setText(null); setNonce((n) => n + 1); };
  const html = renderedHtml ? <HtmlFrame key={`${srcKey}:${nonce}`} source={eff} name={name} nonce={nonce} /> : null;
  const download = !demo && <a className="btn sm" href={rawUrl(eff)} download={name}><Download size={12} /> Download</a>;

  return (
    <div className="pv" ref={root} data-viewer={viewer}>
      <div className="pv-head">
        {phone && onClose && <button className="btn ghost sm pv-back" onClick={onClose}><ArrowLeft size={14} /> Back</button>}
        {!phone && <Icon size={16} className="pv-icon" />}
        <div className="pv-title" title={name}>
          <b className="ellipsis">{name}</b>
          <span className="ellipsis">{sub}</span>
        </div>
        <div className="pv-acts">
          {switchable && (
            <Seg label="View" value={view} onChange={setView} options={[{ id: "main", label: viewer === "json" ? "Tree" : "Rendered" }, { id: "source", label: "Source" }]} />
          )}
          {renderedHtml && !interactiveHtml && <IconButton label="Reload the page" title="Reload the page (it can't leave its own folder: links to other sites are blocked)" icon={<RefreshCw size={13} />} onClick={reloadHtml} />}

          {onPrev !== undefined && <IconButton label="Previous file" title="Previous file (←)" icon={<ChevronLeft size={15} />} disabled={!onPrev} onClick={() => onPrev?.()} />}
          {onNext !== undefined && <IconButton label="Next file" title="Next file (→)" icon={<ChevronRight size={15} />} disabled={!onNext} onClick={() => onNext?.()} />}
          {(editInOffice || editAsText) && <Button size="sm" title="Open it in its editor" onClick={editInOffice ? toOffice : onEditText}>Edit</Button>}
          {extra}
          {!demo && info && <Menu label="More" align="end" items={menu} />}
          {!phone && onClose && <IconButton label="Close" title="Close (Esc)" icon={<X size={15} />} onClick={onClose} />}
        </div>
      </div>
      {interactiveHtml && (
        <div className="pv-device-tools" role="group" aria-label="HTML preview viewport">
          <Seg label="Page width" value={device ? "phone" : "desktop"} onChange={(v) => setDeviceFile(v === "phone" ? srcKey : null)}
            options={[{ id: "desktop", label: <><Monitor size={14} /> Desktop</> }, { id: "phone", label: <><Smartphone size={14} /> Phone</> }]} />
          <Button kind="ghost" icon={<RefreshCw size={15} />} aria-label="Reload the page" onClick={reloadHtml}>Reload</Button>
          {device && <span className="pv-device-size">{DEVICE_WIDTH} × {DEVICE_HEIGHT} CSS px</span>}
        </div>
      )}
      {readingOn && text && ["markdown", "code", "table"].includes(viewer) && (
        <div className="dra-row">
          <ReadAloud
            key={`${srcKey}:${view}`}
            source={function* () {
              const rendered = viewer === "markdown" && view === "main" ? root.current?.querySelector<HTMLElement>(".pv-pad")?.innerText : null;
              yield { text: rendered ?? text.text };
              if (text.read < text.total) yield { text: "The browser preview limit was reached. Open the full document in Documents to continue." };
            }}
            noText="This file has no text to read."
          />
        </div>
      )}
      {!demo && p?.office === "pdf" && viewer === "info" && !error && <PdfReadAloud key={srcKey} src={rawUrl(eff)} />}
      {p && note && viewer !== "info" && <div className="pv-note"><span>{note}.</span>{p.capped && download}</div>}
      {viewer === "json" && parsed?.error && <div className="pv-note alert"><span>This isn't valid JSON, so it's shown as text: {parsed.error}</span></div>}
      {textErr && <div className="pv-note alert"><span>{textErr}</span></div>}
      <div className="pv-body">
        {error && <InfoCard icon={<File size={34} strokeWidth={1.3} />} name={name} rows={[]} note={error} />}
        {!info && !error && <Busy what={`Opening ${name}…`} />}
        {p && viewer === "image" && <ImageView key={srcKey} src={p.scaled ? scaledUrl(eff, 1200) : rawUrl(eff)} alt={name} onSize={(w, h) => setDims(w && h ? `${w} × ${h}${p.scaled ? " shown" : ""}` : "")}
          onError={() => setFailed(p.scaled ? "This picture couldn't be converted to show here. Download it to open it elsewhere." : "This picture couldn't be shown. Download it to open it elsewhere.")} />}
        {p && (viewer === "video" || viewer === "audio") && <MediaView key={srcKey} kind={viewer} src={rawUrl(eff)} onError={() => setFailed(`This browser can't play this ${viewer === "video" ? "video" : "sound"} file. Download it to open it elsewhere.`)} />}
        {p && viewer === "office" && loc && <OfficeView loc={loc} key={loc} />}
        {interactiveHtml ? <HtmlStage device={device}>{html}</HtmlStage> : html}
        {needsText && !text && !textErr && <Busy what="Reading…" />}
        {text && viewer === "markdown" && (view === "main" ? <div className="pv-pad"><Markdown source={text.text} outside={outsideFileMarkdown(source.kind === "doc" ? source.abs : source.path, source.kind === "files" ? source.ws : undefined)} /></div> : <CodeView text={text.text} lang="markdown" colour={p!.colour} />)}
        {text && viewer === "html" && view === "source" && <CodeView text={text.text} lang="xml" colour={p!.colour} />}
        {text && viewer === "json" && parsed && (parsed.error || view === "source" ? <CodeView text={text.text} lang="json" colour={p!.colour} /> : <JsonTree value={parsed.value} />)}
        {text && viewer === "code" && <CodeView text={text.text} lang={asText ? null : p!.lang} colour={!asText && p!.colour} />}
        {text && viewer === "table" && <TableView text={text.text} />}
        {p && viewer === "info" && (
          <InfoCard icon={<Icon size={34} strokeWidth={1.3} />} name={name} note={note}
            rows={[["Type", p.type], ["Size", sizeText(info!.size)], ...(info!.mtime ? [["Modified", new Date(info!.mtime).toLocaleString()] as [string, ReactNode]] : []),
              ...(info!.where ? [["Where", info!.where] as [string, ReactNode]] : []), ...(info!.abs && !demo ? [["On disk", <span className="code" key="p">{info!.abs}</span>] as [string, ReactNode]] : [])]}>
            {download}
            {office && <button className="btn sm" onClick={toOffice}>Open in Office</button>}
            {files && <button className="btn sm" onClick={openInFiles}>Open in Files</button>}
            {!demo && config?.platform === "darwin" && libPath && <button className="btn sm" onClick={reveal}>Show in Finder</button>}
            {!demo && !failed && p.asText && <button className="btn sm ghost" onClick={() => setAsText(true)}>View as text</button>}
          </InfoCard>
        )}
      </div>
    </div>
  );
}
