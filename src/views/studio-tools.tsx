// Studio → Image tools: drop, paste or pick an image, then resize it to exact pixels, squeeze (or grow) it to a file
// size, cut out the background on the GPU image service, or trace it into an SVG. The result shows next to the original with
// what happened; Save puts it in the Library (never over the original), Download hands it over, "Use this" chains
// tools (e.g. cut out → vectorize). server/image-tools.ts
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Download, Eraser, FileArchive, FolderInput, ImageUp, Loader2, Maximize2, PenTool, Save } from "lucide-react";
import { api, assetUrl, thumbUrl } from "../lib/api";
import { folderLabel, useProjects, useSaveFolders, useScopedFolder } from "../lib/projects";
import { toast, useStore } from "../lib/store";
import { useData } from "../lib/data";
import { uploadTo, hasFiles } from "../lib/upload";
import { useAssets } from "../lib/assets";
import { Button, EmptyLine, Field, Menu, Seg, Tabs } from "../components/ui";
import { Drop, PopButton } from "./content/common";
import { Dialog } from "../components/Dialog";
import "./studio-parts.css";

type Src = { blob: Blob; name: string; url: string; w: number; h: number; bytes: number; type: string };
type Result = { original: string; blob: Blob; url: string; ext: string; w: number; h: number; bytes: number; note: string; tool: string };
const TOOLS = [
  { id: "resize", label: "Resize", icon: Maximize2, tip: "An exact size in pixels: crop, fit inside with bars, or stretch" },
  { id: "compress", label: "File Size", icon: FileArchive, tip: "A target file size, smaller or bigger" },
  { id: "remove-bg", label: "Remove Background", icon: Eraser, tip: "Cut out the subject on this device or with the image service" },
  { id: "vectorize", label: "Vectorize", icon: PenTool, tip: "Trace it into an SVG that scales to any size. Best on logos, icons and flat art." },
] as const;
const SIZES: [string, number, number][] = [
  ["YouTube thumbnail", 1280, 720], ["1080p", 1920, 1080], ["4K", 3840, 2160], ["Square post", 1080, 1080], ["Portrait post", 1080, 1350],
  ["Story / Reel", 1080, 1920], ["X post", 1600, 900], ["Profile picture", 400, 400], ["App icon", 512, 512], ["Favicon", 64, 64],
];
const fmt = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(n >= 10 * 1024 * 1024 ? 0 : 1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const load = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const keep = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} };
const stem = (name: string) => name.replace(/\.[^.]+$/, "").slice(0, 60) || "image";

async function measure(blob: Blob): Promise<{ w: number; h: number }> {
  try { const b = await createImageBitmap(blob); const r = { w: b.width, h: b.height }; b.close(); return r; }
  catch { return { w: 0, h: 0 }; }
}

