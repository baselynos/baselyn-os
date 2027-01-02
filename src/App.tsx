import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { PanelLeftClose } from "lucide-react";
import { useStore, allViews, navItems } from "./lib/store";
import { opens } from "./lib/nav-groups";
import { DataProvider } from "./lib/data";
import { ActivityBar, AreaTabs, OpenBar, StatusBar, TitleBar } from "./shell/Chrome";
import { Resizer } from "./shell/Resizer";
import { BottomPanel, ConnectDialog, Editor, fetchKind, fetchTab, fetchView, isFlush, JotPopover, NewProject, Palette, rest, SidePart } from "./screens";
import { onProjectWindow, type ProjectWindow } from "./lib/go-to";
import { guess, onWarm, quietly, startWarm, thrifty } from "./lib/warm";
import { startChatAhead } from "./lib/chat-ahead";
import { ProjectsProvider, useScope, assetsPath } from "./lib/projects";
import { ContextMenuHost } from "./components/ContextMenu";
import { NotifyProvider } from "./lib/notify";
import { NotifyBanners, NotifyStrip } from "./shell/Notifications";
import { OpenInApp } from "./shell/OpenInApp";
import { DocDrawerHost } from "./components/DocDrawer";
import { OnboardingHost } from "./shell/Onboarding";
import { uploadTo } from "./lib/upload";
import { toast } from "./lib/store";
import { useData } from "./lib/data";
import { isPhone, usePhone } from "./lib/viewport";
import { DEMO_BLOCKED, isDemo, setDemoNet, setDemoView } from "./lib/demo-mode";
import { endDemoFeatures, featureRev, OWNER_INBOX, setFeatures, SKIN, subscribeFeatures } from "./lib/instance";
import type { FeaturesState } from "./lib/instance-defs";
import { api } from "./lib/api";
import { ErrorBoundary } from "./components/error-boundary";
import { SkinTrial, applyTrial, type Trial } from "./lib/skin-trial";
import { Button, IconButton } from "./components/ui";
import { SideFrame } from "./components/SideSection";
import { LOOK } from "./lib/layout";
import { useFocusViews } from "./lib/focus-views";
import { HelpHost } from "./components/Help";
import { AddonProviders } from "./lib/addon-hooks";

/** The windows that add a project, once one is asked for (lib/go-to.ts). */
function ProjectWindows() {
  const [w, setW] = useState<ProjectWindow | null>(null);
  useEffect(() => { onProjectWindow(setW); return () => onProjectWindow(null); }, []);
  const close = () => setW(null);
  return w?.what === "new" ? <NewProject kind={w.kind} close={close} /> : w ? <ConnectDialog close={close} /> : null;
}

