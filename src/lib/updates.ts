// Shared client state & types for OS updates (Title bar pill, Settings icon dot, and Settings → Updates).
// Keeps all three surfaces synchronized without duplicate polling, and auto-reloads once an update finishes.
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { api, post, put } from "./api";
import { plainError } from "./plain-error";
import { ME, PRODUCT } from "./instance";
import { toast, useStore } from "./store";
import type { TrackPlace } from "./track-map";
import { updateSnapshots } from "./update-snapshot";

export type UpdateMode = "pull" | "managed" | "disabled";
export type UpdateState = "up_to_date" | "available" | "running" | "waiting" | "conflict" | "failed" | "broken" | "unknown";
export type UpdateTrack = "stable" | "nightly";

export type UpdateProgress = {
  step: string;
  label: string;
  percent: number;
};

export type ReleaseEntry = {
  id: string;
  title: string;
  date: string | null;
  notes: string[];
  pending?: boolean;
};

export type UpdateLastResult = {
  state: "ok" | "running" | "waiting" | "conflict" | "failed" | "broken";
  at: string | null;
  message: string;
  agentNote?: string;
};

/** An add-on installed from the catalog, kept across updates (problem: what's wrong with its files, plain words). */
export type KeptAddon = { name: string; problem: string | null };

export type { TrackPlace } from "./track-map";

export type UpdateStatus = {
  mode: UpdateMode;
  state: UpdateState;
  product: string;
  track: UpdateTrack;
  availableTracks: UpdateTrack[];
  /** where Stable and Nightly stand beside this OS (an older server leaves it out; empty when only one is published) */
  tracks?: TrackPlace[];
  /** how many updates Nightly has that Stable doesn't have yet (an older server leaves it out) */
  nightlyAhead?: number;
  currentDate: string | null;
  currentSummary: string | null;
  customBranch: boolean;
  dirty: boolean;
  availableCount: number;
  changes: string[];
  pendingReleases: ReleaseEntry[];
  progress: UpdateProgress | null;
  canCheck: boolean;
  canUpdate: boolean;
  running: boolean;
  checkedAt: string | null;
  fetchError: string | null;
  lastResult: UpdateLastResult | null;
  /** the catalog add-ons kept across updates (an older server leaves it out) */
  addons?: KeptAddon[];
  /** how many of this install's own files the pending update also changes (an older server leaves it out) */
  conflictCount?: number;
  /** the note handed to the agent (Ask <Agent> to fix / Copy note): fixed words, the count and "call updates.status"; never shown on screen */
  conflictAgentNote?: string | null;
};

/** How many custom files the pending update collides with (0 when none, or on an older server). */
export const conflictFiles = (st: UpdateStatus | null | undefined): number => Math.max(0, Number(st?.conflictCount) || 0);

/** The one plain sentence for a pending update that needs merging first. */
export const conflictMessage = (n: number, agent: string): string =>
  `This update overlaps with your custom changes in ${n} file${n === 1 ? "" : "s"}. Your current OS stays untouched until ${agent} merges it.`;

export type ChangelogPayload = {
  product: string;
  track: UpdateTrack;
  currentDate: string | null;
  releases: ReleaseEntry[];
};

export const DEMO_STATUS: UpdateStatus = {
  mode: "pull",
  state: "available",
  product: PRODUCT,
  track: "stable",
  availableTracks: ["stable", "nightly"],
  tracks: [
    { id: "stable", date: new Date(Date.now() - 86_400_000).toISOString(), waiting: 2 },
    { id: "nightly", date: new Date().toISOString(), waiting: 5 },
  ],
  nightlyAhead: 3,
  currentDate: new Date(Date.now() - 3 * 86_400_000).toISOString(),
  currentSummary: "Projects sharing and build checklists",
  customBranch: false,
  dirty: false,
  availableCount: 2,
  changes: [
    "Added a live top-bar update pill with step-by-step progress and an in-app Changelog",
    "Added Stable and Nightly release tracks in Settings → Updates",
  ],
  pendingReleases: [
    {
      id: "demo-pending-1",
      title: "Live Update Bar & Release Tracks",
      date: new Date().toISOString().slice(0, 10),
      pending: true,
      notes: [
        "Added a top-bar Update ready pill with quick release notes and live updating progress.",
        "Added Stable and Nightly release tracks in Settings → Updates.",
      ],
    },
  ],
  progress: null,
  canCheck: true,
  canUpdate: true,
  running: false,
  checkedAt: new Date().toISOString(),
  fetchError: null,
  lastResult: {
    state: "ok",
    at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    message: "The last update finished cleanly.",
  },
  conflictCount: 0,
  conflictAgentNote: null,
};

export const DEMO_CHANGELOG: ChangelogPayload = {
  product: PRODUCT,
  track: "stable",
  currentDate: DEMO_STATUS.currentDate,
  releases: [
    ...DEMO_STATUS.pendingReleases,
    {
      id: "demo-prev-1",
      title: "Capabilities Map & Shared Projects",
      date: new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10),
      notes: [
        "Agents can inspect built-in OS capabilities before starting a new build.",
        "Shared project links now include build checklists, tasks, and collaborator uploads.",
      ],
    },
  ],
};

