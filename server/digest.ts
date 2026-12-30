// Jade's Daily Digest — read-only view of what her Hermes cron job actually delivered each day
// (config.content.digest.dir: one <YYYY-MM-DD_HH-MM-SS>.md per run). This is a stored daily digest, not a live
// feed: items are whatever she wrote that morning, with the links she gave. Nothing here is invented or refreshed.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.ts";
import * as U from "./unfurl.ts";
import { normalizeUrl } from "./urls.ts";

export type DigestItem = { n: number; title: string; summary: string; links: { text: string; url: string }[] };
export type DigestRun = {
  file: string; date: string; ranAt: string; state: "ok" | "silent" | "failed" | "empty";
  headline: string; intro: string; taste: string; skip: string; items: DigestItem[]; markdown: string;
};

// Jade ends each digest with "Taste read", "Skip / low priority" and "Saved note" — as bold labels, headings, or
// "Label:" lines. Only those exact shapes count, so an ordinary sentence starting with "Skip…" stays in its pick.
const LABEL = "(taste read|skip\\s*\\/\\s*low priority|low priority|skip|saved notes?)";
const FOOTERS = [
  new RegExp(`^\\s{0,3}#{1,3}\\s*${LABEL}\\s*:?\\s*$`, "i"),
  new RegExp(`^\\s{0,3}(?:\\*\\*|\`)${LABEL}\\s*:?\\s*(?:\\*\\*|\`)\\s*:?\\s*(.*)$`, "i"),
  new RegExp(`^${LABEL}\\s*:\\s*(.*)$`, "i"),
];
const footerMatch = (l: string) => { for (const re of FOOTERS) { const m = l.match(re); if (m) return [m[0], m[1], m[2] ?? ""] as const; } return null; };

