// Settings: six groups, each a few pages (GROUPS and PAGES below), and "Find a setting" over all of them
// (lib/settings-index.ts). The side panel picks the group, the tabs on the page pick the page. Look, Start-up, Crew and
// voice mode are stored in this browser (localStorage); the rest on the server, so every device sees the same. Host config
// (workspaces, library, finance…) stays in the config file on the server.
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Bot, Eye, EyeOff, FileJson, KeyRound, LayoutGrid, Palette, RotateCcw, Search, SlidersHorizontal, Smartphone, Sparkles, type LucideIcon } from "lucide-react";
import { VoiceModeRows } from "./settings-voice";
import { SpelledNames } from "./settings-spelled";
import { Row, RowGroup } from "./settings-row";
import { HelpToggle } from "../components/Help";
import { RealtimeVoiceSettings } from "./realtime-voice-settings";
import { useStore, navGroups, navItems, allViews, DEFAULT_PREFS, type Prefs, type ViewId } from "../lib/store";
import { familyOf, moveFamily, type NavItem, type NavRow } from "../lib/nav-groups";
import { findSettings, type Found } from "../lib/settings-index";
import { useData } from "../lib/data";
import { toast } from "../lib/store";
import { Button, IconButton, Menu, PageHead, Portrait, Seg, Switch, Tabs } from "../components/ui";
import { navIcon, VIEW_ICON } from "../shell/Chrome";
import { openOnboarding } from "../shell/Onboarding";
import { NotifySettings } from "./settings-notify";
import { FeatureSettings } from "./settings-features";
import { SchoolSettings } from "./settings-school";
import { SigninSettings } from "./settings-signins";
import { CacSettings } from "./settings-cac";
import { SpacesSettings } from "./settings-spaces";
import { PhonesSettings } from "./settings-phones";
import { TrainingSettings } from "./settings-training";
import { StudioButton, StudioHint } from "../studio/Studio";
import { UpdatesSettings } from "./settings-updates";
import { ConnectorSettings } from "./settings-connectors";
import { AiAccessSettings } from "./settings-ai-access";
import { ShareAddressSettings } from "./settings-share-addresses";
import { ABSENT, Agent, AGENT_PICTURE, has, INSTANCE, ME, PRODUCT, SKIN, STOCK } from "../lib/instance";
import { useStripFade } from "../components/strip-fade";
import { usePhone } from "../lib/viewport";
import { FEATURE_REGISTRY, type FeatureKey } from "../lib/instance-defs";
import "./settings.css";

