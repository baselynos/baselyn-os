// Songs, written back: the owner changes a song's name, artist, album, track number, year or genre in the Songs database
// (Pages), and the MP3 gets the same words. The database itself and the way in from Music are server/pages-music.ts.
//
//   the row is saved in Pages first, always → then each Music song that belongs to the row is retagged, one edit at a time
//
// What it holds to:
// - Only the owner's own save comes here (PATCH /os/api/pages/:id). Bringing songs in, a sync and an agent never do.
// - Only the songs tied to the row (a row can have a few: the same song on two lists). Never looked up by name, so two
//   songs called the same are safe from each other.
// - A value an MP3 has no room for is turned down before anything is saved. Anything that goes wrong later leaves the row
//   as the owner typed it, says which MP3 didn't get it, and is sent again when the owner enters it again.
// - Music does the writing (server/music.ts updateTrack): it changes the tags that differ and nothing else in the file.
import * as pages from "./pages.ts";
import { SONG_COLUMN, missing, plainWords, setMissing, songRow, songsOfRow, showMusic } from "./pages-music.ts";
import { cleanValue, plainText, type Prop, type PropType, type Value } from "../src/lib/pages-model.ts";

type Rec = Record<string, any>;
const no = (message: string) => Object.assign(new Error(message), { code: 400 });

/** One column that is also a tag. `read`: the cell as the plain value the two sides are compared by ("" or null: empty).
 *  `refuse`: why an MP3 has no room for it. `tag`: the same value the way Music keeps it. */
type TagColumn = { field: string; type: PropType; read: (v: Value | null, prop: Prop) => string | number | null; refuse: (v: string | number | null, name: string) => string | null; tag?: (v: string | number | null) => unknown };
const LONGEST = 200; // characters Music keeps of a tag
const tooLong = (v: string | number | null, name: string) => (String(v ?? "").length > LONGEST ? `An MP3 keeps up to ${LONGEST} characters of ${name}. Make it shorter.` : null);
const words = (field: string, needed = false): TagColumn => ({
  field, type: "text", read: (v) => plainWords(plainText(String(v ?? ""))),
  refuse: (v, name) => (needed && !v ? `${name} can't be empty while this song is in Music: it's the title in its MP3.` : tooLong(v, name)),
});
const number = (field: string, low: number, high: number, say: string, tag?: TagColumn["tag"]): TagColumn => ({
  field, type: "number", tag, read: (v) => (typeof v === "number" ? v : null),
  refuse: (v, name) => (v === null || (Number.isInteger(v) && Number(v) >= low && Number(v) <= high) ? null : `${name} goes into the MP3, so it has to be ${say}, or empty.`),
});
const TAGS = new Map<string, TagColumn>([
  [SONG_COLUMN.song, words("title", true)],
  [SONG_COLUMN.artist, words("artist")],
  [SONG_COLUMN.albums, words("album")],
  [SONG_COLUMN.track, number("track", 1, 999, "a whole number from 1 to 999")],
  // the years Music reads; it keeps one as text
  [SONG_COLUMN.year, number("year", 1800, 2099, "a year from 1800 to 2099", (v) => String(v ?? ""))],
  [SONG_COLUMN.genre, {
    field: "genre", type: "multi", refuse: tooLong,
    read: (v, prop) => { const picked = new Set(Array.isArray(v) ? v : []); return [...picked].flatMap((id) => prop.options?.filter((o) => o.id === id).map((o) => plainWords(o.name)) ?? []).join("; "); },
  }],
]);

