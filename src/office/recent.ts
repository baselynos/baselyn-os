// The recent Office files and each kind's icon: for the palette as well as Office home.
import { useCallback, useEffect, useState } from "react";
import { FileSpreadsheet, FileText, FileType2, Presentation } from "lucide-react";
import { useStore } from "../lib/store";
import type { OfficeKind, OfficeRecent } from "../lib/office";
import { officeRecent } from "./open";

export const KIND_ICON: Record<OfficeKind, typeof FileText> = { doc: FileText, sheet: FileSpreadsheet, deck: Presentation, pdf: FileType2 };

/** Recent Office files, newest first; reloads when one is opened, saved or made. */
export function useOfficeRecent() {
  const { s } = useStore();
  const [rows, setRows] = useState<OfficeRecent[] | null>(null);
  const load = useCallback(() => { officeRecent().then(setRows).catch(() => setRows([])); }, []);
  useEffect(() => {
    load();
    const vis = () => document.visibilityState === "visible" && load();
    window.addEventListener("bwos:office", load);
    document.addEventListener("visibilitychange", vis);
    return () => { window.removeEventListener("bwos:office", load); document.removeEventListener("visibilitychange", vis); };
  }, [load, s.demo, s.active]);
  return { rows, reload: load };
}