function Shell() {
  const { s, d } = useStore();
  const [trial, wear] = useState<Trial | null>(null);
  const tab = s.tabs.find((t) => t.id === s.active) ?? s.tabs[0];
  const label = allViews().find((v) => v.id === s.view)?.label ?? "";
  useFocusViews(s.view, s.sideOpen, (open) => d({ type: "side", open }));

  // Screens ahead of time (screens.tsx): the one a pointer, a finger or the focus is on at once; then, once the first
  // screen is up, the areas on the bar and the rest, one at a time.
  useEffect(() => {
    const offs = [startWarm(), startChatAhead(), onWarm("view", (v, sure) => (sure ? void fetchView(v) : guess(() => fetchView(v)))), onWarm("tab", (k, sure) => (sure ? void fetchKind(k) : guess(() => fetchKind(k))))];
    let live = true;
    void fetchTab(tab).then(() => {
      if (!live || thrifty()) return;
      const t = setTimeout(() => { const nav = navItems(s.prefs, s.space); offs.push(quietly(rest([...nav.top, ...nav.bottom].flatMap((v) => v.views.map((x) => x.id))))); }, 800);
      offs.push(() => clearTimeout(t));
    });
    return () => { live = false; for (const off of offs) off(); };
  }, []);

  // Settings → appearance: theme (system follows the OS), density, motion — as data-* on <html> for the CSS.
  useEffect(() => {
    const root = document.documentElement;
    const mq = matchMedia("(prefers-color-scheme: light)");
    const mode = trial?.theme ?? s.prefs.theme;
    let undo: (() => void) | undefined;
    const apply = () => {
      const theme = mode === "system" ? (mq.matches ? "light" : "dark") : mode;
      root.dataset.theme = theme;
      undo?.();
      if (trial) undo = applyTrial(trial[theme]);
      // a skin's own bar colour per theme (the phone's status bar, the installed app's title bar)
      const tc = SKIN?.themeColor?.[theme];
      if (tc) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", tc);
    };
    apply();
    root.dataset.density = s.prefs.density;
    root.dataset.motion = s.prefs.motion;
    if (mode === "system") mq.addEventListener("change", apply);
    return () => { mq.removeEventListener("change", apply); undo?.(); };
  }, [trial, s.prefs.theme, s.prefs.density, s.prefs.motion]);

  // Settings → Appearance → Fit more on a small iPad: on or off at once, no reload (the early script, lib/ipad-fit.ts)
  useEffect(() => { window.__bwosFit?.use(s.prefs.fitSmallIpad !== false); }, [s.prefs.fitSmallIpad]);

  // Phones: the side panel is an overlay (styles.css) — close it once something is picked, or on Escape. "Picked" is
  // any place the side panels open: a tab, a mode, a chat or room, a Settings page, a folder, a Help answer…
  const phone = usePhone();
  // Crew on a computer is its own page with its own list of chats (views/crew/): the shell draws no side panel beside it,
  // and ⌘B hides that list instead. The Market is a shop window: the whole width, and no panel anywhere.
  const wide = s.view === "market" || (s.view === "agents" && !phone);
  useEffect(() => {
    if (s.sideOpen && isPhone()) d({ type: "side", open: false });
  }, [s.active, s.contentMode, s.jotMode, s.studioMode, s.studioTool, s.studioDraft?.nonce, s.motionJob,
    s.settingsPage, s.crewMode, s.crewRoom, s.crewChannel, s.commsProfile, s.commsSession, s.messagesPerson, s.webMode,
    s.servicesGroup, s.financeTab, s.libraryFolder, s.helpTopic, s.project, s.schedFocus?.nonce,
    s.schoolFocus?.nonce, s.familyFocus?.nonce, s.addonFocus]);
  useEffect(() => {
    if (!phone || !s.sideOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") d({ type: "side", open: false }); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phone, s.sideOpen]);

  // Files dropped anywhere no view claims them (views call preventDefault) → Library / Inbox / <owner>, or while
  // the OS is scoped to a project, that project's Assets
  const { bumpLibrary } = useData();
  const scope = useScope();
  const dropTo = useRef({ folder: OWNER_INBOX, label: `Library → ${OWNER_INBOX}` });
  dropTo.current = scope && !scope.demo ? { folder: assetsPath(scope.id), label: `${scope.name} → Assets` } : { folder: OWNER_INBOX, label: `Library → ${OWNER_INBOX}` };
  useEffect(() => {
    const isFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
    const over = (e: DragEvent) => { if (isFiles(e)) e.preventDefault(); };
    const drop = async (e: DragEvent) => {
      if (!isFiles(e) || e.defaultPrevented) return;
      e.preventDefault();
      const files = e.dataTransfer!.files;
      if (!files.length) return;
      if (isDemo()) return toast(d, DEMO_BLOCKED);
      try {
        const to = dropTo.current;
        await uploadTo(to.folder, files);
        bumpLibrary();
        toast(d, `Added ${files.length} file${files.length > 1 ? "s" : ""} to ${to.label}`);
      } catch (err: any) { toast(d, err.message, true); }
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => { window.removeEventListener("dragover", over); window.removeEventListener("drop", drop); };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const k = e.key.toLowerCase();
      const inTerm = (e.target as HTMLElement)?.closest?.(".term, canvas");
      if (k === "k") { e.preventDefault(); d({ type: "palette", open: !s.palette }); }
      else if (k === "j" && e.shiftKey) { e.preventDefault(); d({ type: "jot", open: !s.jotOpen }); } // ⌘⇧J: jot something (⌘J stays the terminal)
      else if (k === "b" && !inTerm) { e.preventDefault(); if (s.view !== "market") d({ type: "side", open: !s.sideOpen }); }
      else if (k === "j") { e.preventDefault(); d({ type: "bottom", open: !s.bottomOpen }); }
      else if (/^[1-9]$/.test(k) && !inTerm && !(e.target as HTMLElement)?.closest?.("canvas")) {
        const v = navItems(s.prefs, s.space).top.find((x) => x.key === k); // ⌘N follows your sidebar order (the open space's)
        if (v) { e.preventDefault(); d({ type: "view", view: opens(v, s.view), toggle: true }); }
      }
      else if (k === "w" && e.shiftKey === false && !inTerm && tab) { e.preventDefault(); if (tab.kind !== "view") d({ type: "close", id: tab.id }); } // an opened file, project…: back to where it was opened from
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [s.palette, s.sideOpen, s.bottomOpen, s.jotOpen, tab?.id, s.prefs, s.space]);

  return (
    <div className={`app ${s.demo ? "demo" : ""}`} data-view={s.view} data-layout={LOOK.id === "standard" ? undefined : LOOK.id} style={{ ["--side-w" as any]: `${s.sideW}px` }}>
      {s.demo && <div className="demo-band" aria-hidden />}
      <TitleBar />
      <div className={`main ${s.sideOpen && !wide ? "" : "side-hidden"}`}>
        <ActivityBar />
        {!wide && <aside className="side" style={{ display: s.sideOpen ? "flex" : "none" }}>
          <SideFrame label={label} hide={<IconButton label="Hide side panel" title="Hide side panel (⌘B)" onClick={() => d({ type: "side", open: false })} icon={<PanelLeftClose size={14} />} />}>
            <SidePart view={s.view} />
          </SideFrame>
          <Resizer dir="v" value={s.sideW} min={200} max={520} onChange={(w) => d({ type: "side", w })} />
        </aside>}
        {s.sideOpen && !wide && <button type="button" className="side-scrim" aria-label="Close the side panel" onClick={() => d({ type: "side", open: false })} />}
        <main className="center">
          {/* the notices' band: outside what the panel covers, so one that comes in while it's open is still seen and reached */}
          <NotifyStrip />
          <OpenInApp />
          {trial && <div className="banner mk-trial" role="status"><span className="grow">Trying {trial.name} in this window</span><Button onClick={() => wear(null)}>Take It Off</Button></div>}
          {/* while the panel covers it on a phone, the page behind can't be reached by keyboard or screen reader */}
          <div className="center-body" inert={phone && s.sideOpen && !wide ? true : undefined}>
            {!s.bottomMax && <AreaTabs />}
            {!s.bottomMax && <OpenBar />}
            {!s.bottomMax && (
              <div className={`editor ${isFlush(tab) ? "flush" : ""}`} key={tab?.id}>
                {tab && <ErrorBoundary><SkinTrial.Provider value={{ trial, wear }}><Editor tab={tab} /></SkinTrial.Provider></ErrorBoundary>}
              </div>
            )}
            {s.bottomOpen && <BottomPanel />}
          </div>
        </main>
      </div>
      <StatusBar />
      {s.palette && <Palette />}
      {s.jotOpen && <JotPopover />}
      <ContextMenuHost />
      <HelpHost />
      <ProjectWindows />
      <DocDrawerHost />
      <OnboardingHost />
      <NotifyBanners />
      {s.toast && (
        <div className={`toast ${s.toast.alert ? "alert" : ""}`} key={s.toast.at} role="status">{s.toast.text}
          {s.toast.action && <button className="btn sm toast-act" onClick={() => { s.toast!.action!.run(); d({ type: "toast", text: null }); }}>{s.toast.action.label}</button>}
        </div>
      )}
    </div>
  );
}

// Demo mode (lib/demo-mode.ts): what's drawn switches before the new tree renders; the requests switch once the old
// tree's clean-ups are done (DemoNet is the first thing in it, so its effect runs before anyone else's). Everything
// below remounts, so no real data, request or socket carries over.
function DemoNet({ on }: { on: boolean }) {
  const { d } = useStore();
  useEffect(() => { setDemoNet(on); }, [on]);
  useEffect(() => { if (!on) return; const f = () => toast(d, DEMO_BLOCKED); addEventListener("bwos:demo-blocked", f); return () => removeEventListener("bwos:demo-blocked", f); }, [on]);
  return null;
}

// The feature switches (Settings → Features) can change from another tab or device: ask again whenever this one comes
// back into view, and when demo mode ends (its switches were on screen only). A change re-renders everything below
// App, so whatever asked has() asks again; nothing is remounted, so the page stays where it was.
function FeatureSync({ demo }: { demo: boolean }) {
  useEffect(() => {
    if (demo) return () => { endDemoFeatures(); };
    let live = true;
    const load = () => { api<FeaturesState>("/os/api/features").then((r) => { if (live && r?.features) setFeatures(r.features); }).catch(() => {}); };
    const seen = () => { if (document.visibilityState === "visible") load(); }; // back in view: another tab or device may have changed them
    load();
    document.addEventListener("visibilitychange", seen);
    window.addEventListener("focus", seen);
    window.addEventListener("bwos:features-stale", load);
    return () => { live = false; document.removeEventListener("visibilitychange", seen); window.removeEventListener("focus", seen); window.removeEventListener("bwos:features-stale", load); };
  }, [demo]);
  return null;
}

export default function App() {
  const { s } = useStore();
  useSyncExternalStore(subscribeFeatures, featureRev);
  setDemoView(s.demo);
  return (
    <DataProvider key={s.demo ? "demo" : "live"}>
      <DemoNet on={s.demo} />
      <FeatureSync demo={s.demo} />
      <NotifyProvider>
        <ProjectsProvider>
          <AddonProviders>
            <Shell />
          </AddonProviders>
        </ProjectsProvider>
      </NotifyProvider>
    </DataProvider>
  );
}
