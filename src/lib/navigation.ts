const navCollator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
/** Sort a copy by the actual label, keeping ties stable and every row/property intact. */
export function alphabeticalNav<T extends { label: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => navCollator.compare(a.label, b.label));
}

/** Command/Home first when present; all other labels sorted alphabetically. */
export function homeFirstAlphabeticalNav<T extends { id: string; label: string }>(rows: readonly T[]): T[] {
  return [...rows.filter((row) => row.id === "command"), ...alphabeticalNav(rows.filter((row) => row.id !== "command"))];
}

// Seed only missing destinations; saved top/bottom placement and hidden choices win.
export function workspaceNav<T extends string>(top:T[], bottom:T[], hidden:T[], enabled:readonly T[]) {
  const present = new Set([...top, ...bottom, ...hidden]);
  const missing = enabled.filter(id => !present.has(id));
  if (!missing.length) return {top, bottom};
  const group = top.includes('files' as T) ? 'top' : bottom.includes('files' as T) ? 'bottom' : 'top';
  const items = group === 'top' ? top : bottom;
  const at = items.indexOf('files' as T);
  const next = [...items];
  next.splice(at < 0 ? next.length : at + 1, 0, ...missing);
  return group === 'top' ? {top:next, bottom} : {top, bottom:next};
}
