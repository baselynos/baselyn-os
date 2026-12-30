// The Excalidraw canvas for one board. Loaded on demand (Excalidraw is big) by boards.tsx.
// Paste screenshots with ⌘V, drag images in, draw — it autosaves to the board's .excalidraw file on the NAS.
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Excalidraw, convertToExcalidrawElements, serializeAsJSON, viewportCoordsToSceneCoords } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { assetUrl } from "../../lib/api";

type API = any;
export type CanvasHandle = {
  insertDiagram: (mermaid: string, title: string, summary: string[]) => Promise<void>;
  selectedText: () => string;
  /** the pictures currently selected on the board, as files (for "Save to Library") */
  selectedImages: () => Promise<{ blob: Blob; ext: string }[]>;
  /** put pictures on the board, fanned out from the middle of the view (for "Add from Library") */
  addImages: (blobs: Blob[]) => Promise<void>;
};

// Pictures onto the board, however they arrive:
// - a picture dragged in from another site, or copied as a link/HTML, is a URL, not a file — Excalidraw can't use
//   that, so the server fetches it (/os/api/boards/web-image: public addresses only) and it's placed here;
// - a pasted image (screenshot, "Copy image") is placed here too, because Excalidraw only accepts a paste while
//   keyboard focus is inside the canvas AND the pointer is over it — otherwise it drops it without a word;
// - files dragged from Finder stay with Excalidraw's own drop.
const IMG_URL = /^(https?:\/\/\S+|data:image\/[\w+.-]+;base64,[\w+/=]+)$/i;
function imageUrlFrom(dt: DataTransfer | null) {
  if (!dt || [...dt.files].some((f) => f.type.startsWith("image/"))) return null;
  const html = dt.getData("text/html");
  const img = html.match(/<img[^>]+src\s*=\s*["']([^"']+)["']/i)?.[1]?.replace(/&amp;/g, "&");
  if (img && IMG_URL.test(img)) return img;
  const uri = dt.getData("text/uri-list").split(/\r?\n/).find((l) => l && !l.startsWith("#"))?.trim();
  const text = dt.getData("text/plain").trim();
  for (const u of [uri, text]) if (u && IMG_URL.test(u) && (/^data:image\//i.test(u) || /\.(png|jpe?g|gif|webp|avif|svg|bmp)(\?|#|$)/i.test(u))) return u;
  return null;
}
const toDataUrl = (b: Blob) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(b); });

const version = (els: readonly any[], files: Record<string, unknown>) =>
  `${els.length}:${els.reduce((s, e) => s + (e.version ?? 0), 0)}:${Object.keys(files ?? {}).length}`;

