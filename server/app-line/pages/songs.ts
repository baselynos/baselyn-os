// Songs on the phone: the songs made, newest first. Read-only.
//   ""            every song: its title, style, length, when      song/<id>   one song: its takes (they play in the
//                                                                             app's viewer), its facts and its lyrics
// It reads the Songs screen's own list and the takes filed in the Library. Nothing here makes a song or asks the
// song service anything.
import * as songs from "../../songs.ts";
import { card, count, cut, definePage, doc, fail, fields, file, finder, lookup, pathTo, row, say, section, slice, text, to } from "./kit.ts";
import { length, libraryRef, maker } from "./media.ts";

type Song = songs.SongJob;
const STATE: Record<Song["status"], string> = { writing: "Writing the words", queued: "Waiting its turn", running: "Being made now", saving: "Being saved", done: "", failed: "Did not finish" };
const dot = (song: Song) => song.status === "done" ? "good" as const : song.status === "failed" ? "alert" as const : "live" as const;
const newest = () => songs.list().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
const language = new Intl.DisplayNames(["en"], { type: "language" });
const sungIn = (code: string) => { try { return language.of(code) ?? ""; } catch { return ""; } };

function list(q: string, cursor: string | null) {
  const has = finder(q), all = newest().filter((song) => has(song.title, song.style, song.description, song.lyrics));
  const { rows, next } = slice(all, cursor, 40), going = all.filter((song) => song.status !== "done" && song.status !== "failed").length;
  return doc("Songs", [!cursor && rows.length ? section(q ? "Found" : "Newest First", all.length) : null, ...rows.map((song) => row(cut(song.title || "Untitled", 90), {
    lead: { dot: dot(song) }, ...(song.status === "failed" ? { tone: "alert" as const } : {}),
    sub: [cut(song.style || song.description, 70), length(song.outputs[0]?.seconds ?? song.seconds), song.outputs.length > 1 ? count(song.outputs.length, "take") : ""].filter(Boolean).join(" · "),
    value: STATE[song.status] || say.dayOfInstant(song.createdAt), open: to.path(pathTo("song", song.id)),
  }))], { sub: [count(all.length, "song"), going ? `${going} being made` : ""].filter(Boolean).join(" · "), search: { hint: "Find a song" },
    empty: q ? "No song matches that." : "No songs yet. Make one in Songs on your OS.", next, ...(going ? { every: 30 } : {}) });
}

async function one(id: string, ctx: Parameters<typeof libraryRef>[0]) {
  const song = lookup(newest().find((item) => item.id === id), "That song is no longer in Songs.");
  const takes = await Promise.all(song.outputs.map(async (take) => ({ take, ref: await libraryRef(ctx, take.path) })));
  const sung = song.outputs[0], lyrics = (sung?.lyrics ?? song.lyrics).trim();
  return doc(cut(song.title || "Untitled", 90), [
    song.status === "failed" ? card("This song did not finish", { tone: "alert", body: "Open Songs on your OS to see what went wrong." }) : null,
    STATE[song.status] && song.status !== "failed" ? text(STATE[song.status] + ".", "quiet") : null,
    ...(takes.length ? [section("Takes", takes.length), ...takes.map(({ take, ref }) => ref
      ? file(ref, [`Take ${take.take}`, length(take.seconds)].filter(Boolean).join(" · "))
      : text(`Take ${take.take} is no longer in your Library, or cannot be opened from the phone.`, "quiet"))] : []),
    fields({ label: "Style", value: cut(sung?.caption ?? song.style, 400) }, { label: "Length", value: length(sung?.seconds ?? song.seconds) },
      { label: "Tempo", value: (sung?.bpm ?? song.bpm) ? `${sung?.bpm ?? song.bpm} beats a minute` : "" }, { label: "Key", value: sung?.key ?? song.key },
      { label: "Sung in", value: song.instrumental ? "" : sungIn(song.language) }, { label: "When", value: say.when(song.createdAt) }, { label: "Asked for by", value: maker(song.by) }),
    ...(song.mode === "describe" && song.description.trim() ? [section("What Was Asked For"), text(cut(song.description, 1500))] : []),
    section("Lyrics"), text(song.instrumental ? "No words: this one is instrumental." : lyrics || "The words are not written yet.", song.instrumental || !lyrics ? "quiet" : undefined),
  ], { sub: [length(sung?.seconds ?? song.seconds), say.dayOfInstant(song.createdAt)].filter(Boolean).join(" · "), ...(STATE[song.status] && song.status !== "failed" ? { every: 30 } : {}) });
}

export default definePage({
  area: "songs",
  fact: () => ({ fact: count(songs.list().length, "song") }),
  page(ctx) {
    const [kind, id, more] = ctx.parts;
    if (!kind) return list(ctx.q, ctx.cursor);
    if (kind === "song" && id && more === undefined) return one(id, ctx);
    return fail("not-found", "That page is no longer there. Go back and open it again.");
  },
});
