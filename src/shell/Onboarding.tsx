// First-run tactile onboarding walkthrough (shell/Onboarding.tsx):
//   - 6 calm, 1-question screens, each one short list, keyboard shortcuts (1-6, Enter, Esc),
//     dynamic branching follow-ups (Student tracks, Business, Creator, Personal, Everything),
//     customizable starter blocks (Notion-style Pages, Docs/PDFs, Video Library, Canvas Classes, Music, Dev Tools),
//     live Hermes detection, instant theme/density preview, and a list of what was picked at the end.
//   - Auto-opens once on fresh installs (server/onboarding.ts); re-openable anytime from Settings → System → Start-Up or /?setup=1.
import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Briefcase,
  Camera,
  Check,
  Clapperboard,
  Code2,
  Copy,
  FileSpreadsheet,
  Film,
  GraduationCap,
  Headphones,
  Home,
  Layers,
  LayoutGrid,
  Music,
  Palette,
  PlaySquare,
  Receipt,
  RefreshCw,
  Sparkles,
  Terminal,
} from "lucide-react";
import { api, post } from "../lib/api";
import { ME, PRODUCT, setFeatures } from "../lib/instance";
import { toast, useStore, type Prefs } from "../lib/store";
import type { FeaturesState } from "../lib/instance-defs";
import { Logo } from "../components/Logo";
import { Button, copyText, PageHead, Seg, Switch } from "../components/ui";
import { setStartHere } from "../lib/start-here";
import { MessageAudience } from "../views/message-audience";
import type { Network } from "../lib/messages";
import "./onboarding.css";

type OnboardingRole = "student" | "business" | "creator" | "personal" | "everything";
type OnboardingFocus =
  | "cs" | "general" | "creative" | "basics"
  | "client-work" | "finance-first" | "all-business"
  | "video" | "social" | "audio" | "all-creator"
  | "daily" | "household" | "all-personal"
  | "simple" | "builder";
type OnboardingBlock = "pages" | "office" | "youtube" | "school" | "music" | "devtools";
type OnboardingExperience = "simple" | "builder";

type HermesProbe = {
  installed: boolean;
  apiConfigured: boolean;
  keySet: boolean;
  reachable: boolean;
  agentName: string;
  installCommand: string;
  gatewayCommand: string;
};

type OnboardingStatus = {
  start?: boolean;
  canMessage?: boolean;
  relayReady?: boolean;
  /** The mailbox whose yes brings App Links too, or null (server/online.ts bringsLinks). */
  appLinks?: string | null;
  pending: boolean;
  alreadySetUp: boolean;
  product: string;
  owner: string;
  saved: {
    completed: boolean;
    completedAt: string | null;
    role: OnboardingRole;
    focus: OnboardingFocus;
    blocks: OnboardingBlock[];
    experience: OnboardingExperience;
    skippedAgent: boolean;
  };
  hermes: HermesProbe;
};

const TOTAL_STEPS = 6;
const OPEN_EVENT = "bwos:onboarding-open";
export function openOnboarding() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

type ChoiceItem<T extends string> = {
  id: T;
  key: string;
  title: string;
  desc: string;
  Icon: typeof Briefcase;
};

/** One thing to pick, as a row: its icon, its name, a line about it, and a tick when it's on (its number key picks it too). */
function Choice({ item, on, onClick }: { item: ChoiceItem<string>; on: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`list-row ob-choice ${on ? "on" : ""}`} aria-pressed={on} title={item.key ? `Press ${item.key}` : undefined} onClick={onClick}>
      <item.Icon size={18} aria-hidden />
      <span className="list-row-main"><span className="list-row-title">{item.title}</span><span className="list-row-meta">{item.desc}</span></span>
      {on && <Check size={16} className="ob-tick" aria-hidden />}
    </button>
  );
}