// needs: only while that area is on. where: what the page's kicker says about where its choices are kept.
type PageId = "appearance" | "sidebar" | "spaces" | "startup" | "crew" | "voice" | "features" | "signins" | "aiAccess" | "connectors" | "sharing" | "signing" | "notifications" | "phones" | "school" | "training" | "updates" | "advanced";
type GroupId = "look" | "areas" | "ai" | "phones" | "accounts" | "system";
const HERE = "saved in this browser", SERVER = "kept on the server, for every device";
// Six groups, a few pages in each (2026-12-24: seventeen in one list was too much): the side panel picks the
// group, the tabs at the top of the page pick the page in it.
const GROUPS: { id: GroupId; label: string; Icon: LucideIcon }[] = [
  { id: "look", label: "Look", Icon: Palette },
  { id: "areas", label: "Areas", Icon: LayoutGrid },
  { id: "ai", label: "Crew and AI", Icon: Bot },
  { id: "phones", label: "Phones and Alerts", Icon: Smartphone },
  { id: "accounts", label: "Accounts", Icon: KeyRound },
  { id: "system", label: "System", Icon: SlidersHorizontal },
];
const PAGES: { id: PageId; group: GroupId; label: string; where: string; needs?: FeatureKey; owner?: true }[] = [
  { id: "appearance", group: "look", label: "Appearance", where: "mostly saved in this browser" },
  { id: "sidebar", group: "look", label: "Sidebar", where: HERE },
  { id: "features", group: "areas", label: "Features", where: SERVER },
  { id: "spaces", group: "areas", label: "Spaces", where: SERVER, needs: "spaces" }, // which tabs each space shows; upload names (settings-spaces.tsx)
  { id: "school", group: "areas", label: "School", where: SERVER, needs: "school" },
  { id: "crew", group: "ai", label: "Crew", where: HERE }, // how a chat sends; Studio's prompt helper
  { id: "voice", group: "ai", label: "Voice", where: "voice mode in this browser, voices on the server", needs: "crew" }, // replies read aloud, and calls
  { id: "aiAccess", group: "ai", label: "AI Access", where: SERVER, owner: true }, // Scoped keys & Remote MCP for ChatGPT, Grok, Claude (works even without Crew/Hermes)
  { id: "connectors", group: "ai", label: "Connect an AI", where: SERVER, needs: "crew", owner: true }, // AIs that can sit in rooms (settings-connectors.tsx)
  { id: "phones", group: "phones", label: "Phones", where: SERVER, needs: "appLine", owner: true },
  { id: "notifications", group: "phones", label: "Notifications", where: SERVER, needs: "notifications" },
  { id: "signins", group: "accounts", label: "Sign-ins", where: SERVER },
  { id: "signing", group: "accounts", label: "Signing", where: SERVER, needs: "office" }, // the Macs that sign PDFs with a CAC (settings-cac.tsx)
  { id: "sharing", group: "accounts", label: "Web Addresses for Sharing", where: "this OS", needs: "projects", owner: true }, // the public names projects share on (settings-share-addresses.tsx)
  { id: "startup", group: "system", label: "Start-Up", where: HERE },
  { id: "updates", group: "system", label: "Updates", where: "this OS", owner: true },
  { id: "training", group: "system", label: "Training", where: "every how-to video, from the Library" }, // views/help.tsx: play any of them, or go to its answer in Help
  { id: "advanced", group: "system", label: "Advanced", where: "this OS" },
];
// a page's older names, for links and saved layouts made before it was split ("?view=settings&section=general")
const MOVED: Record<string, PageId> = { general: "startup", studio: "crew" };
const pages = () => PAGES.filter((x) => (!x.needs || has(x.needs)) && (!x.owner || ME.role === "owner") && (x.id !== "crew" || has("crew") || has("studio")))
  .map((x) => (x.id === "crew" && !has("crew") ? { ...x, label: "Studio" } : x)); // no crew here: only Studio's helper is on it
/** The page to show for what the store holds: a page id, an old name, or something that's switched off. */
const pageOf = (id: string) => { const all = pages(); return all.find((x) => x.id === (MOVED[id] ?? id)) ?? all[0]; };
const groups = () => { const all = pages(); return GROUPS.map((g) => ({ ...g, pages: all.filter((x) => x.group === g.id) })).filter((g) => g.pages.length); };

export function SettingsSide() {
  const { s, d } = useStore();
  const at = pageOf(s.settingsPage);
  return (
    <>
      {groups().map((g) => (
        <button key={g.id} aria-label={g.label} className={`row set-group ${at.group === g.id && s.active === "view:settings" ? "selected" : ""}`}
          onClick={() => { if (at.group !== g.id) d({ type: "settingsPage", page: g.pages[0].id }); d({ type: "open", tab: { id: "view:settings", kind: "view", view: "settings", title: "Settings" } }); }}>
          <g.Icon size={16} strokeWidth={1.9} aria-hidden />
          <span className="grow">{g.label}</span>
        </button>
      ))}
    </>
  );
}

