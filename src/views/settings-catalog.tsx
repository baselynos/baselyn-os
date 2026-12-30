// Settings → Add-ons & Skins: browse the zero-hosting catalog: Templates (setup recipes: a look, add-ons and switches put
// together, looked over piece by piece and installed with one confirm), Skins (switched live, no restart), and Add-ons
// (with explicit code-execution consent). Add-on changes, a template's included, are checked in a separate copy first,
// then switched in; after the restart the OS checks it started cleanly and puts everything back on its own if not.
// Plain words only on screen: never a commit, checksum, file path or error code (the pins ride along in requests).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Check, CheckCircle2, Download, Layers, Package, Palette, RefreshCw, ShieldAlert, Sparkles, Trash2, Undo2 } from "lucide-react";
import { api, del, post } from "../lib/api";
import { ago } from "../lib/format";
import { plainError } from "../lib/plain-error";
import { toast, useStore } from "../lib/store";
import { focusables, templateCardAction, trapTab } from "../lib/template-card";
import "./settings-catalog.css";
import { confirmBox, Dialog } from "../components/Dialog";
import { Button, IconButton, Loading, Menu, Seg } from "../components/ui";
import type { MenuItem } from "../components/ContextMenu";
import { Row, RowGroup, RowTitle } from "./settings-row";
import { FormError } from "./form-error";

type CatalogSkinItem = {
  id: string;
  name: string;
  description: string;
  author: string;
  version: string;
  official: boolean;
  commit?: string;
  sha256?: string;
  defaultTheme: "dark" | "light" | "system" | null;
  swatches: string[];
  tags: string[];
  installed: boolean;
  active: boolean;
  inCatalog: boolean;
  updateAvailable: boolean;
  removable: boolean;
  installedVersion?: string;
  installedAt?: string;
};

type CatalogAddonItem = {
  id: string;
  name: string;
  description: string;
  author: string;
  version: string;
  category: string;
  official: boolean;
  commit?: string;
  sha256?: string;
  permissions: string[];
  tags: string[];
  sourceLabel: string;
  installed: boolean;
  installedBy: "catalog" | "manual" | null;
  inCatalog: boolean;
  updateAvailable: boolean;
  installedVersion?: string;
  removable: boolean;
  /** what's wrong with an installed add-on's files, in plain words (an older server leaves it out) */
  problem?: string | null;
};

/** The last add-on install or removal: still being checked after its restart, done, put back, or refused. */
type AddonChange = {
  state: "ok" | "checking" | "rolled_back" | "refused";
  action: "install" | "remove";
  name: string;
  at: string;
  message: string;
};

type TemplatePlanPiece = {
  kind: "skin" | "layout" | "addon" | "feature";
  id: string;
  name: string;
  author: string;
  status: "install" | "update" | "activate" | "enable" | "already_installed" | "already_on" | "unavailable";
  touches: string;
  runsCode: boolean;
  note?: string;
};

type TemplatePlan = {
  id: string;
  name: string;
  description: string;
  author: string;
  official: boolean;
  pieces: TemplatePlanPiece[];
  installCount: number;
  unavailableCount: number;
  runsCode: boolean;
  canInstall: boolean;
};

type CatalogTemplateItem = {
  id: string;
  name: string;
  description: string;
  author: string;
  version: string;
  official: boolean;
  tags: string[];
  /** the recipe's pin, sent back with the install (never shown) */
  commit: string;
  sha256: string;
  /** what's in it, by name, from the catalog alone */
  recipe?: { kind: TemplatePlanPiece["kind"]; name: string }[];
  /** what it would do on this OS: only for the owner's own sign-in on an OS with sign-in on (null otherwise, with why) */
  plan?: TemplatePlan | null;
  whyNoPlan?: string | null;
};

/** The plan being looked over, with the pin it was read at. */
type TemplateReview = { plan: TemplatePlan; commit: string; sha256: string };

