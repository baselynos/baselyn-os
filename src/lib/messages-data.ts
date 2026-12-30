// Messages in the browser (src/views/messages.tsx; engine: server/messages.ts, docs/MESSAGES.md): the one overview
// (who you're linked with, your invites) every part of the screen shares, kept fresh by the live stream.
// Only the owner's own sign-in ever asks: a family, viewer or caller sign-in, or Messages switched off, asks nothing.
import { useSyncExternalStore } from "react";
import { api, ApiError, SERVER_TROUBLE } from "./api";
import { isDemo, onDemoChange } from "./demo-mode";
import { has, ME, subscribeFeatures, VIEW_ONLY } from "./instance";
import { RemovalHistory } from "./message-undo";
import type { Network, Overview, PersonView } from "./messages";

type Snap = { data: Overview | null; error: string | null };
let snap: Snap = { data: null, error: null }, wired = false, timer: ReturnType<typeof setTimeout> | undefined, gen = 0;
const subs = new Set<() => void>();
/** Messages is the owner's alone, and only while it's switched on. */
export const messagesOff = () => !has("messages") || ME.role !== "owner" || VIEW_ONLY;

const histories = new Map<string, RemovalHistory>();
export function removalHistory(id: string) {
  if (!histories.has(id)) histories.set(id, new RemovalHistory());
  return histories.get(id)!;
}

// A thread can beat the mailbox refresh. Its summary is from the same read,
// so neither search nor the chat list has to wait for a second round trip.
export function threadSummary(person: PersonView) {
  const data = snap.data;
  const prior = data?.people.find(p => p.id === person.id);
  if (!data || !prior || (person.undoRevision ?? 0) <= (prior.undoRevision ?? 0)) return;
  snap = { ...snap, data: { ...data, people: data.people.map(p => p === prior ? person : p) } };
  subs.forEach(f => f());
}

/** What a privacy save answered. It's newer than the overview on screen, and the next one may never come: a profile the
 *  directory couldn't be told to hide has to be said from the answer itself, and stay said until an overview (or
 *  another save) says it's gone. */
export function savedPrivacy(kept: { network?: Network; receipts?: boolean }) {
  const data = snap.data;
  if (!data || messagesOff()) return;
  snap = { ...snap, data: { ...data, network: kept.network ?? data.network, settings: { ...data.settings, receipts: kept.receipts ?? data.settings.receipts } } };
  subs.forEach(f => f());
}

/** Ask for the overview again (after a change, or when the server says something moved). */
export function reloadMessages(wait = 150) {
  if (messagesOff()) return;
  // A successful Undo asks immediately and invalidates any older read now.
  // Ordinary events can arrive faster than the delay. Coalesce them without
  // postponing an already queued refresh or starving the first mailbox read.
  if (wait && timer !== undefined) return;
  if (!wait) gen++;
  clearTimeout(timer);
  timer = setTimeout(() => {
    timer = undefined;
    const n = ++gen, demo = isDemo();
    // an answer counts only while it's still the newest ask and the page is in the mode it was asked in
    const mine = () => n === gen && demo === isDemo();
    api<Overview>("/os/api/messages").then((data) => {
      if (!mine()) return;
      const old = new Map(snap.data?.people.map(p => [p.id, p]));
      data.people = data.people.map(p => {
        const prior = old.get(p.id);
        return prior && (p.undoRevision ?? 0) < (prior.undoRevision ?? 0) ? prior : p;
      });
      for (const p of data.people) {
        const history = histories.get(p.id);
        if (history) history.minimum = Math.max(history.minimum, p.undoRevision ?? 0);
      }
      snap = { data, error: null };
    }, (e) => { if (mine()) snap = { data: snap.data, error: said(e, "Messages can't be reached right now.") }; })
      .then(() => { if (mine()) subs.forEach((f) => f()); });
  }, wait);
}
function wire() {
  if (wired) return;
  wired = true;
  // the server says a person's link or thread moved (server/messages.ts `changed`); the live stream came back; the tab did
  addEventListener("messages-live", () => reloadMessages());
  addEventListener("notify-hello", event => {
    // The first connection already has wire()'s read. The stream may have
    // opened before Messages was enabled, so only it knows which hello this is.
    if ((event as CustomEvent).detail?.reconnect === false) return;
    histories.forEach(history => history.reset());
    // Compare revisions within one connection. Keep the visible list until
    // its replacement arrives, even when the OS has restarted from a backup.
    if (snap.data) snap = { ...snap, data: { ...snap.data, people: snap.data.people.map(p => ({ ...p, undoRevision: undefined })) } };
    reloadMessages(0);
  });
  addEventListener("bwos:features-stale", () => reloadMessages(400));
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reloadMessages(); });
  onDemoChange(() => { histories.clear(); gen++; clearTimeout(timer); timer = undefined; snap = { data: null, error: null }; subs.forEach((f) => f()); reloadMessages(0); });
  // switched off (here or from elsewhere): nothing of it is kept in the page, and no answer on its way counts
  subscribeFeatures(() => {
    if (!messagesOff()) return reloadMessages(0);
    histories.clear(); gen++; clearTimeout(timer); timer = undefined;
    if (snap.data || snap.error) { snap = { data: null, error: null }; subs.forEach((f) => f()); }
  });
  reloadMessages(0);
}
const EMPTY: Snap = { data: null, error: null };
export function useMessages(): Snap {
  const now = useSyncExternalStore((f) => { if (!messagesOff()) wire(); subs.add(f); return () => { subs.delete(f); }; }, () => snap);
  return messagesOff() ? EMPTY : now;
}
/** How many people have something unread (the activity bar's badge). */
export function useMessagesUnread() {
  const { data } = useMessages();
  return messagesOff() ? 0 : (data?.people ?? []).filter((p) => p.unread > 0 || p.state === "asked").length;
}

/** The server's own words for a failed request (Messages writes every refusal for the owner), else a plain line. A 500
 *  is something nobody meant to say: never shown as it came. */
export function said(e: unknown, fallback: string) {
  if (e instanceof ApiError && e.status !== 500 && e.message && e.message !== SERVER_TROUBLE) return e.message;
  return fallback;
}

/** One plain line for where a person stands, for the list and the thread's header (null: nothing to say). */
export function standing(p: PersonView): string | null {
  if (p.state === "asked") return "Wants to connect";
  if (p.state === "waiting") return "Waiting for them to accept";
  if (p.state === "keyChanged") return "This link stopped: their key changed";
  if (p.state === "removed") return "Removed";
  if (p.state === "ended") return "They removed you";
  if (p.state === "refused") return p.role === "host" ? "You said no" : "They said no";
  if (p.mismatch) return "Their OS answered with another key";
  if (p.unconfirmed) return "Can't confirm this link right now";
  if (p.away) return "Can't reach their OS right now";
  return null;
}
