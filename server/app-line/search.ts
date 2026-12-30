import { SERVER_ADDONS } from "../../addons/server.ts";
import { isFeatureKey } from "../../src/lib/instance-defs.ts";
import { matcher, parseTerms, snippet } from "../../src/lib/crew-find.ts";
import * as crewSearch from "../crew-search.ts";
import * as features from "../features.ts";
import * as jot from "../jot.ts";
import { redact } from "../redact.ts";
import { fileCatalog } from "./file-catalog.ts";
import type { LineFiles } from "./files.ts";
import { fail, iso, pageOffset, requireOn } from "./shared.ts";
import { SOURCES, sourceOf, roster, defaultTalkFlags, visiblePhoneText, type LineTalks } from "./talks.ts";
import { jotFiles, jotItem } from "./jots.ts";
import type { Hit, Methods, Talk } from "./protocol/messages.ts";

const PAGE = 30;
export const searchOn = () => features.on("crewSearch") || features.on("jot") || features.on("files") || notesOn();
const notesSources = () => SERVER_ADDONS.filter((addon) => addon.phoneNotes && isFeatureKey(addon.id) && features.on(addon.id));
export const notesOn = () => notesSources().length > 0;

function marked(text: string, re: RegExp | null) {
  let value = "";
  const marks: [number, number][] = [];
  for (const [part, match] of snippet(redact(text), re)) {
    if (match) marks.push([value.length, value.length + part.length]);
    value += part;
  }
  return { snippet: value, marks };
}
function dateLimit(value: unknown, end = false) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) fail("failed", "Choose a valid date to search.");
  return Date.parse(value) + (end && /^\d{4}-\d{2}-\d{2}$/.test(value) ? 86_399_999 : 0);
}