type Edit = { row: string; columns: string[]; tags: Rec };
/** What of this save belongs in the MP3s, or null when nothing does. Throws (400) on a value that can't go in one. */
function editOf(rowId: string, values: unknown): Edit | null {
  if (!values || typeof values !== "object" || Array.isArray(values)) return null;
  const row = songRow(rowId);
  if (!row || !row.tracks.length) return null;
  const owed = missing(row.id), edit: Edit = { row: row.id, columns: [], tags: {} };
  for (const prop of row.props) {
    const as = TAGS.get(prop.id);
    // (a column the owner turned into another kind is no longer the tag)
    if (!as || as.type !== prop.type || !Object.hasOwn(values, prop.id)) continue;
    const typed = (values as Rec)[prop.id], cleared = typed === null || typed === "";
    const clean = cleared ? null : cleanValue(prop, typed);
    // Pages would quietly empty the cell for a value it can't read; here that would empty the tag too
    if (clean === undefined) throw no(as.type === "number" ? as.refuse(NaN, prop.name)! : `${prop.name} can't be that.`);
    const now = as.read(clean, prop), same = now === as.read(row.vals[prop.id] ?? null, prop);
    // Nothing new to say, unless the last try didn't arrive. A number entered again is sent: it's how the owner puts right
    // an MP3 whose number was changed elsewhere (and Music writes nothing when the MP3 has it already).
    if (same && !owed.includes(prop.id) && (as.type !== "number" || now === null)) continue;
    const why = as.refuse(now, prop.name);
    if (why) throw no(why);
    edit.columns.push(prop.id);
    edit.tags[as.field] = as.tag ? as.tag(now) : now;
  }
  return edit.columns.length ? edit : null;
}

export type Written = { list: string; track: string; title: string };
export type WriteBack = { saved: Written[]; missed: (Written & { why: string })[]; message: string | null };

async function write(edit: Edit): Promise<WriteBack> {
  const saved: WriteBack["saved"] = [], missed: WriteBack["missed"] = [];
  const { m, songs } = await songsOfRow(edit.row);
  if (!songRow(edit.row)) return { saved, missed, message: null }; // in the trash by now
  const listName = new Map(m.all().map((l) => [l.id, l.name]));
  // Songs by the MP3 they really are: two lists can look at one folder. The first to be written can move the file (its
  // name has the track number in it), and then the others' entries no longer lead to it.
  const files = new Map<string, typeof songs>();
  for (const t of songs) { const at = m.realFileOf(t.list, t.id) ?? `no file: ${t.id}`; files.set(at, [...(files.get(at) ?? []), t]); }
  for (const [at, same] of files) {
    let gone = false;
    for (const t of same) {
      const who = { list: listName.get(t.list) ?? "", track: t.id, title: t.title || "Untitled" };
      const wait = gone ? "it shares its MP3 with a song that just moved it to match. Look for New Songs on its list finds it again"
        : t.check?.state === "moved" && t.state === "done" ? "its MP3 was moved by hand. Put it right in Music first"
        : t.state === "downloading" || t.replacing ? "its MP3 is being downloaded. Wait for it to finish" : null;
      try {
        if (wait) throw new Error(wait);
        await m.updateTrack(t.list, t.id, edit.tags);
        saved.push(who);
        gone = !at.startsWith("no file: ") && m.realFileOf(t.list, t.id) !== at;
      } catch (e: any) { missed.push({ ...who, why: String(e?.message ?? e) }); }
    }
  }
  return { saved, missed, message: missed.length ? told(missed.map((x) => `“${x.title}”${x.list ? ` (${x.list})` : ""}: ${x.why}`)) : null };
}
const told = (each: string[]) => `Saved here, but the MP3 didn't get it. ${each.map((x) => x.replace(/\.?$/, ".")).join(" ")} Enter it again to try again.`;

// One edit at a time, in the order they were saved: the last thing the owner typed is what the MP3 ends up with.
let turn: Promise<unknown> = Promise.resolve();
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const mine = turn.then(job);
  turn = mine.catch(() => {});
  return mine;
}

/** The owner's save of any page or row. Everything but a song's row is an ordinary save; a song's row answers with how the
 *  MP3s went, in `music`. */
export async function save(id: string, input: Rec): Promise<Rec> {
  const edit = editOf(id, input?.values);
  const page = pages.update(id, input);
  if (!edit) return page;
  const music = await inTurn(async () => {
    const went = await write(edit).catch((e): WriteBack => ({ saved: [], missed: [], message: told([String(e?.message ?? e)]) }));
    setMissing(edit.row, edit.columns, !!went.message);
    if (went.saved.length) await showMusic(edit.row).catch(() => {}); // where the MP3 is now, on the row at once
    return went;
  });
  return { ...pages.get(id), music };
}