type HostSkinInfo = {
  id: "host";
  name: string;
  valid: boolean;
  defaultTheme: "dark" | "light" | "system" | null;
  themeColor: { dark: string | null; light: string | null };
  /** plain words from the server when it's invalid (never the check's own findings) */
  problem: string | null;
};

type CatalogPayload = {
  source: string;
  fetchedAt: string | null;
  offline: boolean;
  error: string | null;
  activeSkin: string | null;
  hostSkin: HostSkinInfo | null;
  skins: CatalogSkinItem[];
  addons: CatalogAddonItem[];
  /** setup recipes (an older server leaves them out) */
  templates?: CatalogTemplateItem[];
  canInstallAddons: boolean;
  whyNoAddons: string | null;
  lastAddonChange?: AddonChange | null;
};

type FilterTab = "all" | "templates" | "installed" | "skins" | "addons";

const TABS: { id: FilterTab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "templates", label: "Setups" },
  { id: "installed", label: "Installed" },
  { id: "skins", label: "Skins" },
  { id: "addons", label: "Add-ons" },
];

const BUILTIN_SWATCHES = ["#0f1114", "#15181c", "#e8e4da", "#feb019"];
const LIVE_SWATCHES = ["var(--bg-4)", "var(--bg-2)", "var(--text)", "var(--signal)"]; // the look in use draws itself

function pieceKindLabel(kind: TemplatePlanPiece["kind"]): string {
  switch (kind) {
    case "skin": return "Look";
    case "layout": return "Layout";
    case "addon": return "Add-on";
    case "feature": return "Built-in area";
  }
}

function pieceStatusLabel(status: TemplatePlanPiece["status"]): { text: string; cls: string } {
  switch (status) {
    case "install": return { text: "Will install", cls: "signal" };
    case "update": return { text: "Will update", cls: "signal" };
    case "activate": return { text: "Will turn on", cls: "signal" };
    case "enable": return { text: "Will switch on", cls: "signal" };
    case "already_installed":
    case "already_on":
      return { text: "Already set", cls: "quiet" };
    case "unavailable": return { text: "Skipped", cls: "quiet" };
  }
}

/** How long a finished add-on change stays on screen. */
const CHANGE_SHOWN_MS = 24 * 60 * 60 * 1000;