/** Any setting by name: opens its page and marks the row. */
function FindSetting() {
  const { d } = useStore();
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const names = new Map(GROUPS.map((g) => [g.id, g.label]));
  const found = findSettings(q, pages().map((x) => ({ id: x.id, label: x.label, where: names.get(x.group)! })),
    [...FEATURE_REGISTRY.filter((f) => !ABSENT.includes(f.id) && f.id !== "market").map((f) => ({ label: f.label, page: "features", also: "switch on off area" })),
      { label: "Market", ...(has("market") ? { page: "appearance", also: "add-ons skins setups templates store catalog install" } : { page: "features", also: "switch on off area" }), owner: true }], ME.role === "owner");
  const go = (x: Found) => { setQ(""); d({ type: "settingsPage", page: x.page }); if (x.row) markRow(x.near ?? x.label); };
  return (
    <div className="set-find" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setQ(""); }}>
      <Search size={14} aria-hidden />
      <input className="input" type="search" role="combobox" aria-label="Find a setting" aria-expanded={!!q.trim()} aria-controls="set-find-list" aria-activedescendant={found[at] ? `set-find-${at}` : undefined}
        placeholder="Find a setting" value={q} onChange={(e) => { setQ(e.target.value); setAt(0); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(0, Math.min(found.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))); }
          else if (e.key === "Enter" && found[at]) { e.preventDefault(); go(found[at]); }
          else if (e.key === "Escape") setQ("");
        }} />
      {q.trim() && <div className="set-find-list" id="set-find-list" role="listbox" aria-label="Settings found">
        {found.map((x, i) => (
          <button key={`${x.page}:${x.label}`} id={`set-find-${i}`} role="option" aria-selected={i === at} className={i === at ? "on" : ""} onMouseEnter={() => setAt(i)} onClick={() => go(x)}>
            <b>{x.label}</b><span>{x.where}</span>
          </button>
        ))}
        {!found.length && <div className="set-find-none">Nothing called that in Settings.</div>}
      </div>}
    </div>
  );
}
/** Bring a setting into view and mark it for a moment. Some pages load their rows first, so it looks for a few seconds. */
function markRow(label: string) {
  const until = Date.now() + 4000;
  const look = () => {
    const el = [...document.querySelectorAll<HTMLElement>(".editor .set-label, .editor .sec .label, .editor .set-nav-group, .editor .set-box-title")].find((x) => (x.textContent ?? "").trim().startsWith(label));
    if (!el) return void (Date.now() < until && setTimeout(look, 120));
    const row = el.closest<HTMLElement>(".set-row, .feat-card, .sec, .set-box") ?? el;
    row.scrollIntoView({ block: "center" });
    row.classList.add("set-found");
    setTimeout(() => row.classList.remove("set-found"), 2600);
  };
  setTimeout(look, 60);
}

/** The primary agent's picture is shared. Preview locally until the owner chooses Save. */
function AgentPictureRow() {
  const { d } = useStore();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState<{ file: File; url: string } | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => () => { if (pick) URL.revokeObjectURL(pick.url); }, [pick]);
  const choose = (file: File) => {
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || !file.size || file.size > 5 * 1024 * 1024) {
      toast(d, "Choose a PNG, JPEG or WebP up to 5 MB.", true);
      return;
    }
    setReady(false);
    setPick({ file, url: URL.createObjectURL(file) });
  };
  const send = async (init: RequestInit) => {
    setBusy(true);
    try {
      const r = await fetch("/os/api/layout/picture", init);
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? "The picture wasn't changed.");
      location.reload();
    } catch (e: any) { setBusy(false); toast(d, e?.message ?? "The picture wasn't changed.", true); }
  };
  return (
    <div className="set-row agent-picture-row">
      <div className="agent-picture-info">
        {pick ? <div className="portrait"><img key={pick.url} src={pick.url} alt={`Preview for ${Agent}`} onLoad={() => setReady(true)}
          onError={() => { setPick(null); toast(d, "That picture couldn't open. Try another image.", true); }} /></div>
          : <Portrait id={INSTANCE.agentId} name={Agent} />}
        <div>
          <div className="set-label">Profile Picture</div>
          {pick ? <div className="set-hint" aria-live="polite">{`Preview for ${Agent}. Save to update Crew and the app.`}</div>
            : <div className="set-hint help">{`${Agent} in Crew and the app. A PNG, JPEG or WebP up to 5 MB.`}</div>}
        </div>
      </div>
      <div className="set-ctl">
        <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => {
          const f = e.target.files?.[0]; e.target.value = ""; if (f) choose(f);
        }} />
        {pick ? <>
          <Button kind="ghost" disabled={busy} onClick={() => setPick(null)}>Cancel</Button>
          <Button kind="primary" disabled={busy || !ready} onClick={() => void send({ method: "PUT", headers: { "content-type": pick.file.type }, body: pick.file })}>Save picture</Button>
        </> : <>
          <Button disabled={busy} onClick={() => input.current?.click()}>Change picture</Button>
          {AGENT_PICTURE && <Button kind="ghost" disabled={busy} onClick={() => void send({ method: "DELETE" })}>Use default</Button>}
        </>}
      </div>
    </div>
  );
}


