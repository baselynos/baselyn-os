// Whose OS this is, on the pages the server writes itself: the app shell (index.html gets the instance, the feature
// switches and the skin before any script runs), the web manifest, the login page and the Jot share bounce.
// Config: `instance`, `features`, `skin` (AGENTS.md §4, docs/INSTALL.md, docs/SKINS.md). With none of them set this is
// Bruce Works OS exactly as it was.
import { config } from "./config.ts";
import * as skin from "./skin.ts";
import * as features from "./features.ts";
import * as spaces from "./spaces.ts"; // Settings → Spaces: each space's tabs, upload names
import { isStock, type InstancePayload, type Me } from "../src/lib/instance-defs.ts";
import * as layout from "./layout.ts"; // Settings → Appearance → Layout (src/lib/layouts.ts)
import { installFit } from "../src/lib/ipad-fit.ts"; // Settings → Appearance → Fit more on a small iPad

export const instance = config.instance;
export const PRODUCT = instance.stock && instance.product === "Bruce Works OS" ? "Baselyn OS" : instance.product, OWNER = instance.owner, BRAND = instance.brand, AGENT = instance.agent;
export const STOCK = isStock(instance); // The owner's own names: his wording stays word for word
/** "Mira" mid-sentence, "Your agent" at the start of one (a host with no Hermes profile has no name to use). */
export const Agent = AGENT.charAt(0).toUpperCase() + AGENT.slice(1);
// the short name a phone shows under the icon
export const SHORT_NAME = STOCK ? "Baselyn" : PRODUCT;

export const payload = (): InstancePayload => ({ instance, features: features.all(), absent: features.absentAreas(), skin: skin.info(), spaces: spaces.get(), ...(config.family.replica ? { familyCopy: true } : {}),
  ...(layout.current() !== "standard" ? { layout: layout.current() } : {}), ...(layout.pictureVersion() ? { agentPicture: layout.pictureVersion()! } : {}),
  gpu: config.studio.gpuName });

export const htmlEsc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** JSON that can sit inside a <script>: nothing in it can close the tag, open a comment or end the line. */
export const scriptJson = (v: unknown) => JSON.stringify(v).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

// With a skin, the theme is on <html> before the first paint (a light-first skin would otherwise flash dark).
const earlyTheme = (first: string) => `try{var t=(JSON.parse(localStorage.getItem("bwos.prefs.v1")||"{}").theme)||${JSON.stringify(first)};if(t==="system")t=matchMedia("(prefers-color-scheme: light)").matches?"light":"dark";document.documentElement.dataset.theme=t}catch(e){}`;

// The small-iPad fit, set before the first paint so the page never draws at its natural size and then jumps (src/lib/ipad-fit.ts)
const earlyFit = `try{(${installFit.toString()})(window)}catch(e){}`;

/** The inline script that hands the page its instance, switches and skin (and, with a skin, its theme) before anything
 *  runs, then fits the page to a small iPad. */
export const shellScript = (me?: Me) => `<script>window.__BWOS_INSTANCE__=${scriptJson({ ...payload(), ...(me ? { me } : {}) })};${skin.skin ? earlyTheme(skin.skin.defaultTheme ?? "dark") : ""}${earlyFit}</script>`;

