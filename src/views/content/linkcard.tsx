// A link as a picture card, or as one line: its picture, its name and where it's from. Previews are fetched by the server
// and cached; until one arrives the card shows the bare link.
import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { previewImg, type Preview } from "../../lib/api";

export const fmtDuration = (s: number | null | undefined) => {
  if (!s) return "";
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};
export const fmtMinutes = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m` : `${Math.max(1, Math.round(s / 60))} min`);
export const fmtCount = (n: number | null | undefined) => (n == null ? "" : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K` : String(n));
export const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };

export function metaLine(p: Preview | null | undefined) {
  if (!p) return "";
  const bits: string[] = [];
  if (p.author && p.kind !== "x") bits.push(p.author);
  if (p.views != null) bits.push(`${fmtCount(p.views)} views`);
  if (p.score != null) bits.push(`${fmtCount(p.score)} points`);
  if (p.comments != null) bits.push(`${fmtCount(p.comments)} comments`);
  if (p.published) { const d = new Date(p.published); if (!isNaN(+d)) bits.push(d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" })); }
  return bits.join(" · ");
}

export function Thumb({ p, url, className = "" }: { p: Preview | null | undefined; url: string; className?: string }) {
  return (
    <span className={`lc-thumb ${className}`}>
      {p?.image ? <img src={previewImg(p.image)} alt="" loading="lazy" /> : <span className="lc-ph">{(p?.site || hostOf(url) || "link").replace(/^r\//, "r/").slice(0, 24)}</span>}
      {p?.durationSec ? <span className="lc-dur">{fmtDuration(p.durationSec)}</span> : null}
    </span>
  );
}

/** A saved link as a picture card: the picture, its name, one line, and its actions (`acts`) beside the name. */
export function LinkCard({ url, preview: p, pending, fallbackTitle, acts, children }: {
  url: string; preview: Preview | null | undefined; pending?: boolean; fallbackTitle?: string; acts?: ReactNode; children?: ReactNode;
}) {
  const title = p && !p.error && p.title && p.title !== url ? p.title : fallbackTitle || url;
  return (
    <div className="lc-card row-hover">
      <a href={url} target="_blank" rel="noreferrer noopener" tabIndex={-1} aria-hidden="true"><Thumb p={p} url={url} /></a>
      <div className="lc-body">
        <a className="list-row-main" href={url} target="_blank" rel="noreferrer noopener" title={[title, p?.description, metaLine(p)].filter(Boolean).join("\n")}>
          <span className="list-row-title">{title}</span>
          <span className="list-row-meta">{p?.site || hostOf(url)}{pending && !p ? <Loader2 size={10} className="spin" /> : null}</span>
        </a>
        {acts && <span className="row-acts">{acts}</span>}
      </div>
      {children}
    </div>
  );
}

/** A link in one line: its small picture, its name and where it's from (a post being answered, a source). */
export function LinkLine({ url, preview: p, fallbackTitle, lead }: { url: string; preview: Preview | null | undefined; fallbackTitle?: string; lead?: string }) {
  return (
    <a className="lc-line" href={url} target="_blank" rel="noreferrer noopener">
      <Thumb p={p} url={url} />
      <span className="list-row-main"><span className="list-row-title">{p && !p.error && p.title && p.title !== url ? p.title : fallbackTitle || hostOf(url) || url}</span>
        <span className="list-row-meta">{[lead, p?.site || hostOf(url)].filter(Boolean).join(" · ")}</span></span>
    </a>
  );
}