const ROLES: ChoiceItem<OnboardingRole>[] = [
  { id: "student", key: "1", title: "Student", desc: "Classes, assignments, lecture notes, study hub.", Icon: GraduationCap },
  { id: "business", key: "2", title: "Business & Clients", desc: "Projects, quotes, invoices, client portals.", Icon: Briefcase },
  { id: "creator", key: "3", title: "Content & Media", desc: "YouTube, Instagram, Studio, Library.", Icon: Clapperboard },
  { id: "personal", key: "4", title: "Personal & Daily", desc: "Jot, Pages, Finance, Family.", Icon: Home },
  { id: "everything", key: "5", title: "Everything", desc: "Start with the full workspace switched on.", Icon: Layers },
];

const ROLE_LABEL: Record<OnboardingRole, string> = {
  student: "Student",
  business: "Business & Clients",
  creator: "Content & Media",
  personal: "Personal & Daily",
  everything: "Full Workspace",
};

const FOCUS_META: Record<OnboardingRole, { title: string; sub: string; items: ChoiceItem<OnboardingFocus>[] }> = {
  student: {
    title: "What kind of student are you?",
    sub: "It sets your starter hub and tools.",
    items: [
      { id: "cs", key: "1", title: "Computer Science & Engineering", desc: "Terminal, code workspaces, repos, labs, and lecture transcripts.", Icon: Code2 },
      { id: "general", key: "2", title: "General, Business & Humanities", desc: "Classes, essays, spreadsheets, PDFs, and study notes.", Icon: BookOpen },
      { id: "creative", key: "3", title: "Design, Art & Media", desc: "Classes, Studio visuals, portfolios, and a shared media library.", Icon: Palette },
      { id: "basics", key: "4", title: "Everyday Basics", desc: "A simple study space, nothing technical.", Icon: Sparkles },
    ],
  },
  business: {
    title: "What do you spend the most time on?",
    sub: "What you open first goes first.",
    items: [
      { id: "client-work", key: "1", title: "Client Projects & Portals", desc: "Shared project hubs, tasks, previews, and deliverables.", Icon: Briefcase },
      { id: "finance-first", key: "2", title: "Quotes, Invoices & Money", desc: "Quotes with QR codes, invoicing, PDF forms, and ledgers.", Icon: Receipt },
      { id: "all-business", key: "3", title: "All-in-One Ops", desc: "Projects, billing, docs, and Notion-style SOPs together.", Icon: Layers },
    ],
  },
  creator: {
    title: "What do you make?",
    sub: "It picks your Studio and Content tools.",
    items: [
      { id: "video", key: "1", title: "YouTube & Video", desc: "Scripts, reference videos with transcripts, and motion tools.", Icon: Film },
      { id: "social", key: "2", title: "Instagram & Social", desc: "Grid planner, carousels, captions, and Studio graphics.", Icon: Camera },
      { id: "audio", key: "3", title: "Music & Audio", desc: "Tagged MP3 playlists, voice takes, and Studio audio.", Icon: Headphones },
      { id: "all-creator", key: "4", title: "Full Studio", desc: "Video, social, images, motion graphics, and voice.", Icon: Clapperboard },
    ],
  },
  personal: {
    title: "What matters most day to day?",
    sub: "Keep your sidebar focused on what you actually use.",
    items: [
      { id: "daily", key: "1", title: "Notes, Tasks & Daily Plan", desc: "Jot, reminders, Notion-style Pages, and quick capture.", Icon: Sparkles },
      { id: "household", key: "2", title: "Home, Family & Budget", desc: "Family calendar, personal finances, and household docs.", Icon: Home },
      { id: "all-personal", key: "3", title: "Everything Personal", desc: "Daily notes, docs, money, and home in one place.", Icon: Layers },
    ],
  },
  everything: {
    title: "How hands-on do you want it?",
    sub: "You can switch anytime in Settings.",
    items: [
      { id: "simple", key: "1", title: "Simple", desc: "An everyday workspace. Hides Terminal and raw Files.", Icon: Sparkles },
      { id: "builder", key: "2", title: "Builder", desc: "Terminal, Files and direct access for add-ons.", Icon: Terminal },
    ],
  },
};

