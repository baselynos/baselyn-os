// A family sign-in's screen (Kira, on the owner's own OS; server/people.ts FAMILY_ROUTES; AGENTS.md §6y). It replaces the
// whole OS: no sidebar, no tabs, no search, no settings and no other area (the server refuses the rest either way). Just
// the Family month (views/family.tsx) with the family agent's ideas to Accept or Pass, and Sign out. Bruce Works
// meetings come from the server as "busy" only, and the owner's own controls (adding or changing events, another day,
// Undo, asking the agent again, its chat) aren't drawn for this sign-in.
// When the owner shares Finance with this sign-in (config family.signin.finance "view"), a Family | Finance switch sits
// under the top bar: Finance's overview, accounts, transactions, bills and invoices to look at, with nothing to change.
import { useEffect, useState } from "react";
import { Logo } from "../components/Logo";
import { Button, Tabs } from "../components/ui";
import { useStore } from "../lib/store";
import { logoutUrl } from "../lib/api";
import { BRAND, FAMILY_FINANCE, ME_NAME } from "../lib/instance";
import { RefreshButton } from "../shell/RefreshButton";
import { FamilyMain } from "./family";
import { FinanceMain } from "./finance";
import "./family-screen.css";

type Area = "family" | "finance";
const areaOf = (): Area => (FAMILY_FINANCE && location.hash === "#finance" ? "finance" : "family");

export function FamilyScreen() {
  const { s, d } = useStore();
  // Family or Finance (only when it's shared): in the address, so the browser's Back button steps back
  const [area, setArea] = useState<Area>(areaOf);
  useEffect(() => { const f = () => setArea(areaOf()); addEventListener("popstate", f); return () => removeEventListener("popstate", f); }, []);
  const go = (a: Area) => { if (a === area) return; history.pushState(null, "", a === "finance" ? "#finance" : location.pathname + location.search); setArea(a); window.scrollTo(0, 0); };
  // the theme this browser picked before, else the device's light or dark (there's no Settings here to change it)
  useEffect(() => {
    const root = document.documentElement;
    const mq = matchMedia("(prefers-color-scheme: light)");
    const apply = () => { root.dataset.theme = s.prefs.theme === "system" ? (mq.matches ? "light" : "dark") : s.prefs.theme; };
    apply();
    if (s.prefs.theme !== "system") return;
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [s.prefs.theme]);
  return (
    <div className="app fam-screen" data-view="family">
      <header className="fs-top">
        <span className="fs-brand"><Logo size={24} /><span>{BRAND}</span><span className="fs-tag">Family</span></span>
        <span className="grow" />
        <RefreshButton />
        <a className="fs-who" href={logoutUrl()}><b>{ME_NAME}</b> <span>Sign out</span></a>
      </header>
      {/* Family | Finance (Finance's own pages are its tab strip, under its header) */}
      {FAMILY_FINANCE && (
        <nav className="fs-areas" aria-label="Areas">
          <Tabs flush label="Areas" value={area} onChange={go} items={[{ id: "family", label: "Family" }, { id: "finance", label: "Finance" }]} />
        </nav>
      )}
      <main className="fs-body">
        {area === "finance" ? <FinanceMain /> : <FamilyMain />}
      </main>
      {s.toast && (
        <div className={`toast ${s.toast.alert ? "alert" : ""}`} key={s.toast.at} role="status">{s.toast.text}
          {s.toast.action && <Button size="sm" className="toast-act" onClick={() => { s.toast!.action!.run(); d({ type: "toast", text: null }); }}>{s.toast.action.label}</Button>}

        </div>
      )}
    </div>
  );
}