const lsGet = (k: string, dflt: string) => { try { return localStorage.getItem(k) ?? dflt; } catch { return dflt; } };
const lsSet = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} };

export function SettingsMain() {
  const { s, d } = useStore();
  const { studio } = useData();
  const p = s.prefs;
  const set = (prefs: Partial<Prefs>) => d({ type: "prefs", prefs });
  const [enterMode, setEnterMode] = useState(() => lsGet("bwos.comms.enterMode", "steer"));
  const [via, setVia] = useState(() => lsGet("bwos.studio.enhanceVia", "codex"));
  const enhancers: { id: string; name: string }[] | null = studio?.enhancers ?? null; // the ones that work here
  // a link like "?view=settings&section=notifications" (the bell's footer, a push about a device) opens that page
  const page = pageOf(s.settingsPage);
  const all = groups(), group = all.find((x) => x.id === page.group)!;
  // the strip of groups repeats the side panel's menu: shown only where that menu isn't beside the page (the panel
  // closed, or a phone, where the panel is a drawer over it). A narrow screen scrolls either strip, with a fade where
  // it's cut, and keeps the open tab in sight.
  const phone = usePhone();
  const showStrip = !s.sideOpen || phone;
  const [strip, setStrip] = useState<HTMLDivElement | null>(null), [sub, setSub] = useState<HTMLDivElement | null>(null);
  useStripFade(strip);
  useStripFade(sub);
  useEffect(() => { for (const el of [strip, sub]) el?.querySelector<HTMLElement>("button.on")?.scrollIntoView({ block: "nearest", inline: "center" }); }, [page.id, strip, sub]);

  const grouped = p.navGrouped !== false, items = navItems(p, null, true);
  const move = (list: NavItem<ViewId>[], i: number, dir: -1 | 1) => {
    const [first, second] = dir < 0 ? [list[i], list[i - 1]] : [list[i + 1], list[i]];
    if (!first || !second) return;
    const g = navGroups(p), at = moveFamily<ViewId>({ top: g.top.map((x) => x.id), bottom: g.bottom.map((x) => x.id) }, familyOf(first, grouped), { before: familyOf(second, grouped) });
    set({ navTop: at.top, navBottom: at.bottom });
  };
  const toggleHidden = (id: ViewId) => set({ navHidden: p.navHidden.includes(id) ? p.navHidden.filter((x) => x !== id) : [...p.navHidden, id] });

  // one button of the bar a row: its areas' names under it, up and down, then an eye (or, for a group, one tick each)
  const eye = (v: NavRow<ViewId>) => <IconButton label={v.hidden ? `Show ${v.label} in the sidebar` : `Hide ${v.label} from the sidebar`} title={v.id === "settings" ? "Settings always stays" : v.hidden ? "Show in sidebar" : "Hide from sidebar"}
    disabled={v.id === "settings"} onClick={() => toggleHidden(v.id)} icon={v.hidden ? <EyeOff size={14} /> : <Eye size={14} />} />;
  const under = (views: NavRow<ViewId>[]) => { const on = views.filter((v) => !v.hidden).map((v) => v.label), off = views.filter((v) => v.hidden).map((v) => v.label); return [on.join(", "), off.length && `hidden: ${off.join(", ")}`].filter(Boolean).join(" · "); };
  const navList = (list: NavItem<ViewId>[], title: string, help?: string) => (
    <RowGroup title={title} help={help}>
      {list.map((v, i) => {
        const Icon = navIcon(v.id);
        return (
          <div key={v.id} className={`list-row flush set-nav-row ${v.hidden ? "is-hidden" : ""}`}>
            <Icon size={16} aria-hidden />
            <div className="list-row-main"><span className="list-row-title">{v.label}</span>{v.group ? <span className="list-row-meta">{under(v.views)}</span> : v.hidden && <span className="list-row-meta">Hidden</span>}</div>
            {v.key && <span className="set-nav-key" title={`⌘${v.key} opens it`}>⌘{v.key}</span>}
            <div className="row-acts">
              <IconButton label={`Move ${v.label} up`} title="Move up" disabled={p.navSort === "alphabetical" || i === 0} onClick={() => move(list, i, -1)} icon={<ArrowUp size={14} />} />
              <IconButton label={`Move ${v.label} down`} title="Move down" disabled={p.navSort === "alphabetical" || i === list.length - 1} onClick={() => move(list, i, 1)} icon={<ArrowDown size={14} />} />
              {v.group ? <Menu label={`Show or hide what's in ${v.label}`} icon={<Eye size={14} />} kind="ghost" align="end" items={v.views.map((x) => ({ label: x.label, on: !x.hidden, disabled: x.id === "settings", onClick: () => toggleHidden(x.id) }))} /> : eye(v.views[0])}
            </div>
          </div>
        );
      })}
    </RowGroup>
  );

  return (
    <div className="page">
      <PageHead title={group.label} actions={<><FindSetting /><HelpToggle /></>} />
      {showStrip && <div className="set-tabs-wrap" ref={(el) => setStrip((el?.firstElementChild as HTMLDivElement | null) ?? null)}>
        <Tabs className="set-tabs" label="Settings groups" value={group.id} onChange={(id) => d({ type: "settingsPage", page: all.find((x) => x.id === id)!.pages[0].id })}
          items={all.map((x) => ({ id: x.id, label: x.label }))} />
      </div>}
      {group.pages.length > 1 && <Tabs ref={setSub} className="set-pages" label={`${group.label} pages`} value={page.id} onChange={(id) => d({ type: "settingsPage", page: id })}
        items={group.pages.map((x) => ({ id: x.id, label: x.label }))} />}

      {page.id === "appearance" && <div className="panel set-panel">
        {ME.role === "owner" && <Row label="Skin Studio" hint={<StudioHint />}><StudioButton short /></Row>}
        {ME.role === "owner" && has("market") && <Row label="Market" hint="Skins, add-ons and setups for this OS.">
          <Button onClick={() => d({ type: "view", view: "market" })}>Open</Button>
        </Row>}
        {ME.role === "owner" && <AgentPictureRow />}
        <Row label="Theme" hint={SKIN ? "Dark or light. System follows your device." : "Night Ops dark, or the bone-paper light theme. System follows your Mac."}>
          <Seg value={p.theme} onChange={(theme) => set({ theme })} options={[{ id: "dark", label: "Dark" }, { id: "light", label: "Light" }, { id: "system", label: "System" }]} />
        </Row>
        <Row label="Density" hint="Compact fits more rows in side panels and pages.">
          <Seg value={p.density} onChange={(density) => set({ density })} options={[{ id: "comfortable", label: "Comfortable" }, { id: "compact", label: "Compact" }]} />
        </Row>
        <Row label="Motion" hint="Reduced turns off pulses, the logo loader animation and hazard crawls.">
          <Seg value={p.motion} onChange={(motion) => set({ motion })} options={[{ id: "full", label: "Full" }, { id: "reduce", label: "Reduced" }]} />
        </Row>
        <Row label="Status bar" hint="Links, updates and what's running, along the bottom. Off: it only shows when something's wrong.">
          <Switch label="Status bar" checked={!!p.statusBar} onChange={(statusBar) => set({ statusBar })} />
        </Row>
        <Row label="Clock" hint="The time in the title bar. Click it for the calendar.">
          <Seg value={p.clock} onChange={(clock) => set({ clock })} options={[{ id: "24h", label: "24-hour" }, { id: "12h", label: "12-hour" }]} />
        </Row>
        {/* only where it can ever apply: an iPad or touch tablet (lib/ipad-fit.ts), never a computer or a phone */}
        {window.__bwosFit?.can && <Row label="Fit more on a small iPad" hint="Text and boxes a little smaller on an 11-inch iPad or an iPad mini held upright, so each page has more room.">
          <Switch label="Fit more on a small iPad" checked={p.fitSmallIpad !== false} onChange={(on) => set({ fitSmallIpad: on })} />
        </Row>}
      </div>}

      {page.id === "sidebar" && <div className="set-stack">
        <RowGroup>
          <Row label="Group areas" hint="Areas that belong together share one button, with a tab for each at the top of the page. Off: a button for every area.">
            <Switch label="Group areas" checked={grouped} onChange={(navGrouped) => set({ navGrouped })} />
          </Row>
          <Row label="Order" hint="Custom keeps your own order. A–Z puts Command first and sorts the rest alphabetically without losing your custom order.">
            <Seg value={p.navSort ?? "custom"} onChange={(navSort) => set({ navSort })} options={[{ id: "custom", label: "Custom" }, { id: "alphabetical", label: "A–Z" }]} />
          </Row>
          <Row label="Starting order" state="Puts every button back where it started, with nothing hidden.">
            <Button onClick={() => set({ navTop: DEFAULT_PREFS.navTop, navBottom: DEFAULT_PREFS.navBottom, navHidden: [] })} icon={<RotateCcw size={13} />}>Reset sidebar</Button>
          </Row>
        </RowGroup>
        <div className="set-nav-cols">
          {navList(items.top, "Top of the Bar", "Drag buttons in the sidebar to reorder them, or right-click one to move, hide or jump into it. ⌘ numbers follow the top of the bar. On a phone the tab bar shows as many of these as fit, in this order, and More holds the rest.")}
          <div className="set-stack">
            {items.more.length > 0 && <RowGroup title="Behind More">
              {items.more.map((v) => { const Icon = VIEW_ICON[v.id]; return (
                <div key={v.id} className={`list-row flush set-nav-row ${v.hidden ? "is-hidden" : ""}`}>
                  <Icon size={16} aria-hidden />
                  <div className="list-row-main"><span className="list-row-title">{v.label}</span>{v.hidden && <span className="list-row-meta">Hidden</span>}</div>
                  <div className="row-acts">{eye(v)}</div>
                </div>
              ); })}
            </RowGroup>}
            {items.bottom.length > 0 && navList(items.bottom, "Bottom of the Bar")}
          </div>
        </div>
      </div>}

      {page.id === "startup" && <div className="panel set-panel">
        <Row label="Open on" hint="Where the OS lands when you load it.">
          <select className="select" style={{ width: 220 }} value={p.startView} onChange={(e) => set({ startView: e.target.value as Prefs["startView"] })}>
            <option value="last">Where I left off</option>
            {allViews().filter((v) => v.id !== "settings").map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
          </select>
        </Row>
        {has("demo") && <Row label="Demo Mode" hint="Made-up projects, files and numbers, for recordings and screenshots. Your name and your agents' names still show.">
          <Switch label="Demo Mode" checked={s.demo} onChange={(on) => d({ type: "demo", on })} />
        </Row>}
        {ME.role === "owner" && <Row label="Setup walkthrough" hint="Tailor your workspace track, starter blocks, AI agent connection, and look.">
          <Button onClick={() => openOnboarding()} icon={<Sparkles size={13} />}>Run setup walkthrough</Button>
        </Row>}
      </div>}

      {page.id === "voice" && <div className="set-stack">
        <RowGroup title="Read Aloud"><VoiceModeRows p={p} set={set} /></RowGroup>
        {ME.role === "owner" && <SpelledNames />}
        <RealtimeVoiceSettings />
      </div>}

      {page.id === "crew" && <div className="panel set-panel">
        {has("crew") && <Row label="Enter while an agent is working" hint="Steer adds to what they're doing now; Interrupt stops them and sends; Queue waits until they finish.">
          <Seg value={enterMode} onChange={(v) => { setEnterMode(v); lsSet("bwos.comms.enterMode", v); toast(d, "Applies to the next Crew chat you open"); }}
            options={[{ id: "steer", label: "Steer" }, { id: "interrupt", label: "Interrupt" }, { id: "queue", label: "Queue" }]} />
        </Row>}
        {has("studio") && <Row label="Enhance with" hint="Who rewrites Studio prompts by default. Codex is fastest; an agent brings their own taste and memory.">
          <select className="select" style={{ width: 220 }} value={enhancers?.some((x) => x.id === via) ? via : enhancers?.[0]?.id ?? ""} disabled={!enhancers?.length}
            title={enhancers && !enhancers.length ? "No helper is signed in on this OS. Sign in Codex in Sign-ins, or give an agent a key." : undefined}
            onChange={(e) => { setVia(e.target.value); lsSet("bwos.studio.enhanceVia", e.target.value); }}>
            {!enhancers ? <option value="">…</option> : enhancers.length ? enhancers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>) : <option value="">No helper signed in</option>}
          </select>
        </Row>}
      </div>}

      {page.id === "spaces" && <SpacesSettings />}
      {page.id === "features" && <FeatureSettings />}
      {page.id === "signins" && <SigninSettings />}
      {page.id === "phones" && <PhonesSettings />}
      {page.id === "signing" && <CacSettings />}
      {page.id === "notifications" && <div className="set-stack"><NotifySettings /></div>}
      {page.id === "school" && <SchoolSettings />}
      {page.id === "training" && <TrainingSettings />}
      {page.id === "updates" && <UpdatesSettings />}
      {page.id === "aiAccess" && <AiAccessSettings />}
      {page.id === "connectors" && <ConnectorSettings />}
      {page.id === "sharing" && <ShareAddressSettings />}

      {page.id === "advanced" && <div className="panel set-panel">
        {(!STOCK || SKIN) && <Row label="This OS" hint="Its name, owner and look come from the server config (instance, skin): see docs/INSTALL.md and docs/SKINS.md.">
          <span className="muted">{PRODUCT}{SKIN ? ` · ${SKIN.name}` : ""}</span>
        </Row>}
        {STOCK && has("files") && <Row label="Server config" hint="Workspaces, library folders, finance paths, allowed hosts. Read-only here; edit it on the host (see AGENTS.md §4).">
          <Button onClick={() => d({ type: "open", tab: { id: "file:0:bwos.config.json", kind: "file", view: "files", title: "bwos.config.json", payload: { ws: 0, path: "bwos.config.json" } } })} icon={<FileJson size={13} />}>
            Open config
          </Button>
        </Row>}
        <Row label="Reset layout" state="Closes every tab and restores panel sizes. Settings on this page are kept.">
          <Button onClick={() => { try { localStorage.removeItem("bwos.layout.v1"); } catch {} location.reload(); }} icon={<RotateCcw size={13} />}>
            Reset layout
          </Button>
        </Row>
      </div>}
    </div>
  );
}
