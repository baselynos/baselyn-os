// Pronunciation is a rendering preference. Only a copy for the local voice
// passes through this step, after the normal message/privacy checks.
export type Pronunciation = { name: string; say: string };
const clean = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ');
const valid = (s: string) => /^[\p{L}\p{M} ’'-]{1,48}$/u.test(s) && /\p{L}/u.test(s);
const key = (s: string) => clean(s).replace(/’/g, "'").toLowerCase();

export function pronunciations(value: unknown): Pronunciation[] {
  if (!Array.isArray(value)) return [];
  const items = new Map<string, Pronunciation>();
  for (const row of value.slice(0, 32)) {
    if (typeof row?.name !== 'string' || typeof row.say !== 'string') continue;
    const name = clean(row.name), say = clean(row.say);
    if (valid(name) && valid(say)) items.set(key(name), { name, say });
  }
  return [...items.values()];
}

export function changeName(rows: Pronunciation[], name: string, say: string, editing?: string) {
  const next = pronunciations([{ name, say }])[0];
  if (!next) return null;
  const rest = rows.filter((r) => key(r.name) !== key(editing ?? name));
  if (rest.length >= 32 || rest.some((r) => key(r.name) === key(name))) return null;
  return [...rest, next];
}

// The allowlist above excludes metacharacters. Longest name wins and a
// replacement is never processed a second time (even with circular entries).
// `stock`: the owner's own OS (config instance.stock), where the names of the owner's other apps are said right too.
export function spokenAs(text: string, saved: unknown, stock = false) {
  const rows = pronunciations(saved);
  for (const [name, say] of [['Baselyn', 'base line'], ...(stock ? [['Chalklyn', 'chalk line'], ['Redlyn', 'red line']] : [])]) {
    if (!rows.some((r) => key(r.name) === key(name))) rows.push({ name, say });
  }
  rows.sort((a, b) => b.name.length - a.name.length);
  const lookup = new Map(rows.map((r) => [key(r.name), r.say]));
  const names = rows.map((r) => r.name.replace(/['’]/g, "['’]").replace(/ /g, '\\s+')).join('|');
  const word = new RegExp('(^|[^\\p{L}\\p{M}\\p{N}_])(' + names + ')(?![\\p{L}\\p{M}\\p{N}_])', 'giu');
  return text.normalize('NFC').replace(word, (_, before, name) => before + (lookup.get(key(name)) ?? name));
}
