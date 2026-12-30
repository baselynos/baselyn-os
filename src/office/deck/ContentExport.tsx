// "Export" for a Content project's slide deck (views/content/slides.tsx): the same PowerPoint and PDF exporters Office
// decks use, handed straight to the browser as a download. Small; the exporters load when one is picked.
import { useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { toast, useStore } from "../../lib/store";
import { Button } from "../../components/ui";
import { openMenuFrom, type MenuItem } from "../../components/ContextMenu";
import { cleanFileName, officeOn } from "../../lib/office";
import type { DeckFile, Slide } from "../../lib/slides";
import { download } from "../file";

/** `more`: what else its owner can export to, at the end of the same menu (with Office off, that's the whole menu). */
export function ContentDeckExport({ title, slides, more = [] }: { title: string; slides: Slide[]; more?: MenuItem[] }) {
  const { d } = useStore();
  const [busy, setBusy] = useState<string | null>(null);
  const on = officeOn();
  if (!on && !more.length) return null;
  const deck: DeckFile = { app: "bwos-deck", version: 1, title, theme: "field", slides };
  const name = cleanFileName(title) || "slides";
  const run = async (what: string, fn: () => Promise<void>) => { setBusy(what); try { await fn(); } catch (e: any) { toast(d, e?.message ?? String(e), true); } finally { setBusy(null); } };
  const menu = (e: React.MouseEvent) => {
    openMenuFrom(e.currentTarget as HTMLElement, [
      ...(on ? [{ label: "PowerPoint, editable", note: "The words stay words", onClick: () => run("Making the PowerPoint file…", async () => { const [{ exportPptx }, { inlineImages }] = await Promise.all([import("./pptx-export"), import("./export")]); download(`${name}.pptx`, await exportPptx(await inlineImages(deck))); }) },
      { label: "PowerPoint, as pictures", note: "Looks exact", onClick: () => run("Drawing the slides…", async () => { const [{ exportPptx }, x] = await Promise.all([import("./pptx-export"), import("./export")]); download(`${name} (pictures).pptx`, await exportPptx(deck, await Promise.all((await x.slidePngs(deck)).map(x.asDataUrl)))); }) },
      { label: "PDF", note: "One slide a page", onClick: () => run("Drawing the slides…", async () => { const [{ picturesToPdf }, x] = await Promise.all([import("./pdf"), import("./export")]); download(`${name}.pdf`, await picturesToPdf(await Promise.all((await x.slidePngs(deck)).map(x.blobBytes)), title), "application/pdf"); }) }] : []),
      ...more,
    ], "Export", "end");
  };
  return <Button aria-haspopup="menu" disabled={!!busy || !slides.length} onClick={menu} title="PowerPoint or PDF, downloaded to this device" icon={busy ? <Loader2 size={13} className="spin" /> : <Download size={13} />}>{busy ?? "Export"}</Button>;
}
