// What a Library folder holds, as a hook: the pickers, the Studio tools and a project's page list files without loading
// the Library's own screen (views/library.tsx).
import { useEffect, useState } from "react";
import { useData } from "./data";
import type { Asset } from "./api";
import { ask, last } from "./answers";

// opts.projects: also these projects' Assets (folder "" = the library plus them, "~" = only them)
type AssetOptions = { recursive?: boolean; type?: string; generated?: boolean; limit?: number; projects?: string[]; sizes?: boolean };
export function useAssetListing(folder: string, opts: AssetOptions) {
  const { libraryRev } = useData();
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{ query: string; items: Asset[]; loading: boolean; error: string; loaded: boolean }>({ query: "", items: [], loading: true, error: "", loaded: false });
  const qs = new URLSearchParams({ folder, recursive: opts.recursive ? "1" : "0", type: opts.type ?? "all", generated: opts.generated ? "1" : "0", limit: String(opts.limit ?? 1500), ...(opts.projects ? { projects: opts.projects.join(",") } : {}), ...(opts.sizes ? { sizes: "1" } : {}) }).toString();
  useEffect(() => {
    let live = true;
    const url = `/os/api/library/list?${qs}`, had = last<Asset[]>(url);
    setState((s) => (s.query === qs ? { ...s, loading: true, error: "" } : { query: qs, items: had ?? [], loaded: !!had, loading: true, error: "" }));
    ask<Asset[]>(url)
      .then((items) => { if (live) setState({ query: qs, items, loading: false, error: "", loaded: true }); })
      .catch((e) => { if (live) setState((s) => ({ ...s, loading: false, error: e.message || "Library unavailable" })); });
    return () => { live = false; };
  }, [qs, libraryRev, retry]);
  return { ...(state.query === qs ? state : { items: [], loading: true, error: "", loaded: false }), retry: () => setRetry((n) => n + 1) };
}
export function useAssets(folder: string, opts: AssetOptions) { return useAssetListing(folder, opts).items; }
