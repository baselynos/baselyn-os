// Pick a picture that's already in the Library, for a document or a slide (the newest images, filtered by name). It comes
// back scaled and as a data URL (images.ts), so the file that uses it stays self-contained.
import { useEffect, useState } from "react";
import { Images, Search } from "lucide-react";
import { Dialog } from "../components/Dialog";
import { EmptyLine, Loading } from "../components/ui";
import { api, assetUrl, thumbUrl, type Asset } from "../lib/api";
import { toPicture, type Picture } from "./images";

export function LibraryPicker({ onPick, onClose }: { onPick: (p: Picture, name: string) => void; onClose: () => void }) {
  const [items, setItems] = useState<Asset[] | null>(null);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api<Asset[]>("/os/api/library/list?folder=&recursive=1&type=image&generated=0&limit=300").then(setItems).catch((e) => { setItems([]); setErr(e.message); }); }, []);
  const pick = async (a: Asset) => {
    setBusy(a.path); setErr(null);
    try { onPick(await toPicture(await (await fetch(assetUrl(a.path))).blob()), a.name); onClose(); }
    catch (e: any) { setErr(e?.message ?? String(e)); setBusy(null); }
  };
  const shown = (items ?? []).filter((a) => !q || a.name.toLowerCase().includes(q.toLowerCase())).slice(0, 120);
  return (
    <Dialog title="A Picture from the Library" icon={<Images size={15} aria-hidden />} size="wide" onClose={onClose} bodyClassName="of-pick-body">
      <label className="search-field of-pick-find">
        <Search size={13} aria-hidden />
        <input className="input" type="search" aria-label="Filter by name" placeholder="Filter by name" value={q} onChange={(e) => setQ(e.target.value)} data-autofocus />
      </label>
      <div className="of-pick">
        {err && <div className="banner alert">{err}</div>}
        {!items && <Loading />}
        {items && !shown.length && <EmptyLine>No pictures{q ? " match" : " in the Library yet"}.</EmptyLine>}
        {shown.map((a) => (
          <button type="button" key={a.path} className="of-pick-tile" disabled={!!busy} title={a.name} onClick={() => pick(a)}>
            <img src={thumbUrl(a.path, 240)} alt="" loading="lazy" />
            <span className="ellipsis mono">{busy === a.path ? "Adding…" : a.name}</span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}