export function formatUpdateDate(iso: string | null): string {
  if (!iso) return "Unknown";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Unknown";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

// one snapshot per mode (src/lib/update-snapshot.ts): demo mode never shows, and Copy note never copies, a real status
const store = updateSnapshots<UpdateStatus>(DEMO_STATUS);
let inflight: Promise<UpdateStatus | null> | null = null;
let reloadScheduled = false;

export async function fetchUpdateStatus(opts: { fresh?: boolean; auto?: boolean; demo?: boolean } = {}): Promise<UpdateStatus | null> {
  if (ME.role !== "owner") return null;
  if (opts.demo) {
    if (store.get().demo === false) inflight = null; // whatever was on its way belongs to the live screen
    store.mode(true);
    store.patch({ status: DEMO_STATUS, error: null, reconnecting: false });
    return DEMO_STATUS;
  }
  if (store.get().demo) inflight = null;
  const epoch = store.mode(false);
  if (inflight && !opts.fresh) return inflight;
  const query = opts.fresh ? "?fresh=1" : opts.auto ? "?auto=1" : "";
  const req = api<UpdateStatus>(`/os/api/updates${query}`)
    .then((next) => {
      const was = store.get();
      const finishedCleanly = was.wasRunning && !next.running && (next.state === "up_to_date" || next.lastResult?.state === "ok");
      const landed = store.patch({
        status: next,
        error: null,
        reconnecting: false,
        wasRunning: next.running ? true : finishedCleanly ? false : was.wasRunning && next.running,
      }, epoch);
      if (!landed) return null; // demo mode came on meanwhile: a live answer is never shown there
      if (finishedCleanly && !reloadScheduled) {
        reloadScheduled = true;
        setTimeout(() => location.reload(), 1400);
      }
      return next;
    })
    .catch((e: any) => {
      if (store.get().wasRunning) {
        store.patch({ reconnecting: true }, epoch);
        return null;
      }
      store.patch({ error: plainError(e, "Could not read the update status. Try again in a moment.") }, epoch);
      return null;
    })
    .finally(() => {
      if (inflight === req) inflight = null;
    });
  inflight = req;
  return req;
}

export async function runUpdateNow(demo: boolean, dispatch: (a: any) => void): Promise<boolean> {
  if (demo) {
    toast(dispatch, "Demo mode — updates don't run here");
    return false;
  }
  const epoch = store.mode(false);
  try {
    const res = await post<{ started: boolean; status: UpdateStatus }>("/os/api/updates/run", {});
    store.patch({ status: res.status, error: null, wasRunning: true, reconnecting: false }, epoch);
    toast(dispatch, "Update started. This page will reconnect automatically when it finishes.");
    return true;
  } catch (e: any) {
    toast(dispatch, plainError(e, "Could not start the update. Nothing was changed."), true);
    return false;
  }
}

export async function switchUpdateTrack(track: UpdateTrack, demo: boolean, dispatch: (a: any) => void): Promise<UpdateStatus | null> {
  if (demo) {
    const next: UpdateStatus = { ...DEMO_STATUS, track, availableCount: DEMO_STATUS.tracks?.find((t) => t.id === track)?.waiting ?? DEMO_STATUS.availableCount };
    store.mode(true);
    store.patch({ status: next, error: null });
    toast(dispatch, `Demo mode — switched to ${track === "nightly" ? "Nightly" : "Stable"}`);
    return next;
  }
  const epoch = store.mode(false);
  try {
    const next = await put<UpdateStatus>("/os/api/updates/track", { track });
    store.patch({ status: next, error: null }, epoch);
    toast(dispatch, `Switched to ${track === "nightly" ? "Nightly" : "Stable"} updates`);
    return next;
  } catch (e: any) {
    toast(dispatch, plainError(e, "Could not switch the update track."), true);
    return null;
  }
}

export async function fetchChangelog(demo: boolean): Promise<ChangelogPayload> {
  if (demo) return DEMO_CHANGELOG;
  return api<ChangelogPayload>("/os/api/updates/changelog");
}

/** An update this window is watching is running, or it's done and the reload is on its way. Only looks: it asks the server nothing. */
export const useUpdating = () => useSyncExternalStore(store.subscribe, () => { const u = store.get(); return !u.demo && (u.wasRunning || u.reconnecting || !!u.status?.running || reloadScheduled); });

/** Shared hook for TitleBar pill, ActivityBar dot, and Settings → Updates. */
export function useUpdates(opts: { auto?: boolean } = {}) {
  const { s, d } = useStore();
  const [, bump] = useState(0);

  useEffect(() => store.subscribe(() => bump((n) => n + 1)), []);

  useEffect(() => {
    if (ME.role !== "owner") return;
    void fetchUpdateStatus({ auto: opts.auto, demo: s.demo });
  }, [s.demo, opts.auto]);

  const snap = store.get();
  const live = !s.demo && !snap.demo;
  const running = live && Boolean(snap.status?.running);
  const reconnecting = live && snap.reconnecting;

  // Fast poll (1.5s) while an update is running or the server is restarting; calm 30-min auto check otherwise
  useEffect(() => {
    if (ME.role !== "owner" || s.demo) return;
    if (running || reconnecting) {
      const t = setInterval(() => { void fetchUpdateStatus({ demo: false }); }, 1500);
      return () => clearInterval(t);
    }
    if (!opts.auto) return;
    const t = setInterval(() => {
      if (!document.hidden) void fetchUpdateStatus({ auto: true, demo: false });
    }, 30 * 60_000);
    return () => clearInterval(t);
  }, [running, reconnecting, s.demo, opts.auto]);

  const check = useCallback(() => fetchUpdateStatus({ fresh: true, demo: s.demo }), [s.demo]);
  const install = useCallback(() => runUpdateNow(s.demo, d), [s.demo, d]);
  const setTrack = useCallback((track: UpdateTrack) => switchUpdateTrack(track, s.demo, d), [s.demo, d]);
  const loadChangelog = useCallback(() => fetchChangelog(s.demo), [s.demo]);

  return {
    status: store.visible(s.demo),
    error: live ? snap.error : null,
    reconnecting,
    check,
    install,
    setTrack,
    loadChangelog,
  };
}
