// Which of the people who write to the agents is the owner, for the year recap: somebody else's messages are never in it.
// The count (server/recap-worker.ts) keeps every person as a fingerprint: of the account a chat was opened by ("u…"), and
// of the name a chat app put in front of a message where several people write ("n…"). "" is a place only the owner writes
// in (the OS, its phone app, a terminal). "?discord" is a private chat on Discord with nothing to say who's in it,
// "*discord" somebody in a shared one, and "*cli" a script that asked one thing in a terminal, who's never the owner.
//   • A name goes with the account that opens chats under it, so a new name on the same account is still the owner.
//   • The owner's account in an app is the one that goes by their name. With two people of that name, it's the one called
//     exactly that; when that doesn't settle it either, nobody's messages from that app are counted.
//   • Where nobody goes by their name, it's the only account that writes to the agents privately. With none that does, it's
//     the only one there is, as long as every name seen there is that account's too. Never "whoever wrote most".
//   • A message with nothing to say whose it is goes with the owner only where nobody else has ever been seen.
import type { DatabaseSync } from "node:sqlite";

/** Where nobody but the owner writes: these are no chat app's. */
export const APPLESS = new Set(["bwapp", "cli", "tui", "local", "api_server", "web", "desktop"]);
// person.own, for a name: 2 it's exactly the owner's, 1 it starts with it; for an account: 1 it writes privately
export const PEOPLE_SQL = `create table if not exists person (k text primary key, app text not null, own integer not null) without rowid;
  create table if not exists link (name text, id text, n integer not null, primary key (name, id)) without rowid;`;

/** Alex is "alex", "Alex P" and "Alex Price": a chat app shows a person by the name they gave it. */
export function called(name: string, owner: string): 0 | 1 | 2 {
  const plain = (s: string) => s.toLowerCase().trim(), first = (s: string) => plain(s).match(/[\p{L}\p{N}]+/u)?.[0] ?? "";
  return !first(owner) ? 0 : plain(name) === plain(owner) ? 2 : first(name) === first(owner) ? 1 : 0;
}

export function ownersOf(people: { k: string; app: string; own: number }[], links: { name: string; id: string; n: number }[]): Set<string> {
  const mine = new Set([""]), byName = Map.groupBy(links, (l) => l.name);
  for (const app of new Set(people.map((p) => p.app))) {
    if (!app) continue; // (a guest on the OS's own phone app stays a guest)
    const here = people.filter((p) => p.app === app), names = here.filter((p) => p.k[0] === "n"), account = new Map<string, string>();
    const linked = new Set<string>();
    for (const { k } of names) {
      const to = (byName.get(k) ?? []).sort((a, b) => b.n - a.n), all = to.reduce((sum, l) => sum + l.n, 0);
      if (to.length) linked.add(k);
      if (to.length && to[0].n >= all * 0.9) account.set(k, to[0].id); // (two accounts under one name: neither)
    }
    const alike = names.filter((p) => p.own), exact = alike.filter((p) => p.own === 2), theirs = exact.length ? exact : alike;
    const accounts = new Set(theirs.flatMap((p) => account.get(p.k) ?? [])), known = here.filter((p) => p.k[0] === "u"), writing = known.filter((p) => p.own);
    const alone = !writing.length && known.length === 1 && names.every((p) => account.get(p.k) === known[0].k) ? known : writing;
    const id = accounts.size === 1 ? [...accounts][0] : !alike.length && alone.length === 1 ? alone[0].k : null;
    if (id) { mine.add(id); for (const [name, to] of account) if (to === id) mine.add(name); }
    // a name with no account behind it anywhere: an older Hermes kept none
    const loose = theirs.filter((p) => !linked.has(p.k));
    if (loose.length === 1 && accounts.size < 2 && theirs.every((p) => p === loose[0] || mine.has(p.k))) mine.add(loose[0].k);
    const sure = here.filter((p) => p.k[0] === "n" || p.k[0] === "u");
    if (sure.length && sure.every((p) => mine.has(p.k))) { mine.add(`?${app}`); if (known.length) mine.add(`*${app}`); } // (nobody else is known there, and the owner is)
  }
  return mine;
}
const owners = (db: DatabaseSync) => ownersOf(db.prepare("select k, app, own from person").all() as { k: string; app: string; own: number }[], db.prepare("select name, id, n from link").all() as { name: string; id: string; n: number }[]);

/** The owner's year, put aside where the OS reads it (`settled`): what they said and what it set off, less everybody
 *  else's, and what the agents did. Worked out on the counting thread, all at once, so the OS never waits for it or sees
 *  half of it. In `tally`, whatever a person said or asked for has whose it was in front of its key ("nalex|2026-06-02"). */
export function settle(db: DatabaseSync) {
  const mine = owners(db);
  db.exec("begin");
  try {
    db.exec("create temp table if not exists mine (k text primary key); delete from mine; delete from settled");
    const put = db.prepare("insert into mine (k) values (?)");
    for (const k of mine) put.run(k);
    db.exec(`insert into settled select year, agent, kind, key, n from tally where instr(key, '|') = 0;
      insert into settled select year, agent, kind, substr(key, instr(key, '|') + 1) as what, case when kind in ('ask:late', 'ask:longest', 'work:minutes', 'work:steps') then max(n) else sum(n) end
        from tally where instr(key, '|') > 0 and substr(key, 1, instr(key, '|') - 1) in (select k from mine) group by year, agent, kind, what`);
    db.exec("commit");
  } catch (e) { db.exec("rollback"); throw e; }
}
