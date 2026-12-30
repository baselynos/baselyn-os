// The update status the title bar pill, the Settings dot and Settings → Updates share (src/lib/updates.ts), kept apart
// by mode: demo mode has a snapshot of its own (the sample status), and every live request carries the epoch it was
// sent in. Switching into demo mode (or back) starts a new epoch, so a live answer that lands afterwards is dropped:
// demo mode never shows or copies a real status (its conflict note, its last result's agent note) and a live screen
// never shows the sample. Import-free, so it's tested on its own.
export type UpdateSnapshot<S> = {
  status: S | null;
  error: string | null;
  reconnecting: boolean;
  wasRunning: boolean;
  demo: boolean;
};

export function updateSnapshots<S>(demoStatus: S) {
  let snap: UpdateSnapshot<S> = { status: null, error: null, reconnecting: false, wasRunning: false, demo: false };
  let epoch = 0;
  const listeners = new Set<() => void>();
  const emit = () => { for (const fn of listeners) fn(); };
  return {
    get: (): UpdateSnapshot<S> => snap,
    subscribe(fn: () => void): () => void {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    /** Into (or out of) demo mode: a fresh snapshot and a new epoch, so nothing still on its way lands. Returns the epoch
     *  a request sent now belongs to. */
    mode(demo: boolean): number {
      if (snap.demo !== demo) {
        epoch++;
        snap = { status: demo ? demoStatus : null, error: null, reconnecting: false, wasRunning: false, demo };
        emit();
      }
      return epoch;
    },
    /** Change the snapshot. With `from` (a live request's epoch), only while that epoch still holds and it's not demo
     *  mode: false when the answer came too late and was dropped. */
    patch(patch: Partial<Omit<UpdateSnapshot<S>, "demo">>, from?: number): boolean {
      if (from !== undefined && (from !== epoch || snap.demo)) return false;
      snap = { ...snap, ...patch };
      emit();
      return true;
    },
    /** What a screen in this mode shows: demo mode its own sample (never a live status), a live screen never the sample. */
    visible(demo: boolean): S | null {
      if (demo) return snap.demo && snap.status ? snap.status : demoStatus;
      return snap.demo ? null : snap.status;
    },
  };
}