export default forwardRef<CanvasHandle, {
  id: string; text: string; theme: "dark" | "light";
  onChange: (serialized: string) => void;
  onSelectImages?: (count: number) => void;
}>(function BoardCanvas({ id, text, theme, onChange, onSelectImages }, ref) {
  const api = useRef<API>(null);
  const last = useRef("");
  const host = useRef<HTMLDivElement>(null);
  const [fetching, setFetching] = useState(false);

  const pointer = useRef<{ clientX: number; clientY: number } | null>(null);
  const selImages = useRef(-1);
  // put a picture on the board at the drop point / pointer (or the middle of the view), sized to fit comfortably
  const placeWebImage = async (src: string | Blob, at?: { clientX: number; clientY: number }, nudge = 0) => {
    const a = api.current;
    if (!a) return;
    setFetching(typeof src === "string" && !src.startsWith("data:"));
    try {
      const blob = typeof src !== "string" ? src : src.startsWith("data:") ? await (await fetch(src)).blob()
        : await fetch(`/os/api/boards/web-image?url=${encodeURIComponent(src)}`).then(async (r) => { if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? `couldn't fetch the image (${r.status})`); return r.blob(); });
      const bmp = await createImageBitmap(blob);
      const k = Math.min(1, 640 / Math.max(bmp.width, bmp.height));
      const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
      bmp.close();
      const app = a.getAppState();
      const box = host.current?.getBoundingClientRect();
      const inBox = (p: { clientX: number; clientY: number } | null) => !!p && !!box && p.clientX >= box.left && p.clientX <= box.right && p.clientY >= box.top && p.clientY <= box.bottom;
      const point = at ?? (inBox(pointer.current) ? pointer.current! : { clientX: (box?.left ?? 0) + (box?.width ?? 800) / 2, clientY: (box?.top ?? 0) + (box?.height ?? 600) / 2 });
      const s0 = viewportCoordsToSceneCoords(point, app);
      const x = s0.x + nudge, y = s0.y + nudge;
      const fileId = (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).replace(/-/g, "");
      a.addFiles([{ id: fileId, dataURL: await toDataUrl(blob), mimeType: blob.type || "image/png", created: Date.now() }]);
      const [el] = convertToExcalidrawElements([{ type: "image", fileId, x: x - w / 2, y: y - h / 2, width: w, height: h } as any], { regenerateIds: true });
      a.updateScene({ elements: [...a.getSceneElements(), el] });
    } catch (e: any) {
      window.dispatchEvent(new CustomEvent("bwos:board-error", { detail: e?.message ?? String(e) }));
    } finally { setFetching(false); }
  };
  // paste: Excalidraw listens on the document, so catch web-picture pastes there first (capture phase)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return; // typing somewhere, incl. a text element on the board
      if (!host.current?.isConnected) return;
      if (!host.current.offsetParent) return; // board not on screen
      const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
      const url = files.length ? null : imageUrlFrom(e.clipboardData);
      if (!files.length && !url) return; // shapes, text, links: Excalidraw's own paste
      e.preventDefault();
      e.stopImmediatePropagation();
      if (url) placeWebImage(url);
      else files.forEach((f, i) => placeWebImage(f, undefined, i * 40));
    };
    document.addEventListener("paste", onPaste, true);
    return () => document.removeEventListener("paste", onPaste, true);
  }, []);
  const [initial] = useState(() => {
    try {
      const s = JSON.parse(text);
      return { elements: s.elements ?? [], appState: { ...(s.appState ?? {}), collaborators: new Map() }, files: s.files ?? {}, scrollToContent: true };
    } catch { return { elements: [], appState: {}, files: {} }; }
  });
  useEffect(() => { last.current = version(initial.elements, initial.files); }, [id]);

  useImperativeHandle(ref, () => ({
    async selectedImages() {
      const a = api.current;
      if (!a) return [];
      const sel = a.getAppState().selectedElementIds ?? {};
      const files = a.getFiles() ?? {};
      const out: { blob: Blob; ext: string }[] = [];
      for (const e of a.getSceneElements()) {
        if (!sel[e.id] || e.type !== "image" || !e.fileId || !files[e.fileId]) continue;
        const f = files[e.fileId];
        const blob = await (await fetch(f.dataURL)).blob();
        out.push({ blob, ext: ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/svg+xml": "svg" } as Record<string, string>)[f.mimeType] ?? "png" });
      }
      return out;
    },
    async addImages(blobs) {
      for (const [i, b] of blobs.entries()) await placeWebImage(b, undefined, i * 60);
    },
    selectedText() {
      const a = api.current;
      if (!a) return "";
      const sel = a.getAppState().selectedElementIds ?? {};
      return a.getSceneElements().filter((e: any) => sel[e.id] && e.type === "text").map((e: any) => e.originalText ?? e.text).join("\n\n");
    },
    async insertDiagram(mermaid, title, summary) {
      const a = api.current;
      if (!a) throw new Error("the board isn't ready yet");
      const { parseMermaidToExcalidraw } = await import("@excalidraw/mermaid-to-excalidraw");
      // text is measured when shapes are made — load the hand-drawn font first or labels get clipped
      await Promise.all(["20px Excalifont", "32px Excalifont", "18px Excalifont"].map((f) => document.fonts.load(f).catch(() => null)));
      const toShapes = async (def: string) => {
        const p = await parseMermaidToExcalidraw(def, { themeVariables: { fontSize: "20px" } } as any);
        // the converter quietly falls back to a flat picture when it can't parse a diagram — treat that as a failure
        if ((p.elements as any[]).some((e) => e.type === "image")) throw new Error("the diagram came back as a picture, not shapes");
        return p;
      };
      let parsed;
      try { parsed = await toShapes(mermaid); }
      catch (e) {
        // subgraphs are the usual culprit (this converter can't find them in current Mermaid): flatten and try again
        const flat = mermaid.split("\n").filter((l) => !/^\s*(subgraph\b|end\s*$)/.test(l)).join("\n");
        if (flat === mermaid) throw e;
        parsed = await toShapes(flat);
      }
      const diagram = convertToExcalidrawElements(parsed.elements as any, { regenerateIds: true });
      const existing = a.getSceneElements().filter((e: any) => !e.isDeleted);
      // place it to the right of whatever's already on the board
      const ex = existing.length ? Math.max(...existing.map((e: any) => e.x + (e.width ?? 0))) + 160 : 0;
      const ey = existing.length ? Math.min(...existing.map((e: any) => e.y)) : 0;
      const minX = Math.min(...diagram.map((e: any) => e.x)), minY = Math.min(...diagram.map((e: any) => e.y));
      const maxY = Math.max(...diagram.map((e: any) => e.y + (e.height ?? 0)));
      const dx = ex - minX, dy = ey + 70 - minY;
      const group = `explain-${Date.now().toString(36)}`;
      const moved = diagram.map((e: any) => ({ ...e, x: e.x + dx, y: e.y + dy, groupIds: [...(e.groupIds ?? []), group] }));
      const labels = convertToExcalidrawElements([
        { type: "text", x: ex, y: ey, text: title, fontSize: 32 } as any,
        ...(summary.length ? [{ type: "text", x: ex, y: maxY + dy + 40, text: summary.map((s) => `• ${s}`).join("\n"), fontSize: 18 } as any] : []),
      ], { regenerateIds: true }).map((e: any) => ({ ...e, groupIds: [group] }));
      a.updateScene({ elements: [...a.getSceneElements(), ...labels, ...moved] });
      if (parsed.files) a.addFiles(Object.values(parsed.files));
      a.scrollToContent([...labels, ...moved], { fitToContent: true, animate: true });
    },
  }), []);

  return (
    <div ref={host} className="board-dropzone" onPointerMove={(e) => { pointer.current = { clientX: e.clientX, clientY: e.clientY }; }}
      onDragOverCapture={(e) => { if ([...e.dataTransfer.types].some((t) => t === "text/uri-list" || t === "text/html" || t === "text/asset")) e.preventDefault(); }}
      onDropCapture={(e) => {
        const asset = e.dataTransfer.getData("text/asset");
        if (asset) {
          // a tile dragged from the Library / Studio gallery
          e.preventDefault(); e.stopPropagation();
          if (!/\.(png|jpe?g|webp|gif|avif|svg)$/i.test(asset)) { window.dispatchEvent(new CustomEvent("bwos:board-error", { detail: "Only pictures can go on a board" })); return; }
          const at = { clientX: e.clientX, clientY: e.clientY };
          fetch(assetUrl(asset)).then((r) => { if (!r.ok) throw new Error(`couldn't open ${asset}`); return r.blob(); })
            .then((b) => placeWebImage(b, at)).catch((err) => window.dispatchEvent(new CustomEvent("bwos:board-error", { detail: err.message })));
          return;
        }
        const url = imageUrlFrom(e.dataTransfer);
        if (!url) return; // files and everything else: Excalidraw's own drop
        e.preventDefault();
        e.stopPropagation();
        placeWebImage(url, { clientX: e.clientX, clientY: e.clientY });
      }}>
    {fetching && <div className="board-fetching">Bringing the picture in…</div>}
    <Excalidraw
      excalidrawAPI={(a: API) => { api.current = a; }}
      initialData={initial as any}
      theme={theme}
      name={id}
      UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false } }}
      onChange={(els: readonly any[], appState: any, files: any) => {
        if (onSelectImages) {
          const sel = appState?.selectedElementIds ?? {};
          const n = els.filter((e: any) => sel[e.id] && e.type === "image" && !e.isDeleted).length;
          if (n !== selImages.current) { selImages.current = n; onSelectImages(n); }
        }
        const v = version(els, files);
        if (v === last.current) return; // cursor moves and selections aren't edits
        last.current = v;
        onChange(serializeAsJSON(els as any, appState, files, "local"));
      }}
    />
    </div>
  );
});
