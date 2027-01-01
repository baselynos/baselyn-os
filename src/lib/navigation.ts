const navCollator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
/** Sort a copy by the actual label, keeping ties stable and every row/property intact. */
export function alphabeticalNav<T extends { label: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => navCollator.compare(a.label, b.label));
}

/** Command/Home first when present; all other labels sorted alphabetically. */
export function homeFirstAlphabeticalNav<T extends { id: string; label: string }>(rows: readonly T[]): T[] {
  return [...rows.filter((row) => row.id === "command"), ...alphabeticalNav(rows.filter((row) => row.id !== "command"))];
}

/** A bar saved before a view came along gets it right after the one it belongs beside. Anywhere the owner already has it wins. */
export function seedAfter<T extends string>(bar: { top: T[]; bottom: T[] }, ids: readonly T[], beside: T): { top: T[]; bottom: T[] } {
  const fresh = ids.filter((id) => !bar.top.includes(id) && !bar.bottom.includes(id));
  const row = bar.bottom.includes(beside) && !bar.top.includes(beside) ? "bottom" : "top", at = bar[row].indexOf(beside);
  return fresh.length ? { ...bar, [row]: bar[row].toSpliced(at < 0 ? bar[row].length : at + 1, 0, ...fresh) } : bar;
}