/** The app shell as served: names, icons and theme colour from the instance and skin, then the payload and the skin's CSS. */
export function indexHtml(html: string, me?: Me): string {
  const s = skin.skin;
  // every replacement is a function: a name with "$&" or "$1" in it is text, never a pattern
  const attr = (re: RegExp, value: string) => (h: string) => h.replace(re, (_m, a: string, b: string) => a + value + b);
  let out = html.replace(/<title>[^<]*<\/title>/, () => `<title>${htmlEsc(PRODUCT)}</title>`);
  out = attr(/(<meta name="apple-mobile-web-app-title" content=")[^"]*(")/, htmlEsc(SHORT_NAME))(out);
  if (s) {
    const tc = skin.themeColor(skin.firstTheme()), fav = skin.url(s.favicon), touch = skin.url(s.icons["192"]);
    if (tc) out = attr(/(<meta name="theme-color" content=")[^"]*(")/, tc)(out);
    if (fav) out = out.replace(/<link rel="icon"[^>]*>/, () => `<link rel="icon" href="${fav}" />${touch ? `<link rel="icon" type="image/png" sizes="192x192" href="${touch}" />` : ""}`);
    if (touch) out = attr(/(<link rel="apple-touch-icon" href=")[^"]*(")/, touch)(out);
  }
  const head = `${shellScript(me)}${skin.headTags()}`;
  return out.includes("</head>") ? out.replace("</head>", () => `${head}</head>`) : head + out;
}

/** The web manifest: the built-in one for the owner's own OS with no skin, otherwise named and drawn from the instance. */
export function manifest(base: string): string {
  const s = skin.skin;
  if (STOCK && !s && features.on("jot")) return base;
  const m = JSON.parse(base);
  m.name = PRODUCT; m.short_name = SHORT_NAME;
  if (!STOCK) m.description = `${OWNER}'s private command center.`;
  const bg = s ? skin.themeColor(skin.firstTheme()) : null;
  if (bg) { m.theme_color = bg; m.background_color = bg; }
  const i192 = skin.url(s?.icons["192"]), i512 = skin.url(s?.icons["512"]), mask = skin.url(s?.icons.maskable);
  if (i192 || i512) {
    m.icons = [
      ...(i192 ? [{ src: i192, sizes: "192x192", type: "image/png" }] : []),
      ...(i512 ? [{ src: i512, sizes: "512x512", type: "image/png" }] : []),
      ...(mask ? [{ src: mask, sizes: "512x512", type: "image/png", purpose: "maskable" }] : []),
    ];
  }
  if (features.on("jot")) { if (i192) for (const sc of m.shortcuts ?? []) sc.icons = [{ src: i192, sizes: "192x192" }]; }
  else { delete m.share_target; delete m.shortcuts; }
  return JSON.stringify(m, null, 2);
}

// The sign-in page's look: the OS's own sizes (a 24px name, 44px controls, 8 and 16px gaps) on the skin's variables, with
// the built-in colours behind them.
type LoginColours = { bg: string; field: string; text: string; dim: string; alert: string };
const loginCss = (c: LoginColours) => `*{box-sizing:border-box}
body{margin:0;background:var(--bg-1,${c.bg});color:var(--text,${c.text});font:16px var(--ui,system-ui);display:grid;place-items:center;height:100vh;height:100dvh}
form{display:grid;gap:8px;width:min(360px,calc(100vw - 32px));padding:32px;background:var(--bg-2,transparent);border-radius:var(--radius-lg,0);box-shadow:var(--shadow-2,none)}
img{justify-self:start;height:56px;width:auto;max-width:100%}
h1{margin:16px 0;font:700 24px/1.2 var(--ui,system-ui)}
label{font-size:13px;color:var(--text-3,${c.dim})}
input,button{height:44px;padding:0 16px;font:inherit;border:0;border-radius:var(--radius-sm,0)}
input{width:100%;background:var(--bg-3,${c.field});color:inherit}
input:focus-visible,button:focus-visible{outline:2px solid var(--signal,#feb019);outline-offset:1px}
button{margin-top:8px;background:var(--signal,#feb019);color:var(--signal-ink,#15181c);font-weight:600;cursor:pointer}
.bad{margin:0;color:var(--alert-text,var(--alert,${c.alert}));font-size:14px}
.how{margin:0;color:var(--text-3,${c.dim});font-size:14px;line-height:1.45}
.app{display:grid;gap:8px;margin-bottom:16px}
.app[hidden]{display:none}
.app a{display:grid;place-items:center;height:44px;border-radius:var(--radius-sm,0);background:var(--signal,#feb019);color:var(--signal-ink,#15181c);font-weight:600;text-decoration:none}
.app a:focus-visible{outline:2px solid var(--signal,#feb019);outline-offset:1px}
.in-app button{background:var(--bg-3,${c.field});color:inherit}`;
// Shown on a phone or an iPad only (an iPad's browser says it's a Mac; its screen is touched). There the token box doesn't
// take the cursor, whose keyboard would cover it. One yellow button: this one, not Sign in. Last in the form: it reads both.
const IN_APP = `<script>{const a=document.querySelector(".app"),n=navigator;if(/iPhone|iPad|iPod|Android/.test(n.userAgent)||/Mac/.test(n.platform)&&n.maxTouchPoints>1){a.hidden=false;a.parentNode.className="in-app"}else document.getElementById("token").focus()}</script>`;
// an OS set up by the install command (deploy/get): its owner never saw a token, and that command signs them in again
const local = () => !!process.env.BWOS_FIRST_OPEN && config.host === "127.0.0.1" && !config.users.size;
const loginForm = (name: string, logo: string, failed: boolean, asked: string | null, app: string | null) => `<form method=post action=/os/login>
<img src="${logo}" alt=""><h1>${name}</h1>${asked ? `<input type=hidden name=to value="${htmlEsc(asked)}">` : ""}
${app ? `<div class=app hidden><a href="${htmlEsc(app)}">Open in Baselyn</a><p class=how>Or sign in here, in your browser.</p></div>` : ""}<label for=token>Access token</label><input id=token name=token type=password autocomplete=current-password${app ? "" : " autofocus"}${failed ? " aria-invalid=true aria-describedby=bad" : ""}>
${failed ? "<p class=bad id=bad role=alert>Wrong token. Try again.</p>" : ""}<button>Sign in</button>${local() ? "<p class=how>Don’t have it? Run the install command again on this computer. It signs you back in.</p>" : ""}${app ? IN_APP : ""}</form>`;
/** The login page. No skin: the Field Manual one. A skin: its logo, its colours (skin.css's own variables), its corners. */
// this page showing means nobody is signed in here any more: the OS's other tabs in this browser forget what they kept
// (src/lib/answers.ts signedInAs)
const SIGNED_OUT = `<script>try{new BroadcastChannel("bwos-signed-in").postMessage("out")}catch{}</script>`;
// `asked`: the link the sign-in goes on to. `app`: the same place in the phone app, when it has one (server/app-link.ts)
export function loginHtml(failed: boolean, asked: string | null = null, app: string | null = null): string {
  const s = skin.skin, name = htmlEsc(PRODUCT);
  const head = `<!doctype html><meta name=viewport content="width=device-width, initial-scale=1, viewport-fit=cover"><title>${name}</title>
${SIGNED_OUT}`;
  const apple = `<meta name=apple-mobile-web-app-capable content=yes><meta name=apple-mobile-web-app-status-bar-style content=black><meta name=apple-mobile-web-app-title content="${htmlEsc(SHORT_NAME)}">`;
  if (!s) return `${head}
<link rel=icon href=/icons/favicon.svg><link rel=manifest href=/manifest.webmanifest><link rel=apple-touch-icon href=/icons/apple-touch-icon.png><meta name=theme-color content="#101215">
${apple}
<style>${loginCss({ bg: "#15181c", field: "#20252a", text: "#e8e4da", dim: "#8a8f94", alert: "#e2675a" })}</style>
<body>${loginForm(name, "/icons/icon-192.png", failed, asked, app)}`;
  const theme = skin.firstTheme(), tc = skin.themeColor(theme);
  const logo = skin.url(theme === "dark" ? s.logoDark ?? s.logo : s.logo) ?? skin.url(s.mascot) ?? skin.url(s.icons["192"]) ?? "/icons/icon-192.png";
  const fav = skin.url(s.favicon) ?? "/icons/favicon.svg", touch = skin.url(s.icons["192"]) ?? "/icons/apple-touch-icon.png";
  // the app's own colours are the fallbacks (dark or light to match), so a skin that only sets a few still reads right
  const d = theme === "light"
    ? { bg: "#f6f3ec", field: "#e9e4d9", text: "#15181c", dim: "#5b6167", alert: "#b3321f" }
    : { bg: "#15181c", field: "#20252a", text: "#e8e4da", dim: "#8a8f94", alert: "#e2675a" };
  return `${head}
<link rel=icon href="${fav}"><link rel=icon type=image/png sizes=192x192 href="${touch}"><link rel=manifest href=/manifest.webmanifest><link rel=apple-touch-icon href="${touch}">${tc ? `<meta name=theme-color content="${tc}">` : ""}
${apple}
<script>document.documentElement.dataset.theme=${JSON.stringify(theme)}${s.defaultTheme === "system" ? `;try{document.documentElement.dataset.theme=matchMedia("(prefers-color-scheme: light)").matches?"light":"dark"}catch(e){}` : ""}</script>
<style>${loginCss(d)}</style>${skin.headTags()}
<body>${loginForm(name, logo, failed, asked, app)}`;
}

// he → she / they, in the case it was written in (HIS OWN WORDS → HER OWN WORDS)
const PRONOUNS: Record<string, Record<string, string>> = {
  she: { he: "she", him: "her", his: "her", himself: "herself" },
  they: { he: "they", him: "them", his: "their", himself: "themself" },
};
const THEY_VERB: Record<string, string> = { is: "are", has: "have", was: "were", does: "do", goes: "go" };
const NOT_VERBS = new Set(["always", "sometimes", "perhaps", "thus", "plus"]);
const recase = (from: string, to: string) => (from === from.toUpperCase() ? to.toUpperCase() : from[0] === from[0].toUpperCase() ? to[0].toUpperCase() + to.slice(1) : to);
/** The owner's own line about themselves (config instance.about), for the end of what a helper that writes in their voice is
 *  told. Empty when there is none. */
export const aboutOwner = config.about ? `\n\nAbout ${OWNER}: ${config.about}` : "";
/** The owner's own wording where it's his; anywhere else the same sentence with this instance's names and pronoun. For
 *  the text the OS writes to agents and into files, where "you" won't do. */
export function named(text: string): string {
  if (STOCK) return text.replaceAll("Bruce Works OS", () => PRODUCT).replaceAll("BRUCE WORKS OS", () => PRODUCT.toUpperCase());
  // (function replacements: a "$" in someone's name is a "$", not a pattern)
  let out = text.replaceAll("Bruce Works OS", () => PRODUCT).replaceAll("BRUCE WORKS OS", () => PRODUCT.toUpperCase())
    .replaceAll("Bruce Works", () => BRAND).replaceAll("BRUCE WORKS", () => BRAND.toUpperCase())
    .replaceAll("Bruce", () => OWNER).replaceAll("BRUCE", () => OWNER.toUpperCase());
  const map = PRONOUNS[instance.pronoun];
  if (!map) return out;
  // "he decides" → "they decide": the verb right after the pronoun agrees with it
  if (instance.pronoun === "they") out = out.replace(/\b(he) ([a-z]+s)\b/gi, (m, he: string, verb: string) => (NOT_VERBS.has(verb) ? m : `${he} ${THEY_VERB[verb] ?? (/(ss|x|z|ch|sh)es$/.test(verb) ? verb.slice(0, -2) : /[^s]s$/.test(verb) ? verb.slice(0, -1) : verb)}`));
  return out.replace(/\b(he|him|his|himself)\b/gi, (w) => recase(w, map[w.toLowerCase()]));
}
