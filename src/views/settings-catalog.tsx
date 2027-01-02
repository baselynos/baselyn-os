// The Market (its own button in the left bar; it was Settings → Market): the zero-hosting catalog as a shop (its front, cards and pages are market.tsx): Skins (switched live,
// no restart), Add-ons (with explicit code-execution consent) and Setups (recipes: a look, add-ons and switches put
// together, looked over piece by piece and installed with one confirm). Add-on changes, a template's included, are checked in a separate copy first,
// then switched in; after the restart the OS checks it started cleanly and puts everything back on its own if not.
// Plain words only on screen: never a commit, checksum, file path or error code (the pins ride along in requests).
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, Layers, ListFilter, RefreshCw, ShieldAlert, Undo2 } from "lucide-react";
import { api, del, post } from "../lib/api";
import { ago } from "../lib/format";
import { plainError } from "../lib/plain-error";
import { toast, useStore } from "../lib/store";
import { ADDON, addonName, madeBy, pieceDoes, SETUP, SKIN, worthNaming } from "../lib/market-words";
import { focusables, templateCardAction, trapTab } from "../lib/template-card";
import { StudioButton } from "../studio/Studio";
import "./settings-catalog.css";
import { confirmBox, Dialog } from "../components/Dialog";
import { Button, IconButton, Loading, Menu, PageHead, Sec, Seg } from "../components/ui";
import type { MenuItem } from "../components/ContextMenu";
import { KIND, Stage, WareCard, WarePage, type Ware, type WareKind } from "./market";
import { Row, RowGroup } from "./settings-row";
import { FormError } from "./form-error";

type CatalogSkinItem = {
  preview?: string;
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
  /** the shop's words and pictures, and what's picked for its front (an older server or catalog leaves it out) */
  shop?: { items: Record<string, { line: string; about: string; can: string[]; icon: string; pictures: Ware["pictures"]; cover?: Ware["cover"]; wide?: Ware["wide"]; price?: number; added?: string }>; picks: string[]; send: string };
  canInstallAddons: boolean;
  whyNoAddons: string | null;
  lastAddonChange?: AddonChange | null;
};

type FilterTab = "latest" | "browse" | "installed";
const TABS: { id: FilterTab; label: string }[] = [
  { id: "latest", label: "Latest" }, { id: "browse", label: "Browse" }, { id: "installed", label: "Yours" },
];
const SHELF: Record<WareKind, string> = { setup: "Setups", skin: "Skins", addon: "Add-ons" };
const kinds = Object.keys(SHELF) as WareKind[];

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