const LINK = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
const plain = (s: string) => s.replace(LINK, "$1").replace(/\*\*|__|\*|_|`/g, "").replace(/\s+/g, " ").trim();

export function parseRun(file: string, text: string): DigestRun {
  const m = file.match(/^(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})-(\d{2})/);
  const date = m ? m[1] : file.slice(0, 10);
  const ranAt = m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}Z` : "";
  const i = text.indexOf("## Response");
  const response = (i >= 0 ? text.slice(i + "## Response".length) : "").trim();
  const base = { file, date, ranAt, markdown: response };
  const none = { taste: "", skip: "" };
  if (!response) return { ...base, ...none, state: "empty", headline: "", intro: "", items: [] };
  if (/^\[SILENT\]/.test(response)) return { ...base, ...none, state: "silent", headline: "Nothing new that day", intro: "", items: [] };
  if (/^\[CRON_FAILURE\]/.test(response)) return { ...base, ...none, state: "failed", headline: "The run failed", intro: plain(response.replace(/^\[CRON_FAILURE\]\s*/, "")).slice(0, 600), items: [] };

  const lines = response.split("\n");
  const headline = plain((lines.find((l) => /^#\s/.test(l)) ?? "").replace(/^#+\s*/, ""));
  const items: DigestItem[] = [];
  let cur: { n: number; lines: string[] } | null = null;
  const introLines: string[] = [];
  const foot: Record<string, string[]> = { taste: [], skip: [], saved: [] };
  let section: "body" | "taste" | "skip" | "saved" = "body";
  for (const l of lines) {
    const f = footerMatch(l);
    if (f) {
      if (cur) { items.push(toItem(cur)); cur = null; }
      const k = f[1].toLowerCase();
      section = k.startsWith("taste") ? "taste" : k.startsWith("saved") ? "saved" : "skip";
      if (f[2]) foot[section].push(f[2]);
      continue;
    }
    // "1. **Title**", "**1. Title**" and "### 1. Title" all start a pick (Jade's format varies day to day)
    const start = l.match(/^\s{0,3}(\d+)\.\s+(.*)$/) ?? l.match(/^\s{0,3}\*\*(\d+)\.\s+(.+?)\*\*\s*$/) ?? l.match(/^#{2,4}\s+(\d+)\.\s+(.*)$/);
    if (start && section === "body") { if (cur) items.push(toItem(cur)); cur = { n: Number(start[1]), lines: [start[2]] }; continue; }
    if (/^#{1,3}\s/.test(l)) { if (cur) { items.push(toItem(cur)); cur = null; } if (section !== "body") section = "body"; continue; }
    if (section !== "body") { foot[section].push(l); continue; }
    if (cur) cur.lines.push(l);
    else if (!/^\*\*.*\*\*\s*$/.test(l.trim())) introLines.push(l);
  }
  if (cur) items.push(toItem(cur));
  return {
    ...base, state: items.length ? "ok" : "empty", headline, intro: plain(introLines.join(" ")).slice(0, 800),
    taste: plain(foot.taste.join(" ")).slice(0, 600), skip: plain(foot.skip.join(" ").replace(/^\s*[-*]\s+/gm, "· ")).slice(0, 600), items,
  };
}

function toItem(c: { n: number; lines: string[] }): DigestItem {
  const first = c.lines[0];
  const bold = first.match(/\*\*(.+?)\*\*/);
  const title = plain(bold ? bold[1] : first).replace(/^[\p{Extended_Pictographic}️\s]+/u, "");
  const all = c.lines.join("\n");
  const links = [...all.matchAll(LINK)].map((x) => ({ text: plain(x[1]), url: x[2] }));
  // bare URLs too ("**YouTube:** https://…"): label them by what precedes them on the line, else by host
  for (const line of c.lines) {
    const bare = line.replace(LINK, "");
    for (const m of bare.matchAll(/https?:\/\/[^\s)>\]]+/g)) {
      const url = m[0].replace(/[.,;]+$/, "");
      if (links.some((l) => l.url === url)) continue;
      const label = plain(bare.slice(0, m.index)).replace(/[:·•\-\s]+$/, "").split(/[·•|]/).pop()?.trim();
      let host = url;
      try { host = new URL(url).host.replace(/^www\./, ""); } catch {}
      links.push({ text: label && label.length <= 40 ? label : host, url });
    }
  }
  // the links are listed separately, so the summary skips source lines ("**Reddit:** [Discussion](…) · […](…)") and bare URLs
  const isSourceLine = (l: string) => /^\s*\*\*[^*]{2,30}:\*\*/.test(l) && /https?:\/\//.test(l);
  const rest = c.lines.slice(1).filter((l) => !isSourceLine(l)).map((l) => l.replace(LINK, "$1").replace(/https?:\/\/[^\s)>\]]+/g, "")).join(" ");
  return { n: c.n, title: title.slice(0, 300), summary: plain(rest).replace(/\s*[·•|]\s*(?=[·•|]|$)/g, "").trim().slice(0, 1200), links: links.slice(0, 8) };
}

/** The newest morning that brought picks, for the phone: previews already fetched come along, and none is ever fetched. */
export function latest() {
  const { runs: all, name } = stored(4), run = all.find((r) => r.state === "ok");
  if (!run) return null;
  const items = run.items.map((i) => ({ ...i, url: i.links[0] ? normalizeUrl(i.links[0].url) : "" })).filter((i) => i.url);
  const prev = U.cached(items.map((i) => i.url));
  return { name, date: run.date, items: items.map((i) => ({ ...i, preview: prev[i.url] ?? null })) };
}

export function runs(limit = 14) {
  const { runs: out, ...about } = stored(limit);
  // previews for each pick's main link (fetched in the background the first time)
  const prev = U.previews(out.flatMap((r) => r.items.map((i) => (i.links[0] ? normalizeUrl(i.links[0].url) : ""))).filter(Boolean));
  return { ...about, runs: out.map((r) => ({ ...r, items: r.items.map((i) => { const u = i.links[0] ? normalizeUrl(i.links[0].url) : ""; return { ...i, url: u, preview: prev[u] ?? null }; }) })) };
}

function stored(limit: number) {
  const { dir, name } = config.content.digest;
  if (!dir) return { configured: false, available: false, dir: "", name, runs: [] as DigestRun[] };
  if (!existsSync(dir)) return { configured: true, available: false, dir, name, runs: [] as DigestRun[] };
  const files = readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}_.*\.md$/.test(f)).sort().reverse().slice(0, limit);
  const out: DigestRun[] = [];
  for (const f of files) {
    try {
      const p = join(dir, f);
      if (statSync(p).size > 2_000_000) continue;
      out.push(parseRun(f, readFileSync(p, "utf8")));
    } catch {}
  }
  return { configured: true, available: true, dir, name, runs: out };
}