/** An add-on that only has its id ("comment-desk") reads as a name ("Comment Desk"). */
const addonName = (a: CatalogAddonItem) => (a.name === a.id ? a.id.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ") : a.name);

/** What a skin looks like, small: its own colours as a page, a panel, words and an accent. */
function SkinCover({ colors }: { colors: string[] }) {
  const [ground, panel = ground, ink = panel, accent = ink] = colors;
  return (
    <div className="cat-cover" aria-hidden="true" style={{ background: ground }}>
      <div className="cat-cover-box" style={{ background: panel }}>
        <span className="cat-cover-dot" style={{ background: accent }} />
        <span className="cat-cover-line" style={{ background: ink }} />
        <span className="cat-cover-line short" style={{ background: ink }} />
      </div>
    </div>
  );
}
/** One skin: its picture, its name, and one thing to do with it. */
function SkinCard({ name, by, words, colors, active, problem, children }: { name: string; by: ReactNode; words?: string; colors: string[]; active: boolean; problem?: string | null; children?: ReactNode }) {
  return (
    <div className={`cat-card ${active ? "active" : ""}`}>
      <SkinCover colors={active ? LIVE_SWATCHES : colors.length ? colors : BUILTIN_SWATCHES} />
      <div className="cat-card-foot">
        <div className="cat-text"><div className="cat-name">{name}</div>{words && <div className="help">{words}</div>}<div className="cat-sub">{by}</div></div>
        {active && <span className="cat-on"><Check size={14} aria-hidden /> In use</span>}
        {children}
      </div>
      {problem && <div className="cat-problem">{problem}</div>}
    </div>
  );
}

export function CatalogSettings({ studio }: { studio?: ReactNode }) {
  const { d } = useStore();
  const [data, setData] = useState<CatalogPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<FilterTab>("all");
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [consentAddon, setConsentAddon] = useState<CatalogAddonItem | null>(null);
  const [consentChecked, setConsentChecked] = useState(false);
  const [review, setReview] = useState<TemplateReview | null>(null);
  const [templateConsent, setTemplateConsent] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [dialogErr, setDialogErr] = useState(""); // (in the open review: a toast would sit behind it)
  const modalRef = useRef<HTMLDivElement | null>(null); // the template review (a modal)
  const openerRef = useRef<HTMLElement | null>(null); // the card button that opened it

  const load = useCallback(async (refresh = false) => {
    if (refresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const next = refresh
        ? await post<CatalogPayload>("/os/api/catalog/refresh", {})
        : await api<CatalogPayload>("/os/api/catalog");
      setData(next);
      if (refresh && !next.offline) toast(d, "Catalog refreshed");
      if (refresh && next.error) toast(d, next.error, true);
    } catch (e: any) {
      setError(plainError(e, "Could not load the catalog. Try again in a moment."));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [d]);

  useEffect(() => { void load(false); }, [load]);

  // While the OS is checking an add-on change after its restart, look again every few seconds until it's settled.
  const checking = data?.lastAddonChange?.state === "checking";
  useEffect(() => {
    if (!checking) return;
    let stop = false;
    const timer = setInterval(async () => {
      try {
        const next = await api<CatalogPayload>("/os/api/catalog");
        if (!stop) setData(next);
      } catch {}
    }, 4000);
    return () => { stop = true; clearInterval(timer); };
  }, [checking]);

  const waitForRestart = useCallback(() => {
    setRestarting(true);
    const start = Date.now();
    const tick = async () => {
      if (Date.now() - start > 180_000) {
        setRestarting(false);
        toast(d, "Restart is taking longer than expected. Reload the page in a moment.", true);
        return;
      }
      try {
        const r = await fetch("/os/api/health", { cache: "no-store" });
        if (r.ok && Date.now() - start > 1500) {
          location.reload();
          return;
        }
      } catch {}
      setTimeout(tick, 1200);
    };
    setTimeout(tick, 1800);
  }, [d]);

  const installSkin = async (item: CatalogSkinItem, alsoActivate = false) => {
    setBusyId(`skin:${item.id}`);
    try {
      const res = await post<{ ok: true; catalog: CatalogPayload }>("/os/api/catalog/skins/install", {
        id: item.id,
        ...(item.commit && item.sha256 ? { commit: item.commit, sha256: item.sha256 } : {}),
      });
      setData(res.catalog);
      if (alsoActivate) {
        await post("/os/api/catalog/skins/activate", { id: item.id });
        location.reload();
        return;
      }
      toast(d, "Skin installed");
    } catch (e: any) {
      toast(d, plainError(e, "Could not install the skin. Nothing was changed."), true);
    } finally {
      setBusyId(null);
    }
  };

  const activateSkin = async (id: string | null) => {
    setBusyId(`activate:${id ?? "builtin"}`);
    try {
      await post("/os/api/catalog/skins/activate", { id });
      location.reload();
    } catch (e: any) {
      setBusyId(null);
      toast(d, plainError(e, "Could not switch the skin."), true);
    }
  };

  const removeSkin = async (skinItem: CatalogSkinItem) => {
    setBusyId(`skin:${skinItem.id}`);
    try {
      const wasActive = skinItem.active;
      const res = await del<{ ok: true; catalog: CatalogPayload }>(`/os/api/catalog/skins/${encodeURIComponent(skinItem.id)}`);
      setData(res.catalog);
      if (wasActive) {
        location.reload();
        return;
      }
      toast(d, `Removed ${skinItem.name}`);
    } catch (e: any) {
      toast(d, plainError(e, "Could not remove the skin."), true);
    } finally {
      setBusyId(null);
    }
  };

  const askAddon = (item: CatalogAddonItem | null) => { setConsentAddon(item); setConsentChecked(false); setDialogErr(""); };

  const confirmInstallAddon = async () => {
    if (!consentAddon || !consentChecked) return;
    const item = consentAddon;
    setDialogErr("");
    setBusyId(`addon:${item.id}`);
    try {
      const res = await post<{ ok: true; restarting: boolean; catalog: CatalogPayload }>("/os/api/catalog/addons/install", {
        id: item.id,
        confirmedCodeExecution: true,
        commit: item.commit,
        sha256: item.sha256,
      });
      askAddon(null);
      setData(res.catalog);
      if (res.restarting) {
        toast(d, `${item.name} installed — restarting your OS…`);
        waitForRestart();
      } else {
        toast(d, `${item.name} installed`);
      }
    } catch (e: any) {
      const why = plainError(e, "Could not install the add-on. Nothing on your OS was changed.");
      if (e?.status === 422) {
        askAddon(null);
        toast(d, why, true);
        void load(false);
      } else setDialogErr(why);
    } finally {
      setBusyId(null);
    }
  };

  const removeAddon = async (addonItem: CatalogAddonItem) => {
    if (!(await confirmBox({ title: `Remove ${addonItem.name}?`, body: `Your OS is checked without it in a separate copy first, then restarts briefly. If it doesn't start cleanly afterwards, ${addonItem.name} is put back on its own.`, yes: "Remove", danger: true }))) return;
    setBusyId(`addon:${addonItem.id}`);
    try {
      const res = await del<{ ok: true; restarting: boolean; catalog: CatalogPayload }>(`/os/api/catalog/addons/${encodeURIComponent(addonItem.id)}`);
      setData(res.catalog);
      if (res.restarting) {
        toast(d, `${addonItem.name} removed — restarting your OS…`);
        waitForRestart();
      } else {
        toast(d, `Removed ${addonItem.name}`);
      }
    } catch (e: any) {
      toast(d, plainError(e, "Could not remove the add-on. Nothing on your OS was changed."), true);
      if (e?.status === 422) void load(false);
    } finally {
      setBusyId(null);
    }
  };

  const openTemplateReview = async (tpl: CatalogTemplateItem, opener: HTMLElement | null = null) => {
    openerRef.current = opener;
    setBusyId(`plan:${tpl.id}`);
    try {
      const res = await api<{ ok: true; plan: TemplatePlan; commit: string; sha256: string }>(`/os/api/catalog/templates/${encodeURIComponent(tpl.id)}/plan`);
      setReview({ plan: res.plan, commit: res.commit, sha256: res.sha256 });
      setTemplateConsent(false);
    } catch (e: any) {
      toast(d, plainError(e, "Could not open this setup. Try again in a moment."), true);
    } finally {
      setBusyId(null);
    }
  };

  const closeTemplateReview = () => { setReview(null); setTemplateConsent(false); setDialogErr(""); };

  // the review is a modal: focus goes into it as it opens, Tab and Shift+Tab stay inside it, Escape closes it (not while
  // it's installing), and focus goes back to the button that opened it when it closes, however it closes
  const reviewOpen = !!review;
  useEffect(() => {
    if (!reviewOpen) return;
    const dialog = () => modalRef.current?.closest("dialog") ?? null; // (the OS's Dialog: Escape, the X and the dark area are its own)
    const modal = dialog();
    if (modal) (focusables(modal)[0] ?? modal).focus();
    const onKey = (e: KeyboardEvent) => {
      const box = dialog();
      if (box && e.key === "Tab") trapTab(box, e);
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      const opener = openerRef.current;
      openerRef.current = null;
      // after the catalog shows again (its buttons back on once nothing's busy)
      if (opener) requestAnimationFrame(() => { if (opener.isConnected) opener.focus(); });
    };
  }, [reviewOpen]);

  const confirmInstallTemplate = async () => {
    if (!review || (review.plan.runsCode && !templateConsent)) return;
    const { plan } = review;
    setDialogErr("");
    setBusyId(`template:${plan.id}`);
    try {
      const res = await post<{ ok: true; restarting: boolean; skinActivated: boolean; skipped: { name: string }[]; catalog: CatalogPayload }>("/os/api/catalog/templates/install", {
        id: plan.id,
        confirmed: true,
        commit: review.commit,
        sha256: review.sha256,
        ...(plan.runsCode ? { confirmedCodeExecution: true } : {}),
      });
      closeTemplateReview();
      setData(res.catalog);
      const skippedNote = res.skipped.length ? ` (${res.skipped.length} ${res.skipped.length === 1 ? "piece" : "pieces"} skipped)` : "";
      // switched without a restart: the shell's own copy of the feature switches is read again now (src/App.tsx)
      if (!res.restarting) window.dispatchEvent(new Event("bwos:features-stale"));
      if (res.restarting) {
        toast(d, `${plan.name} installed${skippedNote} — restarting your OS…`);
        waitForRestart();
      } else if (res.skinActivated) {
        location.reload();
      } else {
        toast(d, `${plan.name} is set up${skippedNote}`);
      }
    } catch (e: any) {
      const why = plainError(e, "Could not install this setup. Nothing on your OS was changed.");
      // refused, put back or changed underneath: the review is stale, so it closes and the catalog is read again
      if (e?.status === 409 || e?.status === 422 || e?.status === 500 || e?.status === 503) {
        closeTemplateReview();
        toast(d, why, true);
        void load(false);
      } else setDialogErr(why);
    } finally {
      setBusyId(null);
    }
  };

  const q = query.trim().toLowerCase();
  const matches = useCallback((parts: (string | undefined)[]) => {
    if (!q) return true;
    return parts.filter(Boolean).join(" ").toLowerCase().includes(q);
  }, [q]);

  const shownTemplates = useMemo(() => {
    if (!data || (tab !== "all" && tab !== "templates")) return [];
    return (data.templates ?? []).filter((t) => matches([t.name, t.description, t.author, ...t.tags, ...(t.plan?.pieces ?? t.recipe ?? []).map((p) => p.name)]));
  }, [data, tab, matches]);

  const shownSkins = useMemo(() => {
    if (!data) return [];
    return data.skins.filter((s) => {
      if (tab === "addons" || tab === "templates") return false;
      if (tab === "installed" && !s.installed) return false;
      return matches([s.id, s.name, s.description, s.author, ...s.tags]);
    });
  }, [data, tab, matches]);

  const shownAddons = useMemo(() => {
    if (!data) return [];
    return data.addons.filter((a) => {
      if (tab === "skins" || tab === "templates") return false;
      if (tab === "installed" && !a.installed) return false;
      return matches([a.id, a.name, a.description, a.author, a.category, ...a.tags]);
    });
  }, [data, tab, matches]);

  const showSkins = tab !== "addons" && tab !== "templates";
  const showAddons = tab !== "skins" && tab !== "templates";
  const showBuiltin = showSkins && matches(["field manual", "built-in", "default", "dark", "amber"]);
  const showHostSkin = !!data?.hostSkin && showSkins && matches(["host", data.hostSkin.name, "config"]);

  if (loading && !data) return <Loading label="Loading the catalog…" />;
  if (error && !data) return <div className="banner alert">{error}</div>;
  if (!data) return null;

  const locked = !!busyId || restarting;
  const lastChange = data.lastAddonChange && (data.lastAddonChange.state === "checking" || Date.now() - Date.parse(data.lastAddonChange.at) < CHANGE_SHOWN_MS) ? data.lastAddonChange : null;
  return (
    <div className="set-stack">
      <div className="cat-head">
        <Seg label="Show" value={tab} options={TABS} onChange={setTab} />
        <span className="grow" />
        <input className="input cat-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter" aria-label="Filter setups, skins and add-ons" />
        <IconButton label="Refresh the catalog" title={data.fetchedAt ? `Refresh the catalog · updated ${ago(data.fetchedAt)}` : "Refresh the catalog"} disabled={refreshing || restarting}
          onClick={() => void load(true)} icon={<RefreshCw size={16} className={refreshing ? "upd-spin" : undefined} />} />
        {studio}
      </div>

      {restarting && <div className="banner" role="status"><RefreshCw size={16} className="upd-spin" /><span className="grow">Restarting your OS with the change. This page comes back on its own, then shows whether it started cleanly.</span></div>}
      {data.error && <div className="banner"><AlertTriangle size={16} /><span className="grow">{data.error}{data.offline ? " Showing the saved copy." : ""}</span></div>}
      {lastChange && <div className={`banner ${lastChange.state === "rolled_back" || lastChange.state === "refused" ? "alert" : ""}`} role="status">
        {lastChange.state === "checking" ? <RefreshCw size={16} className="upd-spin" /> : lastChange.state === "ok" ? <CheckCircle2 size={16} /> : lastChange.state === "rolled_back" ? <Undo2 size={16} /> : <AlertTriangle size={16} />}
        <span className="grow">{lastChange.message}</span>
        {lastChange.state !== "checking" && <span className="dim">{ago(lastChange.at)}</span>}
      </div>}

      {showSkins && <section className="set-box">
        <div className="set-box-head"><RowTitle help="Change the look right away. No restart.">Skins</RowTitle></div>
        <div className="cat-grid">
          {showBuiltin && <SkinCard name="Field Manual" by="Built in" words="The built-in dark and light workspace look." colors={BUILTIN_SWATCHES} active={data.activeSkin === null}>
            {data.activeSkin !== null && <Button size="sm" disabled={locked} onClick={() => void activateSkin(null)}>{busyId === "activate:builtin" ? "Switching…" : "Use"}</Button>}
          </SkinCard>}
          {showHostSkin && data.hostSkin && <SkinCard name={data.hostSkin.name} by="This OS's own look" words="Set in this OS's server settings." colors={[data.hostSkin.themeColor.dark || "#15181c", data.hostSkin.themeColor.light || "#f4efea"]}
            active={data.activeSkin === "host"} problem={data.hostSkin.valid ? null : data.hostSkin.problem ?? "This skin can't be switched on."}>
            {data.activeSkin !== "host" && <Button size="sm" disabled={!data.hostSkin.valid || locked} onClick={() => void activateSkin("host")}>{busyId === "activate:host" ? "Switching…" : "Use"}</Button>}
          </SkinCard>}
          {shownSkins.map((item) => {
            const busy = busyId === `skin:${item.id}` || busyId === `activate:${item.id}`;
            const more: MenuItem[] = [
              ...(!item.installed ? [{ label: "Install without switching", onClick: () => void installSkin(item, false) }] : []),
              ...(item.installed && item.updateAvailable && item.removable && !item.active ? [{ label: "Use", onClick: () => void activateSkin(item.id) }] : []),
              ...(item.active ? [{ label: "Go back to Field Manual", onClick: () => void activateSkin(null) }] : []),
              ...(item.installed && item.removable ? [{ label: "Remove skin", danger: true, onClick: () => void removeSkin(item) }] : []),
            ];
            return (
              <SkinCard key={item.id} name={item.name} by={item.updateAvailable ? "Update available" : item.author || (item.official ? "Official" : "Yours")} words={item.description || undefined} colors={item.swatches} active={item.active}>
                {item.installed && item.updateAvailable && item.removable ? <Button size="sm" disabled={busy || restarting} onClick={() => void installSkin(item, false)}>Update</Button>
                  : !item.installed ? <Button size="sm" disabled={busy || restarting} onClick={() => void installSkin(item, true)}>{busy ? "Installing…" : "Get and use"}</Button>
                  : !item.active && <Button size="sm" disabled={busy || restarting} onClick={() => void activateSkin(item.id)}>{busy ? "Switching…" : "Use"}</Button>}
                {more.length > 0 && <Menu label={`More for ${item.name}`} items={more} disabled={busy || restarting} />}
              </SkinCard>
            );
          })}
        </div>
      </section>}

      {showAddons && <RowGroup title="Add-ons" help="Extra features. Each one is checked in a separate copy before it's switched in.">
        {!data.canInstallAddons && data.whyNoAddons && <Row label="Installing add-ons" state={data.whyNoAddons}><span className="dim">Off</span></Row>}
        {!shownAddons.length && <div className="set-row"><div className="set-hint">{tab === "installed" ? "No add-ons installed yet." : "No matching add-ons."}</div></div>}
        {shownAddons.map((item) => {
          const busy = busyId === `addon:${item.id}`, ask = () => askAddon(item);
          return (
            <Row key={item.id} label={addonName(item)} state={item.problem || (item.category === "Branch" ? undefined : item.description) || undefined}
              hint={[item.author && `By ${item.author}.`, item.permissions.length && `Can use: ${item.permissions.join(", ")}.`].filter(Boolean).join(" ") || undefined}>
              {!item.installed ? <Button disabled={!data.canInstallAddons || busy || restarting} onClick={ask}>Install</Button> : <>
                {item.updateAvailable && data.canInstallAddons && <Button disabled={busy || restarting} onClick={ask}>Update</Button>}
                {!item.removable && <span className="dim">Included</span>}
                {item.removable && data.canInstallAddons && <Button kind="ghost" disabled={busy || restarting} onClick={() => void removeAddon(item)}>{busy ? "Removing…" : "Remove"}</Button>}
              </>}
            </Row>
          );
        })}
      </RowGroup>}

      {(tab === "all" || tab === "templates") && <RowGroup title="Setups" help="A look, add-ons and areas put together. You see every piece before anything is installed.">
        {!shownTemplates.length && <div className="set-row"><div className="set-hint">No matching setups right now.</div></div>}
        {shownTemplates.map((tpl) => {
          const busy = busyId === `plan:${tpl.id}` || busyId === `template:${tpl.id}`, action = templateCardAction(tpl);
          const pieces: { kind: TemplatePlanPiece["kind"]; name: string; status?: TemplatePlanPiece["status"] }[] = tpl.plan?.pieces ?? tpl.recipe ?? [];
          return (
            <Row key={tpl.id} label={tpl.name} state={action.note || tpl.description || "A ready-made setup"}
              hint={<>By {tpl.author}. {pieces.map((x) => `${pieceKindLabel(x.kind)}: ${x.name}${x.status === "unavailable" ? " (not available here)" : ""}`).join(". ")}</>}>
              <Button disabled={!action.opens || busy || locked} onClick={(e) => void openTemplateReview(tpl, e.currentTarget)}>{busyId === `plan:${tpl.id}` ? "Opening…" : action.label}</Button>
            </Row>
          );
        })}
      </RowGroup>}

      {consentAddon && (
        <Dialog title={`Install ${consentAddon.name}?`} icon={<ShieldAlert size={18} />} className="cat-modal" busy={!!busyId}
          onClose={() => askAddon(null)}
          footer={<>
            <Button kind="ghost" disabled={!!busyId} onClick={() => askAddon(null)}>Cancel</Button>
            <Button kind="primary" disabled={!consentChecked || !!busyId} onClick={() => void confirmInstallAddon()}>
              {busyId === `addon:${consentAddon.id}` ? "Checking & building…" : "Install & Rebuild"}
            </Button>
          </>}>
          <div className="cat-modal-body">
            <div className="cat-modal-warn">
              <strong>Security notice:</strong> Add-ons run server code as the same user as your OS. Only official Bruce Works add-ons are allowed here, verified against their pinned release before anything is written. Your OS is checked and built with the add-on in a separate copy first, so nothing changes if that fails. Then it switches over and restarts briefly, and if it doesn't start cleanly it puts everything back on its own. The add-on stays through later OS updates, and each update is checked with it first.
            </div>
            <div className="cat-modal-facts">
              <div><strong>Version:</strong> v{consentAddon.version}{consentAddon.author ? ` by ${consentAddon.author}` : ""}</div>
              <div><strong>Source:</strong> {consentAddon.sourceLabel}</div>
              {consentAddon.permissions.length > 0 && (
                <div><strong>Permissions:</strong> {consentAddon.permissions.join(", ")}</div>
              )}
            </div>
            <label className="cat-consent-row">
              <input type="checkbox" checked={consentChecked} onChange={(e) => setConsentChecked(e.target.checked)} />
              <span>I understand this add-on runs code on my OS and I trust its source.</span>
            </label>
            <FormError>{dialogErr}</FormError>
          </div>
        </Dialog>
      )}

      {review && (
        <Dialog title={`Install ${review.plan.name}?`} icon={<Layers size={18} />} className="cat-modal" busy={!!busyId} onClose={closeTemplateReview}
          footer={<>
            <Button kind="ghost" disabled={!!busyId} onClick={closeTemplateReview}>Cancel</Button>
            <Button kind="primary" disabled={!review.plan.canInstall || (review.plan.runsCode && !templateConsent) || !!busyId} onClick={() => void confirmInstallTemplate()}>
              {busyId === `template:${review.plan.id}` ? (review.plan.runsCode ? "Checking & building…" : "Installing…") : "Install setup"}
            </Button>
          </>}>
          <div className="cat-modal-body" ref={modalRef}>
            <div className="cat-modal-facts">
              <div><strong>Setup by:</strong> {review.plan.author}</div>
              <div>Each piece is installed on its own and stays yours to remove or switch off later. None of the author's own settings, data or keys come with it.</div>
            </div>
            <div className="cat-plan-list">
              {review.plan.pieces.map((piece) => {
                const st = pieceStatusLabel(piece.status);
                return (
                  <div key={`${piece.kind}:${piece.id}`} className={`cat-plan-row ${piece.status === "unavailable" ? "unavailable" : ""}`}>
                    <div className="cat-plan-top">
                      <span>{pieceKindLabel(piece.kind)}: {piece.name}</span>
                      <span className={`chip ${st.cls}`}>{st.text}</span>
                    </div>
                    <div className="cat-plan-by">By {piece.author}</div>
                    <div className="cat-plan-sub">{piece.note ?? piece.touches}</div>
                  </div>
                );
              })}
            </div>
            {!review.plan.canInstall && (
              <div className="cat-modal-facts cat-nothing-applies">
                <div>Nothing in this setup can be put in on this OS right now, so there's nothing to install. Each piece above says why.</div>
              </div>
            )}
            {review.plan.runsCode ? (
              <>
                <div className="cat-modal-warn">
                  <strong>Security notice:</strong> This setup includes an official Bruce Works add-on, which runs code on your OS. Every piece is checked against its pinned release before anything is written, and your OS is checked and built with the whole setup in a separate copy first, so nothing changes if that fails. Then it switches over and restarts briefly, and if it doesn't start cleanly everything in the setup is put back on its own. Its add-ons stay through later OS updates.
                </div>
                <label className="cat-consent-row">
                  <input type="checkbox" checked={templateConsent} onChange={(e) => setTemplateConsent(e.target.checked)} />
                  <span>I looked over every piece above and understand the add-ons in it run code on my OS.</span>
                </label>
              </>
            ) : (
              <div className="cat-modal-facts">
                <div>No add-on in this setup will be installed, so nothing here runs code and your OS doesn't restart.</div>
              </div>
            )}
            <FormError>{dialogErr}</FormError>
          </div>
        </Dialog>
      )}
    </div>
  );
}
