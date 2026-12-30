// Which database row is open in the side peek (views/pages/peek.tsx). A tiny store of its own so the database views can
// open a row without importing the editor (which imports them).
import { useSyncExternalStore } from "react";

let open: { db: string; row: string } | null = null;
const subs = new Set<() => void>();
export const openPeek = (db: string, row: string) => { open = { db, row }; subs.forEach((f) => f()); };
export const closePeek = () => { open = null; subs.forEach((f) => f()); };
export const usePeek = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => open);