export function makeSearch(talks: LineTalks, files: LineFiles) {
  const fileRows = fileCatalog();
  return async function search(p: Methods["search"]["p"], device: string, signal?: AbortSignal): Promise<Methods["search"]["r"]> {
    requireOn(searchOn());
    const q = typeof p.q === "string" ? p.q.slice(0, 240) : "";
    const terms = parseTerms(q), re = matcher(terms);
    const offset = pageOffset(p.cursor), counts = { talk: 0, file: 0, note: 0, jot: 0 };
    if (!terms.length) return { hits: [], counts, next: null };
    const include = (kind: Hit["kind"]) => !Array.isArray(p.in) || p.in.includes(kind);
    const matches = (text: string) => terms.every((term) => text.toLowerCase().includes(term.toLowerCase()));
    // The search answers under the pages' own rule: a hit is one whose words AS SHOWN have what was typed. Something
    // found only inside a part the phone is never shown (a key in a message, in a note) is not a hit and is not
    // counted, so neither a hit nor a count can tell what a covered part holds.
    const hidden = (raw: string) => { const shown = redact(raw); return shown !== raw && !matches(shown); };
    const since = dateLimit(p.since), until = dateLimit(p.until, true);
    if (since !== undefined && until !== undefined && since > until) fail("failed", "Choose an end date after the start date.");
    const dateMatches = (date: string) => {
      const time = Date.parse(date);
      return (since === undefined || time >= since) && (until === undefined || time <= until);
    };
    const secondary: (() => Hit | null | Promise<Hit | null>)[] = [];
    const profiles = roster();
    let hits: Hit[] = [];
    if (include("talk") && features.on("crewSearch")) {
      const keys = new Set(talks.appKeys());
      const sources = p.source && p.source !== "app" && p.source !== "other"
        ? Object.keys(SOURCES).filter((key) => SOURCES[key].id === p.source) : undefined;
      if (p.source === "os") sources?.push("room");
      const excludedSources = p.source === "other"
        ? [...Object.keys(SOURCES).filter((key) => SOURCES[key].id !== "other"), "room"] : undefined;
      const result = crewSearch.findMessages(terms, {
        profiles: profiles.filter((agent) => !p.agent || p.agent === agent.id).map((agent) => agent.id),
        rooms: features.on("rooms") && !p.agent && (!p.source || p.source === "os"), appKeys: [...keys],
        appOnly: p.source === "app", withoutApp: !!p.source && p.source !== "app", sources, excludedSources, offset, limit: PAGE,
        since: since === undefined ? undefined : since / 1000, until: until === undefined ? undefined : until / 1000,
      });
      counts.talk = result.count;
      hits = result.rows.flatMap((row): Hit[] => {
        const isRoom = row.kind === "room", id = isRoom ? `room:${row.sid}` : row.key;
        const agent = row.profile ?? profiles[0]?.id;
        if (!agent) return [];
        const source = isRoom ? { id: "os" as const, label: "Crew room" } : sourceOf(keys.has(id) ? "bwapp" : row.source);
        if (p.source && source.id !== p.source) return [];
        if (hidden(visiblePhoneText(row.text))) { counts.talk = Math.max(0, counts.talk - 1); return []; }
        const updated = iso(row.lastAt ?? row.startedAt);
        const talk: Talk = talks.decorate({ id, agent, title: redact(row.title || source.label), updated, ...defaultTalkFlags(updated),
          lastLine: "", source, pinned: false, canReply: !isRoom && ["os", "app"].includes(source.id), project: null });
        const excerpt = crewSearch.forwardExcerpt(row.forwarded, re);
        const hit = marked(excerpt?.text ?? files.words(visiblePhoneText(row.text)).prose, re);
        // The older phone still draws its owner label. Carry the source inside the excerpt that opens the card.
        if (excerpt?.source) {
          const label = excerpt.source + " — ";
          hit.snippet = label + hit.snippet;
          hit.marks = hit.marks.map(([start, end]) => [start + label.length, end + label.length]);
        }
        return [{ kind: "talk", talk, message: isRoom ? row.mid : id + ":" + row.mid, at: iso(row.at), from: row.from, ...hit }];
      });
    }
    if (!p.agent && !p.source) {
      if (include("file") && features.on("files")) {
        const rows = await fileRows();
        signal?.throwIfAborted();
        for (const row of rows) {
          if (!dateMatches(row.at) || !matches(redact(row.title))) continue;
          secondary.push(async () => {
            const file = await files.catalogReference(row.src, device);
            return file ? { kind: "file", file, at: row.at, ...marked(row.title, re) } : null;
          });
        }
        counts.file = secondary.length;
      }
      if (include("note") && notesOn()) {
        const notes = (await Promise.all(notesSources().map((source) => source.phoneNotes!(q).catch(() => [])))).flat();
        signal?.throwIfAborted();
        for (const note of [...notes].sort((a, b) => b.at.localeCompare(a.at))) {
          const source = { doc: note.path, from: note.from };
          if (!dateMatches(note.at) || hidden([note.title, note.text].join(" "))) continue;
          secondary.push(async () => {
            const file = await files.noteReference(source, device);
            return file ? { kind: "note", file, title: redact(note.title), where: redact(note.where), at: iso(note.at),
              ...marked([note.title, note.text].join(" "), re) } : null;
          });
          counts.note++;
        }
      }
      if (include("jot") && features.on("jot")) {
        const rows = [...jot.list({ limit: 2000 }).items, ...jot.list({ kind: "archive", limit: 2000 }).items]
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        for (const row of rows) {
          if (row.kind === "clip" || !dateMatches(row.updatedAt) || !matches(redact(row.text))) continue;
          secondary.push(() => ({ kind: "jot", item: jotItem(row, jotFiles(files, device)), ...marked(row.text, re) }));
          counts.jot++;
        }
      }
    }
    if (hits.length < PAGE) {
      const from = Math.max(0, offset - counts.talk);
      const page = await Promise.all(secondary.slice(from, from + PAGE - hits.length).map((hit) => hit()));
      signal?.throwIfAborted();
      hits.push(...page.filter((hit) => hit !== null));
    }
    return { hits, counts, next: offset + PAGE < Object.values(counts).reduce((n, count) => n + count, 0) ? String(offset + PAGE) : null };
  };
}