const FOCUS_LABEL: Record<OnboardingFocus, string> = {
  cs: "CS & Engineering",
  general: "General & Humanities",
  creative: "Design & Media",
  basics: "Everyday Basics",
  "client-work": "Client Projects",
  "finance-first": "Quotes & Finance",
  "all-business": "All-in-One Ops",
  video: "YouTube & Video",
  social: "Instagram & Social",
  audio: "Music & Audio",
  "all-creator": "Full Studio",
  daily: "Notes & Daily Plan",
  household: "Home & Budget",
  "all-personal": "Everything Personal",
  simple: "Simple",
  builder: "Builder",
};

const STARTER_BLOCKS: ChoiceItem<OnboardingBlock>[] = [
  { id: "pages", key: "1", title: "Notion-style Pages", desc: "Wikis, tables, boards & pre-built editable blocks.", Icon: LayoutGrid },
  { id: "office", key: "2", title: "Docs & PDF Signing", desc: "Docs, spreadsheets, slides & fillable PDF forms.", Icon: FileSpreadsheet },
  { id: "youtube", key: "3", title: "Video & Lecture Library", desc: "Save YouTube lectures & videos with transcripts.", Icon: PlaySquare },
  { id: "school", key: "4", title: "Canvas Classes", desc: "Sync classes, due dates & assignment folders.", Icon: GraduationCap },
  { id: "music", key: "5", title: "Music & Playlists", desc: "Tagged study playlists & MP3 downloads.", Icon: Music },
  { id: "devtools", key: "6", title: "Terminal & Files", desc: "Built-in shell & workspace code editor.", Icon: Terminal },
];

const BLOCK_SHORT: Record<OnboardingBlock, string> = {
  pages: "Pages",
  office: "Docs & PDFs",
  youtube: "Video Library",
  school: "Classes",
  music: "Music",
  devtools: "Terminal & Files",
};

function defaultFocusFor(role: OnboardingRole): OnboardingFocus {
  return FOCUS_META[role].items[0].id;
}

function defaultBlocksFor(role: OnboardingRole, focus: OnboardingFocus): OnboardingBlock[] {
  if (role === "student") {
    if (focus === "cs") return ["school", "pages", "youtube", "devtools"];
    if (focus === "creative") return ["school", "pages", "youtube", "music"];
    if (focus === "basics") return ["school", "pages", "office"];
    return ["school", "pages", "office", "youtube"];
  }
  if (role === "business") return ["pages", "office"];
  if (role === "creator") {
    if (focus === "audio") return ["music", "youtube", "pages"];
    if (focus === "social") return ["pages"];
    return ["youtube", "pages"];
  }
  if (role === "personal") {
    return focus === "household" ? ["pages", "office"] : ["pages", "office", "youtube"];
  }
  return focus === "simple" ? ["pages", "office", "youtube"] : ["pages", "office", "youtube", "devtools"];
}

const DEMO_ONBOARDING: OnboardingStatus = {
  pending: false,
  alreadySetUp: true,
  product: PRODUCT,
  owner: "Owner",
  saved: {
    completed: true,
    completedAt: null,
    role: "student",
    focus: "cs",
    blocks: ["school", "pages", "youtube", "devtools"],
    experience: "builder",
    skippedAgent: false,
  },
  hermes: {
    installed: true,
    apiConfigured: true,
    keySet: true,
    reachable: true,
    agentName: "Your Agent",
    installCommand: "curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash",
    gatewayCommand: "hermes gateway start",
  },
};