export function ImageTools() {
  const { s, d } = useStore();
  const { bumpLibrary } = useData();
  const { projects } = useProjects();
  const [src, setSrc] = useState<Src | null>(null);
  const [out, setOut] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [over, setOver] = useState(false);
  const folders = useSaveFolders();
  const [savedTo, setSavedTo] = useState(() => load("bwos.tools.saveTo", "Inbox/Studio"));
  const [saveTo, setSaveTo] = useScopedFolder("Images", savedTo, setSavedTo); // scoped: the project's Assets/Images
  const [helios, setHelios] = useState<{ ok: boolean; device?: string; error?: string } | null>(null);
  const tool = s.studioTool || "resize";
  const input = useRef<HTMLInputElement>(null);
  const revision = useRef(0);
  useEffect(() => () => { revision.current++; }, [tool]);

  // settings (remembered per tool)
  const [w, setW] = useState(1280), [h, setH] = useState(720), [lock, setLock] = useState(true);
  const [fit, setFit] = useState(() => load("bwos.tools.fit", "crop")), [bg, setBg] = useState("transparent"), [format, setFormat] = useState("keep");
  const [target, setTarget] = useState(() => load("bwos.tools.target", "200")), [unit, setUnit] = useState(() => load("bwos.tools.unit", "KB"));
  const [cformat, setCformat] = useState("auto"), [allowResize, setAllowResize] = useState(true);
  const [cutBg, setCutBg] = useState("transparent"), [model, setModel] = useState("device");
  const [preset, setPreset] = useState("poster");
  useEffect(() => { keep("bwos.tools.fit", fit); keep("bwos.tools.target", target); keep("bwos.tools.unit", unit); keep("bwos.tools.saveTo", savedTo); }, [fit, target, unit, savedTo]);
  useEffect(() => { if (tool === "remove-bg" && model !== "device") api<any>("/os/api/studio/tools/status").then(setHelios).catch(() => setHelios({ ok: false, error: "can't reach the OS" })); }, [tool, model]);

  // Retire both panes when selection starts, before Library fetch or decode.
  // A click during that wait must never run the old photo under the new revision.
  const beginSelection = () => {
    setSrc((old) => { if (old) URL.revokeObjectURL(old.url); return null; });
    setOut((old) => { if (old) URL.revokeObjectURL(old.url); return null; });
    return ++revision.current;
  };
  const take = async (blob: Blob, name: string, request = beginSelection()) => {
    if (!blob.type.startsWith("image/") && !/\.(png|jpe?g|webp|gif|avif|heic|bmp|tiff?)$/i.test(name)) return toast(d, `${name} isn't an image`, true);
    const m = await measure(blob);
    if (request !== revision.current) return;
    setSrc((old) => { if (old) URL.revokeObjectURL(old.url); return { blob, name, url: URL.createObjectURL(blob), w: m.w, h: m.h, bytes: blob.size, type: blob.type }; });
    setOut(null);
    if (m.w && m.h) { setW(m.w); setH(m.h); }
  };
  const fromLibrary = async (path: string) => {
    const request = beginSelection();
    try { const r = await fetch(assetUrl(path)); if (!r.ok) throw new Error(`couldn't open ${path}`); await take(await r.blob(), path.split("/").pop() ?? "image", request); }
    catch (e: any) { toast(d, e.message, true); }
  };
  // opened from the Library lightbox / elsewhere with a picture
  useEffect(() => { if (s.studioToolSrc) fromLibrary(s.studioToolSrc.path); }, [s.studioToolSrc?.nonce]);
  // paste an image anywhere on the page
  useEffect(() => {
    const on = (e: ClipboardEvent) => {
      const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith("image/"));
      if (f && !(e.target as HTMLElement)?.closest?.("input, textarea")) { e.preventDefault(); take(f, f.name || "pasted.png"); }
    };
    addEventListener("paste", on);
    return () => removeEventListener("paste", on);
  }, []);

  const setWidth = (v: number) => { setW(v); if (lock && src?.w) setH(Math.max(1, Math.round((v * src.h) / src.w))); };
  const setHeight = (v: number) => { setH(v); if (lock && src?.h) setW(Math.max(1, Math.round((v * src.w) / src.h))); };

  const run = async () => {
    if (!src) return;
    const request = revision.current;
    const q = new URLSearchParams();
    if (tool === "resize") { q.set("w", String(w)); q.set("h", String(h)); q.set("fit", fit); if (bg !== "transparent") q.set("bg", bg); if (format !== "keep") q.set("format", format); }
    if (tool === "compress") { q.set("target", String(Math.round(Number(target) * (unit === "MB" ? 1024 * 1024 : 1024)))); if (cformat !== "auto") q.set("format", cformat); q.set("resize", allowResize ? "1" : "0"); }
    if (tool === "remove-bg") { if (cutBg !== "transparent") q.set("bg", cutBg); q.set("model", model); }
    if (tool === "vectorize") q.set("preset", preset);
    setBusy(true);
    try {
      if (tool === "remove-bg" && model === "device") {
        const { removeBackground } = await import("../lib/device/client");
        const { blob, w, h } = await removeBackground(src.blob, cutBg);
        if (request !== revision.current) return;
        setOut((old) => {
          if (old) URL.revokeObjectURL(old.url);
          return { original: src.name, blob, w, h, url: URL.createObjectURL(blob), ext: "png", bytes: blob.size, note: "Made on this device", tool };
        });
        return;
      }
      const r = await fetch(`/os/api/studio/tools/${tool}?${q}`, { method: "POST", body: src.blob });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? `failed (${r.status})`);
      const blob = await r.blob();
      if (request !== revision.current) return;
      setOut((old) => { if (old) URL.revokeObjectURL(old.url); return {
        original: src.name, blob, url: URL.createObjectURL(blob), ext: r.headers.get("x-ext") ?? "png", w: Number(r.headers.get("x-width")) || 0, h: Number(r.headers.get("x-height")) || 0,
        bytes: blob.size, note: decodeURIComponent(r.headers.get("x-note") ?? ""), tool,
      }; });
    } catch (e: any) { if (request === revision.current) toast(d, e.message, true); } finally { setBusy(false); }
  };
  const outName = () => `${stem(out?.original ?? "image")}-${out?.tool === "remove-bg" ? "cutout" : out?.tool === "vectorize" ? "vector" : out?.tool === "compress" ? fmt(out.bytes).replace(" ", "") : `${out?.w}x${out?.h}`}.${out?.ext}`;
  const save = async () => {
    if (!out) return;
    try { const [u] = await uploadTo(saveTo, [new File([out.blob], outName(), { type: out.blob.type })], { studio: out.tool }); bumpLibrary(); toast(d, `Saved “${u.path.split("/").pop()}”`); }
    catch (e: any) { toast(d, e.message, true); }
  };
  const download = () => { if (!out) return; const a = document.createElement("a"); a.href = out.url; a.download = outName(); a.click(); };
  const chain = () => { if (out) take(out.blob, outName()); };

  return (
    <div className={`tools ${over ? "over" : ""}`}
      onDragOver={(e) => { if (hasFiles(e) || [...(e.dataTransfer?.types ?? [])].includes("text/asset")) { e.preventDefault(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const asset = e.dataTransfer.getData("text/asset");
        if (asset) { e.preventDefault(); return fromLibrary(asset); }
        const f = [...e.dataTransfer.files][0];
        if (f) { e.preventDefault(); e.stopPropagation(); take(f, f.name); }
      }}>
      <Tabs flush className="tools-tabs side-twin" label="Image tool" value={tool} onChange={(id) => { d({ type: "studioTools", tool: id }); setOut(null); }}
        items={TOOLS.map((t) => ({ id: t.id, title: t.tip, label: t.label }))} />

      <div className={`tools-body ${out ? "both" : ""}`}>
        <div className="tools-pane">
          {src ? (
            <>
              <div className="tools-img checker"><img src={src.url} alt="" /></div>
              <div className="tools-line">
                <span className="list-row-main"><span className="list-row-title ellipsis">{src.name}</span><span className="list-row-meta num">{src.w}×{src.h} · {fmt(src.bytes)}</span></span>
                <Menu label="Another picture" items={[
                  { label: "Choose a file…", icon: <ImageUp size={13} />, onClick: () => input.current?.click() },
                  { label: "Pick from the Library…", icon: <FolderInput size={13} />, onClick: () => setPicking(true) },
                ]} text={<Drop>Change</Drop>} kind="ghost" align="end" />
              </div>
            </>
          ) : (
            <div className="tools-drop" role="button" tabIndex={0} aria-label="Choose an image" onClick={() => input.current?.click()} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); input.current?.click(); } }}>
              <ImageUp size={24} />
              <div>Drop a picture, paste one, or click to choose</div>
              <Button icon={<FolderInput size={13} />} onClick={(e) => { e.stopPropagation(); setPicking(true); }}>Pick from the Library</Button>
            </div>
          )}
          <input ref={input} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) take(f, f.name); e.target.value = ""; }} />
        </div>

        <div className="tools-pane tools-col-settings">
        <div className="panel tools-settings">
          {tool === "resize" && <>
            <div className="tools-row">
              <Field label="Width"><input className="input num" type="number" min={1} max={8192} value={w} onChange={(e) => setWidth(Number(e.target.value))} /></Field>
              <Field label="Height"><input className="input num" type="number" min={1} max={8192} value={h} onChange={(e) => setHeight(Number(e.target.value))} /></Field>
              <Menu label="Common sizes" text={<Drop>Sizes</Drop>} align="end" items={SIZES.map(([n, a, b]) => ({ label: n, hint: `${a}×${b}`, on: w === a && h === b, onClick: () => { setLock(false); setW(a); setH(b); } }))} />
            </div>
            <label className="pop-check"><input type="checkbox" checked={lock} onChange={(e) => setLock(e.target.checked)} /> Keep its shape while typing</label>
            <Field group label="When the shape changes">
              <Seg label="When the shape changes" value={fit} onChange={setFit} options={[
                { id: "crop", label: "Crop", title: "Fills the size and trims the edges, keeping the most interesting part" },
                { id: "fit", label: "Fit", title: "All of it, with bars (or nothing) around it" },
                { id: "stretch", label: "Stretch", title: "Forced to the size, so it bends if the shape changes" },
              ]} />
            </Field>
            {fit === "fit" && <Field group label="Bars"><Seg label="Bars" value={bg} onChange={setBg} options={["transparent", "white", "night", "bone", "black"].map((c) => ({ id: c, label: cap(c) }))} /></Field>}
            <Field group label="Format"><Seg label="Format" value={format} onChange={setFormat} options={["keep", "png", "jpg", "webp"].map((f) => ({ id: f, label: FORMAT_NAME[f] ?? f, title: f === "keep" ? "Same format as the original" : f.toUpperCase() }))} /></Field>
            {src && (w > src.w || h > src.h) && <p className="field-hint">Bigger than the original, so it can look soft.</p>}
          </>}

          {tool === "compress" && <>
            <div className="tools-row">
              <Field label="Target"><input className="input num" type="number" min={1} step="any" value={target} onChange={(e) => setTarget(e.target.value)} /></Field>
              <Seg label="Unit" value={unit} onChange={setUnit} options={[{ id: "KB", label: "KB" }, { id: "MB", label: "MB" }]} />
              <Menu label="Common sizes" text={<Drop>Sizes</Drop>} align="end" items={[["18", "KB"], ["50", "KB"], ["100", "KB"], ["500", "KB"], ["1", "MB"], ["2", "MB"], ["5", "MB"]].map(([v, u]) => ({ label: `${v} ${u}`, on: target === v && unit === u, onClick: () => { setTarget(v); setUnit(u); } }))} />
            </div>
            {src && <p className="field-hint">{Number(target) * (unit === "MB" ? 1048576 : 1024) < src.bytes ? `It's ${fmt(src.bytes)} now. Quality drops first, then its size in pixels.` : `It's ${fmt(src.bytes)} now. A bigger file adds no real detail.`}</p>}
            <Field group label="Format"><Seg label="Format" value={cformat} onChange={setCformat}
              options={[["auto", "JPG, or WebP if it has see-through parts"], ["jpg", "Works everywhere, nothing see-through"], ["webp", "Smaller files, keeps see-through parts"], ["png", "Exact but big. Tiny targets need fewer colours"]].map(([f, t]) => ({ id: f, label: FORMAT_NAME[f] ?? f, title: t }))} /></Field>
            <label className="pop-check"><input type="checkbox" checked={allowResize} onChange={(e) => setAllowResize(e.target.checked)} /> Make it smaller in pixels if it has to</label>
          </>}

          {tool === "remove-bg" && <>
            <Field group label="Behind the cut-out"><Seg label="Behind the cut-out" value={cutBg} onChange={setCutBg} options={["transparent", "white", "night", "bone"].map((c) => ({ id: c, label: cap(c) }))} /></Field>
            <Field group label="Made with"><Seg label="Made with" value={model} onChange={setModel} options={[
              { id: "device", label: "This device", title: "Quick, up to 3,072 pixels" },
              { id: "birefnet-general", label: "Best", title: "BiRefNet: the best edges, for hair and fine detail" },
              { id: "birefnet-general-lite", label: "Faster", title: "BiRefNet Lite: slightly rougher edges" },
            ]} /></Field>
            {model === "device" ? <p className="field-hint">Downloads 5 MB the first time. For hair and fine edges, pick Best.</p>
              : !helios ? <p className="field-hint">Checking the image service…</p> : !helios.ok && <div className="small alert-text">{helios.error}</div>}
          </>}

          {tool === "vectorize" && <>
            <Field group label="Style"><Seg label="Style" value={preset} onChange={setPreset} options={[
              { id: "poster", label: "Poster", title: "Flat areas of colour, for logos, icons and drawings" },
              { id: "photo", label: "Photo", title: "More colours and shapes, and a much bigger file" },
              { id: "bw", label: "Black and white", title: "For line art, stamps and cutting machines" },
            ]} /></Field>
            <p className="field-hint">For a clean logo, cut the background out first.</p>
          </>}

          <Button kind="primary" icon={busy ? <Loader2 size={13} className="spin" /> : <ArrowRight size={13} />} disabled={!src || busy || (tool === "remove-bg" && (model === "device" ? s.demo : helios?.ok === false))} onClick={run}>
            {busy ? "Working…" : ({ resize: "Resize it", compress: "Make it fit", "remove-bg": "Cut it out", vectorize: "Trace it" } as Record<string, string>)[tool]}
          </Button>
        </div>
        </div>

        {out && <div className="tools-pane tools-result">
          <div className="tools-img checker"><img src={out.url} alt="The result" /></div>
          <div className="tools-line">
            <span className="list-row-main"><span className="list-row-title">{out.note}</span><span className="list-row-meta num">{out.w ? `${out.w}×${out.h} · ` : ""}{fmt(out.bytes)} · {out.ext.toUpperCase()}</span></span>
          </div>
          <div className="tools-out-acts">
            <Button icon={<Save size={13} />} onClick={save} title="A new file. The original is never touched.">Save</Button>
            <PopButton label="Save into" text={`To ${folders.find((f) => f.path === saveTo)?.label ?? folderLabel(saveTo, projects)}`} kind="ghost">
              <Field label="Save into"><select className="select" value={saveTo} onChange={(e) => setSaveTo(e.target.value)}>
                {!folders.some((f) => f.path === saveTo) && <option value={saveTo}>{folderLabel(saveTo, projects)}</option>}
                {folders.map((f) => <option key={f.path} value={f.path}>{f.label}</option>)}
              </select></Field>
            </PopButton>
            <Menu label="More" align="end" items={[
              { label: "Download", icon: <Download size={13} />, onClick: download },
              { label: "Use this next", icon: <ArrowRight size={13} />, note: "Run another tool on the result", onClick: chain },
            ]} />
          </div>
        </div>}
      </div>
      {picking && <LibraryPick onClose={() => setPicking(false)} onPick={(p) => { setPicking(false); fromLibrary(p); }} />}
    </div>
  );
}

const cap = (w: string) => ({ night: "Dark", bone: "Light", transparent: "Nothing" } as Record<string, string>)[w] ?? w.charAt(0).toUpperCase() + w.slice(1);
const FORMAT_NAME: Record<string, string> = { keep: "Keep", auto: "Auto", png: "PNG", jpg: "JPG", webp: "WebP" };

function LibraryPick({ onClose, onPick }: { onClose: () => void; onPick: (path: string) => void }) {
  const images = useAssets("", { recursive: true, type: "image", limit: 300 });
  return (
    <Dialog title="Pick a Picture" size="wide" onClose={onClose}>
        <div className="tools-pick">{images.map((a) => <button key={a.path} type="button" aria-label={a.name} title={a.path} onClick={() => onPick(a.path)}><img src={thumbUrl(a.path, 200)} alt="" loading="lazy" /></button>)}</div>
        {!images.length && <EmptyLine>No pictures in the Library yet.</EmptyLine>}
    </Dialog>
  );
}