/** The page with its name on it, before the list is here or when it can't be had. */
const Bare = ({ children }: { children: ReactNode }) => <div className="page mk-view"><PageHead title="Market" />{children}</div>;
export function MarketMain() {
  const { d } = useStore();
  const [data, setData] = useState<CatalogPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<FilterTab>("latest");
  const [pick, setPick] = useState("");
  const [kind, setKind] = useState("");
  const [price, setPrice] = useState("");
  const [sort, setSort] = useState("picked");
  const [query, setQuery] = useState("");
  const [sifting, setSifting] = useState(false); // on a phone the pickers wait behind Filter; everywhere else they're on the page
  const [open, setOpen] = useState<string | null>(null); // the thing whose own page is up
  const back = useRef<string | null>(null); // the card it was opened from: it gets the focus again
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
      if (refresh && !next.offline) toast(d, "The Market is up to date");
      if (refresh && next.error) toast(d, next.error, true);
    } catch (e: any) {
      setError(plainError(e, "The Market could not be opened. Try again in a moment."));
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

  // back from a thing's page: its card is where you were
  useEffect(() => {
    if (open || !back.current) return;
    const card = document.querySelector(back.current);
    back.current = null;
    card?.scrollIntoView({ block: "center" });
    card?.querySelector<HTMLElement>("button.mk-open, .mk-do .btn")?.focus({ preventScroll: true });
  }, [open]);
  const see = (key: string, from: string) => { back.current = from; setOpen(key); };
  const browse = (filter = "") => {
    setTab("browse"); setKind(filter); setPrice(""); setQuery("");
    document.querySelector(".cat-head")?.scrollIntoView({ block: "start" });
  };

  if (loading && !data) return <Bare><Loading label="Opening the Market…" /></Bare>;
  if (!data) return <Bare>{error && <div className="banner alert" role="alert"><span className="grow">{error}</span><Button onClick={() => void load(false)}>Try again</Button></div>}</Bare>;

  const locked = !!busyId || restarting;
  const lastChange = data.lastAddonChange && (data.lastAddonChange.state === "checking" || Date.now() - Date.parse(data.lastAddonChange.at) < CHANGE_SHOWN_MS) ? data.lastAddonChange : null;
  const said = (key: string) => data.shop?.items[key];

  const size = (main: boolean) => (main ? ({ kind: "primary" } as const) : ({ size: "sm" } as const));
  // ── what's on the shelves: each thing with its words, its pictures and the one thing to do with it ──
  const SKIN_FACTS = { can: SKIN.can, cant: SKIN.cant, has: [] };
  const builtin: Ware = {
    ...SKIN_FACTS, key: "skin:builtin", kind: "skin", name: "Field Manual", line: "The dark and light look your OS came with.", about: "", by: "Built In", colors: data.activeSkin === null ? LIVE_SWATCHES : BUILTIN_SWATCHES, pictures: [], checked: [], active: data.activeSkin === null, page: false,
    act: () => data.activeSkin !== null && <Button size="sm" disabled={locked} onClick={() => void activateSkin(null)}>{busyId === "activate:builtin" ? "Switching…" : "Use"}</Button>,
  };
  const host: Ware | null = data.hostSkin && {
    ...SKIN_FACTS, key: "skin:host", kind: "skin", name: data.hostSkin.name, line: "Set in this OS's server settings.", about: "", by: "This OS's own look", colors: data.activeSkin === "host" ? LIVE_SWATCHES : [data.hostSkin.themeColor.dark || "#15181c", data.hostSkin.themeColor.light || "#f4efea"], pictures: [], checked: [], active: data.activeSkin === "host", page: false,
    says: data.hostSkin.valid ? null : data.hostSkin.problem ?? "This skin can't be switched on.", bad: true,
    act: () => data.activeSkin !== "host" && <Button size="sm" disabled={!data.hostSkin?.valid || locked} onClick={() => void activateSkin("host")}>{busyId === "activate:host" ? "Switching…" : "Use"}</Button>,
  };
  const skinWare = (item: CatalogSkinItem): Ware => {
    const busy = busyId === `skin:${item.id}` || busyId === `activate:${item.id}`, off = busy || restarting, words = said(`skin:${item.id}`);
    const more: MenuItem[] = [
      ...(!item.installed && !words?.price ? [{ label: "Install without switching", onClick: () => void installSkin(item, false) }] : []),
      ...(!words?.price && item.installed && item.updateAvailable && item.removable && !item.active ? [{ label: "Use", onClick: () => void activateSkin(item.id) }] : []),
      ...(item.active ? [{ label: "Go back to Field Manual", onClick: () => void activateSkin(null) }] : []),
      ...(item.installed && item.removable ? [{ label: "Remove skin", danger: true, onClick: () => void removeSkin(item) }] : []),
    ];
    return {
      ...SKIN_FACTS, key: `skin:${item.id}`, kind: "skin", name: item.name, line: words?.line || item.description, about: words?.about || words?.line || item.description, by: item.updateAvailable ? "Update available" : madeBy(item),
      colors: item.active && !words?.pictures.length ? LIVE_SWATCHES : item.swatches.length ? item.swatches : BUILTIN_SWATCHES, pictures: words?.pictures ?? [], active: item.active,
      preview: item.preview,
      checked: item.inCatalog ? SKIN.shelved : SKIN.yours,
      act: (main, also) => <>
        {!words?.price && item.installed && item.updateAvailable && item.removable ? <Button {...size(main)} disabled={off} onClick={() => void installSkin(item, false)}>Update</Button>
          : !item.installed ? !words?.price && <Button {...size(main)} disabled={off} onClick={() => void installSkin(item, true)}>{busy ? "Installing…" : "Get and Use"}</Button>
          : !item.active && <Button {...size(main)} disabled={off} onClick={() => void activateSkin(item.id)}>{busy ? "Switching…" : "Use"}</Button>}
        {also}
        {more.length > 0 && <Menu label={`More for ${item.name}`} items={more} disabled={off} />}
      </>,
    };
  };
  const addonWare = (item: CatalogAddonItem): Ware => {
    const busy = busyId === `addon:${item.id}`, off = busy || restarting, words = said(`addon:${item.id}`), name = addonName(item);
    return {
      key: `addon:${item.id}`, kind: "addon", name, line: words?.line || (item.category === "Branch" ? "" : item.description), about: words?.about || item.description, by: item.updateAvailable ? "Update available" : madeBy(item), colors: [], pictures: words?.pictures ?? [], icon: words?.icon, has: [],
      can: words?.can.length ? words.can : item.permissions.length ? item.permissions : [item.description || "Adds to what your OS can do"], cant: [],
      checked: ADDON.checked,
      says: item.problem || (open === `addon:${item.id}` && !data.canInstallAddons && !words?.price ? data.whyNoAddons : null), bad: !!item.problem, page: item.inCatalog,
      act: (main, also) => !item.installed ? !words?.price && <><Button {...size(main)} disabled={!data.canInstallAddons || off} title={data.canInstallAddons ? undefined : data.whyNoAddons ?? undefined} onClick={() => askAddon(item)}>Install</Button>{also}</> : <>
        {!words?.price && item.updateAvailable && data.canInstallAddons && <Button {...size(main)} disabled={off} onClick={() => askAddon(item)}>Update</Button>}
        {!item.removable && <span className="dim">Included</span>}
        {item.removable && data.canInstallAddons && <Button size={main ? "md" : "sm"} kind="ghost" disabled={off} onClick={() => void removeAddon(item)}>{busy ? "Removing…" : "Remove"}</Button>}
        {also}
      </>,
    };
  };
  const setupWare = (tpl: CatalogTemplateItem): Ware => {
    const busy = busyId === `plan:${tpl.id}` || busyId === `template:${tpl.id}`, action = templateCardAction(tpl), words = said(`setup:${tpl.id}`);
    const pieces: { kind: TemplatePlanPiece["kind"]; name: string; status?: TemplatePlanPiece["status"] }[] = worthNaming(tpl.plan?.pieces ?? tpl.recipe ?? []);
    const look = data.skins.find((s) => s.name === pieces.find((p) => p.kind === "skin")?.name);
    return {
      key: `setup:${tpl.id}`, kind: "setup", name: tpl.name, line: words?.line || tpl.description, about: words?.about || tpl.description, by: madeBy(tpl), colors: look?.swatches ?? [], pictures: words?.pictures ?? [],
      has: pieces.map((x) => (x.status === "unavailable" ? `${x.name} · Not Here` : x.name)), says: words?.price ? null : action.note || null,
      can: pieces.map(pieceDoes), cant: SETUP.cant,
      checked: SETUP.checked,
      act: (main, also) => !words?.price && <><Button {...size(main)} disabled={!action.opens || busy || locked} onClick={(e) => void openTemplateReview(tpl, e.currentTarget)}>{busyId === `plan:${tpl.id}` ? "Opening…" : action.label}</Button>{also}</>,
    };
  };

  const yours = tab === "installed", latest = tab === "latest" && !query;
  const dress = (w: Ware, tags: string[]) => {
    const item = said(w.key);
    return { ...w, tags, price: item?.price ?? 0, added: item?.added ?? "", mine: yours, cover: item?.cover, wide: item?.wide };
  };
  const every = [
    ...data.skins.map((s) => ({ ...dress(skinWare(s), s.tags), here: yours ? s.installed : s.inCatalog })),
    ...data.addons.filter((a) => a.inCatalog).map((a) => ({ ...dress(addonWare(a), [a.category, ...a.tags]), here: !yours || a.installed })),
    ...(data.templates ?? []).map((t) => ({ ...dress(setupWare(t), t.tags), here: !yours })),
    ...[builtin, host].flatMap((w) => w ? { ...dress(w, ["default"]), here: yours } : []),
  ];
  const all = every.filter((w) => w.here);
  const shown = open && every.find((w) => w.key === open); // (its page stays up when it's taken off this OS from there)
  const newest = all.toReversed().sort((a, b) => b.added.localeCompare(a.added));
  const sold = all.some((w) => w.price); // nothing with a price: nothing to ask about prices
  const picks = (data.shop?.picks ?? []).flatMap((key) => all.find((w) => w.key === key) ?? []);
  const front = latest && (all.length >= 3 || picks.length > 0);
  const sifts = !front && (!yours || all.length > 3), picked = [kind, sold && price, sort !== "picked"].filter(Boolean).length;
  const words = query.toLowerCase().trim().split(/\s+/);
  const matches = (w: Ware, tags: string[] = []) => {
    const text = [w.name, KIND[w.kind], w.line, w.about, w.by, ...w.has, ...tags].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  };
  const wall = (sort === "new" ? newest : all).filter((w) => (!kind || kind === w.kind) && (!sold || !price || (price === "paid") === !!w.price) && matches(w, w.tags));
  if (sort === "name") wall.sort((a, b) => a.name.localeCompare(b.name));
  if (sort === "price") wall.sort((a, b) => a.price - b.price);
  if (sort === "picked") {
    const order = new Map(picks.map((w, i) => [w.key, i]));
    wall.sort((a, b) => (order.get(a.key) ?? picks.length) - (order.get(b.key) ?? picks.length));
  }
  const included = yours && (!kind || kind === "addon") && price !== "paid" ? data.addons.filter((a) => !a.inCatalog).map(addonWare).filter((w) => matches(w)) : [];
  const grid = (list: Ware[], id: string) => <div className="cat-grid" data-shelf={id}>{list.map((w) =>
    <WareCard key={w.key} ware={w} onOpen={(key) => see(key, `[data-shelf="${id}"] [data-ware="${key}"]`)} />)}</div>;
  const fresh = newest.slice(0, 10);
  const shelf = (label: string, list: Ware[], filter = "") => list.length >= 3 && (
    <section className="mk-shelf" key={label}>
      <Sec label={label} right={<Button kind="ghost" onClick={() => browse(filter)}>View All</Button>} />
      {grid(list.slice(0, 10), label)}
    </section>
  );
  return (
    <div className="page mk-view"><div className="set-stack mk">
      {/* one line: the page's name, where you are in it, then what you can do from anywhere in it */}
      {!shown && <div className={front ? "cat-head front" : "cat-head"}><PageHead title="Market"
        chips={<Seg label="Show" value={tab} options={TABS} onChange={(next) => { setTab(next); setQuery(""); setKind(""); setPrice(""); }} />}
        actions={<>
          <input className="input cat-search" type="search" value={query} onChange={(e) => { setQuery(e.target.value); if (tab === "latest") setTab("browse"); }} placeholder="Search Market" aria-label="Search the Market" />
          {sifts && <Button className="cat-sift" aria-expanded={sifting} onClick={() => setSifting(!sifting)} icon={<ListFilter size={16} />}>Filter{picked ? ` · ${picked}` : ""}</Button>}
          <IconButton className="cat-again" label="Refresh the Market" title={data.fetchedAt ? `Refresh the Market · updated ${ago(data.fetchedAt)}` : "Refresh the Market"} disabled={refreshing || restarting}
            onClick={() => void load(true)} icon={<RefreshCw size={16} className={refreshing ? "upd-spin" : undefined} />} />
          <StudioButton />
        </>} /></div>}

      {restarting && <div className="banner" role="status"><RefreshCw size={16} className="upd-spin" /><span className="grow">Restarting your OS with the change. This page comes back on its own, then shows whether it started cleanly.</span></div>}
      {data.error && <div className="banner"><AlertTriangle size={16} /><span className="grow">{data.error}{data.offline ? " Showing the saved copy." : ""}</span></div>}
      {lastChange && <div className={`banner ${lastChange.state === "rolled_back" || lastChange.state === "refused" ? "alert" : ""}`} role="status">
        {lastChange.state === "checking" ? <RefreshCw size={16} className="upd-spin" /> : lastChange.state === "ok" ? <CheckCircle2 size={16} /> : lastChange.state === "rolled_back" ? <Undo2 size={16} /> : <AlertTriangle size={16} />}
        <span className="grow">{lastChange.message}</span>
        {lastChange.state !== "checking" && <span className="dim">{ago(lastChange.at)}</span>}
      </div>}

      {shown ? <WarePage ware={shown} shelf={front ? "Market" : yours ? "Market / Yours" : "Market / Browse"} onBack={() => setOpen(null)} /> : <>
        {front ? <>
          <Stage picks={picks} at={pick} choose={setPick} onOpen={(key) => see(key, ".mk-stage")} />
          {shelf("New", fresh)}
          {/* (a shelf with nothing on it that New hasn't shown already would only say it twice) */}
          {kinds.map((k) => all.some((w) => w.kind === k && !fresh.includes(w)) && shelf(SHELF[k], all.filter((w) => w.kind === k), k))}
        </> : <>
          {sifts && <div className={sifting ? "mk-filters open" : "mk-filters"}>
            <select className="select" aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">Everything</option>{kinds.map((k) => <option key={k} value={k}>{SHELF[k]}</option>)}
            </select>
            {sold && <select className="select" aria-label="Price" value={price} onChange={(e) => setPrice(e.target.value)}>
              <option value="">Any Price</option><option value="free">Free</option><option value="paid">Paid</option>
            </select>}
            <select className="select" aria-label="Sort by" value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="picked">Picked First</option><option value="new">Newest</option><option value="name">Name</option>{sold && <option value="price">Price</option>}
            </select>
          </div>}
          {grid(wall, "wall")}
          {!wall.length && !included.length && <div className="empty-line">Nothing here matches.</div>}
        </>}
        {all.some((w) => w.kind === "addon") && !data.canInstallAddons && data.whyNoAddons && <div className="banner"><span className="grow">{data.whyNoAddons}</span></div>}
        {included.length > 0 && <RowGroup title="Came With This OS">{included.map((w) => <Row key={w.key} label={w.name} state={w.says || w.line || undefined}>{w.act(false)}</Row>)}</RowGroup>}
        {data.shop?.send && !yours && !query && <RowGroup><Row label="Made Something Good?" state="Send in a skin or a setup. We check it, a person looks at it, and then it goes on the shelf with your name on it.">
          <a className="btn" href={data.shop.send} target="_blank" rel="noreferrer">Send Yours<ExternalLink size={14} aria-hidden /></a></Row></RowGroup>}
      </>}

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
    </div></div>
  );
}