export function OnboardingHost() {
  const { s, d } = useStore();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [st, setSt] = useState<OnboardingStatus | null>(null);
  const [role, setRole] = useState<OnboardingRole>("student");
  const [focus, setFocus] = useState<OnboardingFocus>("cs");
  const [blocks, setBlocks] = useState<OnboardingBlock[]>(["school", "pages", "youtube", "devtools"]);
  const [showInstall, setShowInstall] = useState(false);
  const [applyFeatures, setApplyFeatures] = useState(false);
  const [checkingAgent, setCheckingAgent] = useState(false);
  const [saving, setSaving] = useState(false);
  const [messageMode, setMessageMode] = useState<Network["mode"]>("local");
  const [username, setUsername] = useState("");
  const [joinCode, setJoinCode] = useState<string>(); // (a line that's invite only asks for one)

  const pickRole = useCallback((nextRole: OnboardingRole) => {
    setRole(nextRole);
    const nextFocus = defaultFocusFor(nextRole);
    setFocus(nextFocus);
    setBlocks(defaultBlocksFor(nextRole, nextFocus));
  }, []);

  const pickFocus = useCallback((nextFocus: OnboardingFocus) => {
    setFocus(nextFocus);
    setBlocks(defaultBlocksFor(role, nextFocus));
  }, [role]);

  const toggleBlock = useCallback((b: OnboardingBlock) => {
    setBlocks((cur) => (cur.includes(b) ? cur.filter((x) => x !== b) : [...cur, b]));
  }, []);

  const experience: OnboardingExperience = blocks.includes("devtools") || focus === "builder" ? "builder" : "simple";

  const load = useCallback(async (forceOpen = false) => {
    if (ME.role !== "owner") return;
    if (s.demo) {
      if (forceOpen) {
        setSt(DEMO_ONBOARDING);
        setRole(DEMO_ONBOARDING.saved.role);
        setFocus(DEMO_ONBOARDING.saved.focus);
        setBlocks(DEMO_ONBOARDING.saved.blocks);
        setApplyFeatures(false);
        setStep(0);
        setOpen(true);
      }
      return;
    }
    try {
      const next = await api<OnboardingStatus>("/os/api/onboarding");
      setSt(next);
      setStartHere(!!next.start);
      setRole(next.saved.role);
      setFocus(next.saved.focus);
      setBlocks(next.saved.blocks);
      setApplyFeatures(!next.alreadySetUp);
      setMessageMode("local"); setUsername("");
      if (forceOpen || next.pending) {
        setStep(0);
        setShowInstall(false);
        setOpen(true);
      }
    } catch {
      // Quietly ignore if offline or older server
    }
  }, [s.demo]);

  useEffect(() => {
    const wantsSetup = new URLSearchParams(window.location.search).get("setup") === "1";
    void load(wantsSetup);
    if (wantsSetup) {
      const u = new URL(window.location.href);
      u.searchParams.delete("setup");
      window.history.replaceState({}, "", u.pathname + u.search + u.hash);
    }
  }, [load]);

  useEffect(() => {
    const onOpen = () => { void load(true); };
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, [load]);

  const probeAgain = async () => {
    if (s.demo) {
      toast(d, "Demo mode — agent looks online");
      return;
    }
    setCheckingAgent(true);
    try {
      const next = await api<OnboardingStatus>("/os/api/onboarding");
      setSt(next);
      toast(d, next.hermes.reachable ? `${next.hermes.agentName} is online` : "Not answering yet — start Hermes and try again");
    } catch {
      toast(d, "Could not check the agent right now.", true);
    } finally {
      setCheckingAgent(false);
    }
  };

  const skipAll = useCallback(async () => {
    setOpen(false);
    if (!s.demo && st?.pending) {
      await post("/os/api/onboarding/skip", {}).catch(() => {});
    }
  }, [s.demo, st?.pending]);

  const finish = useCallback(async () => {
    if (s.demo) {
      setOpen(false);
      toast(d, "Demo mode — walkthrough preview finished");
      return;
    }
    setSaving(true);
    try {
      const res = await post<{ ok: boolean; status: OnboardingStatus; features: FeaturesState; seededPages?: string[] }>("/os/api/onboarding/complete", {
        role,
        focus,
        blocks,
        experience,
        applyFeatures,
        ...(st?.pending && st.canMessage ? { messaging: { mode: messageMode, handle: username, offlineSearch: messageMode === "public", ...(st.appLinks && { appLinks: st.appLinks }), ...(joinCode?.trim() && { joinCode }) } } : {}),
        skippedAgent: !st?.hermes.reachable,
      });
      if (res?.features?.features) {
        setFeatures(res.features.features);
        window.dispatchEvent(new Event("bwos:features-stale"));
      }
      setSt(res.status);
      setStartHere(!!res.status?.start);
      setOpen(false);
      d({ type: "view", view: "command" });
      if (applyFeatures && res.seededPages?.length) {
        toast(d, `${PRODUCT} is set up with your starter Pages hub`);
      } else {
        toast(d, applyFeatures ? `${PRODUCT} is set up and ready` : `${PRODUCT} is ready`);
      }
    } catch (e: any) {
      if (e?.data?.joinCode) setJoinCode((typed) => typed ?? "");
      toast(d, e?.message ?? "Could not finish setup.", true);
    } finally {
      setSaving(false);
    }
  }, [s.demo, d, role, focus, blocks, experience, applyFeatures, st, messageMode, username, joinCode]);

  // Tactile keyboard navigation: 1-6 pick/toggle options, Enter advances/finishes, Esc skips
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === "Escape") { e.preventDefault(); void skipAll(); return; }
      if (step === 0) {
        const idx = ["1", "2", "3", "4", "5"].indexOf(e.key);
        if (idx >= 0 && ROLES[idx]) { e.preventDefault(); pickRole(ROLES[idx].id); return; }
      }
      if (step === 1) {
        const items = FOCUS_META[role].items;
        const idx = ["1", "2", "3", "4"].indexOf(e.key);
        if (idx >= 0 && items[idx]) { e.preventDefault(); pickFocus(items[idx].id); return; }
      }
      if (step === 2) {
        const idx = ["1", "2", "3", "4", "5", "6"].indexOf(e.key);
        if (idx >= 0 && STARTER_BLOCKS[idx]) { e.preventDefault(); toggleBlock(STARTER_BLOCKS[idx].id); return; }
      }
      if (e.key === "Enter" && !saving) {
        e.preventDefault();
        if (step < TOTAL_STEPS - 1) setStep((n) => n + 1);
        else void finish();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, step, role, saving, pickRole, pickFocus, toggleBlock, skipAll, finish]);

  if (!open || !st) return null;

  const setPref = (prefs: Partial<Prefs>) => d({ type: "prefs", prefs });
  const copyLine = async (text: string, label: string) => toast(d, (await copyText(text)) ? `Copied ${label}` : "Select and copy the line by hand.");

  const hermes = st.hermes;
  const theme = s.prefs.theme;
  const density = s.prefs.density;
  const focusStep = FOCUS_META[role];
  const blockSummary = blocks.length ? blocks.map((b) => BLOCK_SHORT[b]).join(", ") : "Core essentials only";

  return (
    <div className="ob-backdrop" role="dialog" aria-modal="true" aria-label={`Set up ${st.product}`}>
      <div className="ob-card">
        <div className="ob-top">
          <div className="ob-brand">
            <Logo size={18} />
            <span>{st.product}</span>
          </div>
          <div className="ob-steps" aria-label={`Step ${step + 1} of ${TOTAL_STEPS}`}>
            {Array.from({ length: TOTAL_STEPS }, (_, i) => (
              <button
                key={i}
                type="button"
                className={`ob-step-bar ${i === step ? "active" : i < step ? "done" : ""}`}
                aria-label={`Step ${i + 1}`}
                onClick={() => setStep(i)}
              />
            ))}
          </div>
          <Button kind="ghost" size="sm" className="ob-skip" onClick={() => void skipAll()}>{st.pending ? "Skip" : "Close"}</Button>
        </div>

        <div className="ob-body" key={step}>
          {step === 0 && (
            <>
              <PageHead title="What are you using this OS for?" sub="It picks the areas you start with. You can change any of it later." />
              <div className="panel">{ROLES.map((x) => <Choice key={x.id} item={x} on={role === x.id} onClick={() => pickRole(x.id)} />)}</div>
            </>
          )}

          {step === 1 && (
            <>
              <PageHead title={focusStep.title} sub={focusStep.sub} />
              <div className="panel">{focusStep.items.map((x) => <Choice key={x.id} item={x} on={focus === x.id} onClick={() => pickFocus(x.id)} />)}</div>
            </>
          )}

          {step === 2 && (
            <>
              <PageHead title="Pick Your Starter Blocks" sub="What fits is ticked already. Pages comes with a starter hub." />
              <div className="panel">{STARTER_BLOCKS.map((x) => <Choice key={x.id} item={x} on={blocks.includes(x.id)} onClick={() => toggleBlock(x.id)} />)}</div>
            </>
          )}

          {step === 3 && (
            <>
              <PageHead title="Connect Your AI Agent" sub={experience === "simple"
                  ? "Optional: a local Hermes agent can help organize notes and handle tasks."
                  : "A local Hermes agent gives you Crew chat, MCP tools and your own add-ons."} />

              <div className="panel">
                <div className="list-row">
                  <span className={`need-dot ${hermes.reachable ? "" : "signal"}`} aria-hidden />
                  <span className="list-row-main">
                    <span className="list-row-title">{hermes.reachable ? `${hermes.agentName} is online` : hermes.installed ? "Hermes found, not answering yet" : "No Hermes agent found here"}</span>
                    <span className="list-row-meta">{hermes.reachable ? "Ready to chat in Crew." : hermes.installed ? "Start the Hermes gateway on this machine, then check again." : "Install Hermes in one line, or skip and connect it later."}</span>
                  </span>
                  <Button disabled={checkingAgent} icon={<RefreshCw size={14} className={checkingAgent ? "upd-spin" : undefined} />} onClick={() => void probeAgain()}>{checkingAgent ? "Checking…" : "Check"}</Button>
                </div>
                {!hermes.reachable && !hermes.installed && <>
                  <Choice item={{ id: "install", key: "", title: "Set up Hermes", desc: "Shows the one-line install command for this machine.", Icon: Terminal }} on={showInstall} onClick={() => setShowInstall(true)} />
                  <Choice item={{ id: "later", key: "", title: "Connect later", desc: "Use the OS now and link an agent anytime in Settings.", Icon: ArrowRight }} on={!showInstall} onClick={() => setShowInstall(false)} />
                </>}
                {!hermes.reachable && (hermes.installed || showInstall) && (
                  <div className="ob-cmd">
                    <code className="code">{hermes.installed ? hermes.gatewayCommand : hermes.installCommand}</code>
                    <Button icon={<Copy size={14} />} onClick={() => void copyLine(hermes.installed ? hermes.gatewayCommand : hermes.installCommand, hermes.installed ? "start command" : "install command")}>Copy</Button>
                  </div>
                )}
              </div>
            </>
          )}

          {step === 4 && (
            <>
              <PageHead title="Pick a Look" sub="It changes behind this card as you pick. Skins of your own can come later." />

              <div className="ob-themes">
                {([
                  { id: "dark", label: "Dark", cls: "dark" },
                  { id: "light", label: "Light", cls: "light" },
                  { id: "system", label: "System", cls: "system" },
                ] as const).map((t) => (
                  <button key={t.id} type="button" className={`ob-swatch ${theme === t.id ? "on" : ""}`} aria-pressed={theme === t.id} onClick={() => setPref({ theme: t.id })}>
                    <div className={`ob-mini ${t.cls}`}>
                      <div className="ob-mini-bar">
                        <span className="ob-mini-dot" />
                        <span className="ob-mini-line" style={{ width: 8, height: 3 }} />
                        <span className="ob-mini-line" style={{ width: 8, height: 3 }} />
                      </div>
                      <div className="ob-mini-main">
                        <div className="ob-mini-line" />
                        <div className="ob-mini-line short" />
                        <div className="ob-mini-line" style={{ width: "86%" }} />
                      </div>
                    </div>
                    <div className="ob-swatch-label">
                      <span>{t.label}</span>
                      {theme === t.id && <Check size={13} />}
                    </div>
                  </button>
                ))}
              </div>

              <div className="panel"><div className="list-row">
                <span className="list-row-main"><span className="list-row-title">Density</span><span className="list-row-meta">Compact fits more rows on screen.</span></span>
                <Seg label="Density" value={density === "compact" ? "compact" : "comfortable"} onChange={(v) => setPref({ density: v })}
                  options={[{ id: "comfortable", label: "Comfortable" }, { id: "compact", label: "Compact" }]} />
              </div></div>
            </>
          )}

          {step === 5 && (
            <>
              <PageHead title={<>{st.product} is ready.</>} sub="Look over your choices. You can change them in Settings." />

              <div className="panel">
                {([
                  ["Workspace", `${ROLE_LABEL[role]} · ${FOCUS_LABEL[focus]}`],
                  ["Starter blocks", blockSummary],
                  ["Mode", experience === "simple" ? "Simple" : "Builder"],
                  ["Agent", hermes.reachable ? `${hermes.agentName} (online)` : "Connect later"],
                  ["Look", `${theme === "dark" ? "Dark" : theme === "light" ? "Light" : "System"} · ${density === "compact" ? "Compact" : "Comfortable"}`],
                ] as const).map(([k, v]) => <div key={k} className="list-row ob-row"><span className="ob-row-k">{k}</span><span className="ob-row-v">{v}</span></div>)}
              </div>

              {st.pending && st.canMessage && <section className="ob-messages" aria-label="Messages">
                <strong>Messages</strong>
                <MessageAudience value={messageMode} name={st.owner} handle={username} onChange={setMessageMode} disabled={saving} canConnect={!!st.relayReady} appLinks={st.appLinks ? { for: st.appLinks, said: false } : undefined} saves="Finish setup">
                  {messageMode === "local" ? <p>You can go online later in Messages.
                    {!st.relayReady && " This install needs a relay address first."}</p> : <>
                    <label htmlFor="ob-username">Choose a username</label>
                    <input className="input" id="ob-username" placeholder="username" value={username} autoComplete="off" spellCheck={false}
                      autoCapitalize="none" disabled={saving} maxLength={24} onChange={e=>setUsername(e.target.value.toLowerCase().replace(/^@/,""))}/>
                    <p>Start with a letter. Use 3–24 letters, numbers or underscores. Online status and last seen start off.</p>
                    {joinCode !== undefined && <>
                      <label htmlFor="ob-joincode">Join code</label>
                      <input className="input" id="ob-joincode" placeholder="XXXX-XXXX-XXXX-XXXX" value={joinCode} autoComplete="off" spellCheck={false}
                        autoCapitalize="characters" disabled={saving} maxLength={60} onChange={(e) => setJoinCode(e.target.value)} />
                      <p>This line is invite only. Ask the person who runs it for a code, or turn off “Use online Messages” and do it later.</p>
                    </>}
                  </>}
                </MessageAudience>
              </section>}

              {st.alreadySetUp && !s.demo && (
                <div className="ob-apply-row">
                  <Switch label="Use these picks in my OS now" checked={applyFeatures} onChange={setApplyFeatures} />
                  <span>{applyFeatures ? "Your areas change to match these picks, and Pages gets its starter hub." : "Use these picks in my OS now. While this is off, your areas stay as they are."}</span>
                </div>
              )}
            </>
          )}
        </div>

        <div className="ob-foot">
          <div className="ob-foot-left">
            {step > 0 && <Button kind="ghost" icon={<ArrowLeft size={13} />} onClick={() => setStep((n) => n - 1)}>Back</Button>}
          </div>
          {step < TOTAL_STEPS - 1 ? (
            <Button kind="primary" onClick={() => setStep((n) => n + 1)}>Continue <ArrowRight size={13} /></Button>
          ) : (
            <Button kind="primary" disabled={saving} onClick={() => void finish()}>{saving ? "Saving…" : `Enter ${st.product}`} <ArrowRight size={13} /></Button>
          )}
        </div>
      </div>
    </div>
  );
}
