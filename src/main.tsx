import { StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/barlow/400.css";
import "@fontsource/barlow/400-italic.css";
import "@fontsource/barlow/500.css";
import "@fontsource/barlow/600.css";
import "@fontsource/barlow/700.css";
import "@fontsource/barlow-condensed/500.css";
import "@fontsource/barlow-condensed/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "@fontsource/big-shoulders-display/700";
import "@fontsource/big-shoulders-display/800";
import "./studio/appearance";
import "./styles.css";
import "./lib/demo-sandbox"; // demo mode: sample answers for every /os/* request while it's on
import { StoreProvider } from "./lib/store";
import App from "./App";
import { ErrorBoundary } from "./components/error-boundary";
import { piece } from "./lib/pieces";
import { FAMILY, ME, has } from "./lib/instance";
import { setDemoNet, setDemoView } from "./lib/demo-mode";
import { ADDON_UIS } from "../addons/ui";
import { startGlass } from "./lib/glass";
import { signedInAs, watchWrites, WHO } from "./lib/answers";

watchWrites(); // a change made here takes the kept answers it may touch with it, a refusal all of them (lib/answers.ts)
signedInAs(WHO);
const PresenterWindow = piece(() => import("./views/content/slides").then((m) => m.PresenterWindow));
const FamilyScreen = piece(() => import("./views/family-screen").then((m) => m.FamilyScreen));
const params = new URLSearchParams(location.search);
// ?presenter=<deck id>: the slide presenter's notes window (opened from a project's Slides tab), nothing else
// (never on a family sign-in: its screen is the Family month whatever the address says)
const presenter = FAMILY ? null : params.get("presenter");
// An add-on's own whole screen (addons/ui.ts `screen`): the first that names a person for this sign-in and address
// (a caller's own screen; the server refuses everything else either way). The owner can look at one, with ?demo on the
// sample data.
const addon = FAMILY || presenter ? null : ADDON_UIS.map((u) => u.screen && { sc: u.screen, person: u.screen.pick(ME, params) }).find((x) => x && x.person) ?? null;
// (an add-on's own screen has no Settings to turn the small-iPad fit off from: its natural size, lib/ipad-fit.ts)
if (addon) window.__bwosFit?.use(false);
if (addon) { const demo = ME.role === "owner" && params.has("demo") && has("demo"); setDemoView(demo); setDemoNet(demo); }
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      {presenter ? <PresenterWindow deckId={presenter} /> : addon ? <Suspense fallback={null}><addon.sc.Screen person={addon.person!} preview={ME.role === "owner"} /></Suspense> : (
        <StoreProvider>
          {/* a family sign-in (Kira) gets the Family month and nothing else (views/family-screen; the server refuses the rest) */}
          {FAMILY ? <FamilyScreen /> : <App />}
        </StoreProvider>
      )}
    </ErrorBoundary>
  </StrictMode>,
);
startGlass();
