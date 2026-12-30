// Keep edits until acknowledged. One request at a time, including across component unmount/remount. A newer edit
// to a field is never cleared by an older acknowledgement (even if the user types back to the same value).
export function pendingSave<P extends object, R>(initial: P, save: (patch: P) => Promise<R>, persist: (patch: P) => void) {
  let state = { pending: initial, saving: false, error: "", result: null as R | null };
  let version = 0;
  const versions = new Map<keyof P, number>();
  const listeners = new Set<() => void>();
  let flight: Promise<boolean> | null = null;
  const emit = (next: Partial<typeof state>) => { state = { ...state, ...next }; listeners.forEach((f) => f()); };
  return {
    snapshot: () => state,
    subscribe(f: () => void) { listeners.add(f); return () => { listeners.delete(f); }; },
    edit(patch: Partial<P>) {
      for (const k of Object.keys(patch) as (keyof P)[]) versions.set(k, ++version);
      const pending = { ...state.pending, ...patch };
      persist(pending); emit({ pending });
    },
    clear() { versions.clear(); persist({} as P); emit({ pending: {} as P, error: "" }); },
    flush(): Promise<boolean> {
      if (flight) return flight;
      if (!Object.keys(state.pending).length) return Promise.resolve(true);
      emit({ saving: true, error: "" });
      flight = (async () => {
        while (Object.keys(state.pending).length) {
          const body = state.pending, sent = new Map(versions);
          try {
            const result = await save(body);
            const pending = { ...state.pending };
            for (const k of Object.keys(body) as (keyof P)[]) if (versions.get(k) === sent.get(k)) { delete pending[k]; versions.delete(k); }
            persist(pending); emit({ pending, result });
          } catch (e) { emit({ error: e instanceof Error ? e.message : String(e) }); return false; }
        }
        return true;
      })().finally(() => { flight = null; emit({ saving: false }); });
      return flight;
    },
  };
}
