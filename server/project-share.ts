// The share link's pages (/share/p/<token>): the Studio Folio look in the sharing OS's own brand (server/share-brand.ts),
// no script at all. Reading works with nothing but HTML; a collaborator's changes are plain forms that post back to the
// link and come back to the page. Everything the page loads (its brand's faces, a skin's logo, file previews) is under
// the link itself, so a public address that passes nothing else (deploy/bridge-only-caddy) still shows it whole.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { htmlEsc as esc } from "./instance.ts";
import { config, ROOT } from "./config.ts";
import { brandCss, neutralBrand, shareBrand, type ShareBrand } from "./share-brand.ts";
import { AI_PART_WORDS, listWords, type AiPart } from "../src/lib/project-ai.ts";
import {
  BILLING_STATUS_LABELS, KIND_LABELS, LINK_LABELS, PIN_BODY_MAX, PORTAL_STAGES, SIGNOFF_NOTE_MAX, SIGNOFF_TARGET_LABELS, STAGE_LABELS, TASK_LABELS,
  VOICE_SECONDS, WAITING_ANSWER_MAX, clockLength, folderLabel, pinOnWords, pinSpot, typedName,
  type Author, type FileKind, type SharedBillingDoc, type SharedCheckDetail, type SharedProject, type SharedSignoff, type SharedWaiting,
} from "../src/lib/project-collab.ts";
import { DEVICES, siteTitle, type SharedSite } from "../src/lib/project-sites.ts";
import { SECURITY_SCOPE, STATUS_WORDS, byGroup, changeWords, fixBy, fixWords, scoreWords, type SecurityFix, type SecurityStatus, type SharedSecurity } from "../src/lib/project-security.ts";
import { BUILD_GLYPH, BUILD_PLATFORMS, INSTALL_HINT, PLATFORM_LABEL, buildSize, type SharedBuild } from "../src/lib/project-builds.ts";
import { qrSvg } from "../src/lib/qr-svg.ts";

// ── The look ─────────────────────────────────────────────
// The brand's tokens (share-brand.ts brandCss) come first; everything below draws with them.
const CSS = `
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;font-family:var(--font-body);font-size:16px;line-height:1.58;color:var(--ink-body);background:var(--page-bg);min-height:100vh;min-height:100dvh;display:flex;flex-direction:column}
h1,h2,h3,h4,h5,p,ul,dl,dd{margin:0;overflow-wrap:anywhere}
ul{list-style:none;padding:0}
a{color:var(--link);text-decoration-thickness:1px;text-underline-offset:.22em;overflow-wrap:anywhere}
a:hover{text-decoration-thickness:2px}
a:focus-visible,summary:focus-visible,button:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
summary{cursor:pointer}
.wrap{width:min(100%,80rem);margin:0 auto;padding-inline:clamp(1rem,3.5vw,3rem)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.lg-b{fill:var(--logo-b)}.lg-t{fill:#fcaa20}
.brand-mark .logo-dark{display:none}
@media (prefers-color-scheme:dark){.brand-mark .logo-light.has-dark{display:none}.brand-mark .logo-dark{display:block}}

/* brand bar */
.topbar{background:var(--surface);border-bottom:1px solid var(--border)}
.topbar-inner{padding-block:.9rem;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.75rem 1.25rem}
.brand-lockup{display:flex;align-items:center;gap:.85rem;color:var(--ink);min-width:0}
.brand-mark{display:flex;align-items:center;flex:none}
.brand-mark svg{height:36px;width:auto;aspect-ratio:335/287;display:block}
.brand-mark img{height:36px;width:auto;max-width:9rem;display:block}
.monogram{display:grid;place-items:center;width:36px;height:36px;border-radius:var(--radius-sm);background:var(--accent);color:var(--accent-ink);font:700 1.1rem/1 var(--font-display)}
.brand-meta{display:grid;gap:.08rem;min-width:0}
.brand-name,.brand-sub{overflow-wrap:anywhere}
.brand-name{font-family:var(--font-display);font-weight:800;font-size:1.35rem;line-height:1;letter-spacing:var(--display-track);text-transform:var(--display-case);color:var(--ink)}
.brand-sub,.meta-mono,.hero-kicker,.corner-chip,.play-badge,.folder,.left-off-label,.check-toggle,.badge,.pill-count,.footer-inner,.back-crumb{font-family:var(--font-mono);letter-spacing:.08em;text-transform:uppercase}
.brand-sub{font-size:.66rem;color:var(--ink-muted)}
.topbar-right{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem;min-width:0;max-width:100%}
.status-pill{display:inline-flex;align-items:center;gap:.42rem;padding:.3rem .7rem;background:var(--pass-bg);color:var(--pass-ink);font:600 .7rem/1.4 var(--font-mono);letter-spacing:.08em;text-transform:uppercase;border-radius:var(--radius-pill)}
.status-pill.paused{background:var(--left-bg);color:var(--left-ink)}.status-pill.done{background:var(--surface-2);color:var(--ink)}
.status-dot{width:7px;height:7px;border-radius:999px;background:currentColor;display:inline-block}
.status-pill.active .status-dot{background:var(--pass-bar)}
.who-pill{display:inline-flex;align-items:center;gap:.4rem;min-height:32px;padding:.3rem .7rem;background:var(--surface-inset);border:1px solid var(--border);color:var(--ink);font-size:.82rem;font-weight:600;border-radius:var(--radius-pill);text-decoration:none;min-width:0;max-width:100%;overflow-wrap:anywhere}
a.who-pill:hover{border-color:var(--border-strong)}
.who-pill.cta{min-height:40px;padding:6px 12px;border:1.5px solid var(--border-strong);background:var(--surface);font-size:13px}
.topbar-inner:has(.who-pill.back){flex-wrap:nowrap}
.who-pill.back{min-height:38px;padding:6px 12px;font-size:13px;white-space:nowrap;flex:none}
.flash{margin-top:1rem;border:1px solid var(--border-strong);border-left:4px solid var(--pass-bar);background:var(--surface);border-radius:var(--radius);padding:.75rem 1rem;font-weight:600;color:var(--ink)}
.flash.error{border-left-color:var(--fail-bar);background:var(--fail-bg);color:var(--fail-ink)}

/* title, brief, the running note */
.hero{padding-block:clamp(1.5rem,3.5vw,2.75rem) clamp(1.25rem,3vw,2.25rem);border-bottom:1px solid var(--border)}
.hero-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:1.5rem;align-items:start}
@media (min-width:60rem){.hero-grid.two{grid-template-columns:1.15fr .85fr;gap:2.5rem}}
.hero-kicker{font-size:.72rem;font-weight:500;color:var(--ink-muted);margin-bottom:.55rem}
.hero h1{font-family:var(--font-display);font-weight:800;font-size:clamp(2.35rem,5.2vw,3.85rem);line-height:.98;letter-spacing:var(--display-track);text-transform:var(--display-case);color:var(--ink)}
.hero-brief{margin-top:.85rem;max-width:58ch;font-size:clamp(1rem,1.35vw,1.12rem);white-space:pre-wrap}
.pill-nav{margin-top:1.25rem;display:flex;flex-wrap:wrap;gap:.45rem}
.pill-link{display:inline-flex;align-items:center;gap:.35rem;min-height:40px;padding:.35rem .8rem;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-pill);color:var(--ink);text-decoration:none;font-size:.84rem;font-weight:600}
.pill-link:hover{border-color:var(--border-strong);background:var(--surface-2)}
.pill-count{font-size:.72rem;letter-spacing:.04em;color:var(--ink-muted)}
.left-off-card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:calc(1.2rem + 4px) 1.3rem 1.2rem;display:grid;gap:.55rem;position:relative;overflow:hidden}
.left-off-card::before{content:"";position:absolute;inset:0 0 auto 0;height:4px;background:var(--accent)}
.left-off-top{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:.4rem}
.left-off-label{font-size:.7rem;font-weight:600;color:var(--ink)}
.prose{white-space:pre-wrap;color:var(--ink-body);font-size:.96rem}
.meta,.note,.empty{font-size:.85rem;color:var(--ink-muted)}
.note{white-space:pre-wrap;margin-top:.15rem}
.empty{padding:1rem 1.2rem;background:var(--surface);border:1px dashed var(--border);border-radius:var(--radius)}
.meta-mono{font-size:.72rem;letter-spacing:.05em;color:var(--ink-muted)}

/* file cards */
.showcase{padding-block:clamp(1.5rem,3vw,2.5rem);border-bottom:1px solid var(--border)}
.sec-bar{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:.5rem 1rem;margin-bottom:1.1rem}
.sec-heading{font-family:var(--font-display);font-weight:800;font-size:clamp(1.45rem,2.4vw,1.9rem);line-height:1.05;letter-spacing:var(--display-track);text-transform:var(--display-case);color:var(--ink)}
.folder{font-size:.68rem;font-weight:500;color:var(--ink-muted)}
.gallery-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,20rem),1fr));gap:1.1rem}
.note-head{font:600 .68rem/1.4 var(--font-mono);letter-spacing:.1em;text-transform:uppercase;color:var(--kicker);margin-top:.35rem}
.deliverable{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);overflow:hidden;display:flex;flex-direction:column;min-width:0}
.deliv-stage{position:relative;aspect-ratio:16/10;background:var(--stage);display:flex;align-items:center;justify-content:center;overflow:hidden;border-bottom:1px solid var(--border);text-decoration:none;color:var(--ink-muted)}
.deliv-stage img{width:100%;height:100%;object-fit:cover;display:block}
.deliv-stage.mat{background:var(--surface-2);padding:.85rem}
.deliv-stage.mat img{width:auto;max-width:100%;height:100%;object-fit:contain;background:#fff;border:1px solid var(--border)}
.deliv-stage.doc-mat,.deliv-stage.plain{background:var(--surface-inset);padding:1.15rem}
.deliv-stage.dark{color:#c9ccd0}
.glyph{width:3.25rem;height:3.25rem;display:block}
.glyph *{fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.doc-preview{width:min(100%,12.5rem);background:var(--surface);border:1px solid var(--border-strong);border-radius:var(--radius-sm);padding:.9rem;display:grid;gap:.45rem}
.doc-preview-kicker{font:600 .64rem/1.3 var(--font-mono);letter-spacing:.1em;text-transform:uppercase;color:var(--kicker)}
.doc-preview-name{font-weight:700;font-size:.9rem;line-height:1.25;color:var(--ink);overflow-wrap:anywhere;min-width:0}
.doc-preview-rule{height:1px;background:var(--border)}
.doc-preview-lines{display:grid;gap:.3rem}
.doc-preview-lines i{display:block;height:4px;background:var(--surface-2)}
.doc-preview-lines i:last-child{width:62%}
.play-badge{position:absolute;display:inline-flex;align-items:center;gap:.45rem;padding:.5rem .95rem;background:rgba(21,24,28,.92);color:#f5f2ec;border:1.5px solid var(--accent);border-radius:var(--radius-pill);font-size:.72rem;font-weight:600}
.corner-chip{position:absolute;top:.7rem;left:.7rem;padding:.2rem .55rem;background:rgba(21,24,28,.86);color:#f5f2ec;font-size:.64rem;font-weight:600;border-radius:var(--radius-pill)}
.deliv-info{padding:1rem 1.1rem 1.1rem;display:flex;flex-direction:column;gap:.38rem;flex:1}
.deliv-title{font-size:16px;font-weight:700;color:var(--ink);line-height:1.3}
.file-exact{font:400 12px/1.4 var(--font-mono);color:var(--ink-muted);overflow-wrap:anywhere}
.deliv-foot{margin-top:auto;padding-top:.75rem;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.5rem;border-top:1px solid var(--border)}
.deliv-btns{display:flex;flex-wrap:wrap;gap:.45rem}
.files{display:grid;gap:0;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);margin-top:1.1rem}
.files li{display:flex;align-items:center;gap:.5rem .85rem;border-top:1px solid var(--border);padding:12px 16px;flex-wrap:wrap}
.files li:first-child{border-top:0}
.file-row-name{display:grid;gap:.1rem;min-width:0;flex:1 1 12rem}
.file-row-name>a,.file-row-name>span{font-weight:700;color:var(--ink);overflow-wrap:anywhere}
.file-row-end{display:flex;align-items:center;gap:.5rem .75rem;flex-wrap:wrap;margin-left:auto}
.upload-strip{margin-top:1.15rem;background:var(--surface);border:1px dashed var(--border-strong);border-radius:var(--radius);padding:1rem 1.15rem}
.upload-grid{display:grid;gap:.75rem;margin-top:.5rem}
@media (min-width:44rem){.upload-grid{grid-template-columns:1fr auto;align-items:end}}

/* the rest of the project */
.body-grid{padding-block:clamp(1.5rem,3vw,2.5rem) clamp(2.5rem,5vw,4rem);display:grid;grid-template-columns:minmax(0,1fr);gap:2rem}
.body-grid>aside{order:-1}
@media (min-width:62rem){.body-grid.two{grid-template-columns:1.3fr .85fr;gap:2.5rem;align-items:start}.body-grid.two>aside{order:0}}
.col-stack{display:grid;gap:2rem;min-width:0;align-content:start}
.sheet{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);overflow:hidden}
.sheet-row{padding:1rem 1.2rem;border-top:1px solid var(--border);display:grid;gap:.35rem;min-width:0}
.sheet-row:first-child{border-top:0}
.sheet-row.inset{background:var(--surface-inset)}
.row-top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.4rem .75rem}
.row-top.keep{flex-wrap:nowrap;align-items:flex-start;gap:12px}
.row-top.keep>:first-child{min-width:0}
.row-top.keep .badge{flex:none;margin-top:2px}
.chips{display:flex;flex-wrap:wrap;gap:.35rem;align-items:center}
.sheet-row h3{font-size:.98rem;font-weight:700;color:var(--ink);line-height:1.35}
.sheet-row.is-done h3{text-decoration:line-through;color:var(--ink-muted)}
.repo{display:flex;flex-wrap:wrap;gap:.4rem .7rem;align-items:center}
.badge{display:inline-flex;align-items:center;padding:.18rem .52rem;background:var(--surface-2);color:var(--ink);font-size:.67rem;font-weight:600;line-height:1.45;letter-spacing:.07em;border-radius:var(--radius-pill)}
.badge.pass{background:var(--pass-bg);color:var(--pass-ink)}.badge.fail,.badge.high{background:var(--fail-bg);color:var(--fail-ink)}.badge.left{background:var(--left-bg);color:var(--left-ink)}.badge.wait{background:var(--accent);color:var(--accent-ink)}
.add-sum{font-weight:700;font-size:.9rem;color:var(--ink);min-height:36px;display:flex;align-items:center}

/* checklists */
.check{padding:1.1rem 1.25rem;border-top:1px solid var(--border)}
.check:first-child{border-top:0}
.check>details>summary{list-style:none}
.check>details>summary::-webkit-details-marker{display:none}
.check-head{display:flex;justify-content:space-between;align-items:baseline;gap:.75rem}
.check-title{display:block;font-weight:700;font-size:1.05rem;color:var(--ink);line-height:1.35}
.check-toggle{font-size:.7rem;font-weight:600;color:var(--ink-muted);flex:none}
.check>details[open] .check-toggle::before{content:"Hide"}
.check>details:not([open]) .check-toggle::before{content:"Show"}
.check-sum{display:block;margin-top:10px;font-size:13.5px;color:var(--ink-muted)}
.meter{display:flex;height:8px;background:var(--surface-2);border-radius:var(--radius-pill);overflow:hidden;margin:6px 0 0}
.m-pass{background:var(--pass-bar)}.m-fail{background:var(--fail-bar)}.m-left{background:var(--left-bar)}.m-warn{background:var(--accent)}
${Array.from({ length: 21 }, (_, i) => `.w${i * 5}{width:${i * 5}%}`).join("")}
.check-body{border-top:1px solid var(--border);margin-top:.9rem;padding-top:.6rem}
.check-body h4{font:600 .7rem/1.4 var(--font-mono);text-transform:uppercase;letter-spacing:.08em;color:var(--ink-muted);margin:1rem 0 .45rem}
.items{display:grid;gap:.5rem}
.items li{display:grid;grid-template-columns:3.6rem minmax(0,1fr);gap:.2rem .7rem;align-items:start;padding:.55rem .65rem;background:var(--surface-inset);border-radius:var(--radius-sm)}
.items li>span:nth-child(2){color:var(--ink);font-weight:500;font-size:.94rem}
.items .note{grid-column:2}
.bullets{list-style:disc;padding-left:1.2rem;display:block}
.feed{display:grid}

/* access, forms, buttons */
.access-card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:1.15rem 1.25rem;display:grid;gap:.75rem}
.access-card.pin-open{border:1.5px solid var(--border-strong)}
.access-card details{border-top:1px solid var(--border);padding-top:.75rem}
.access-card summary{font-weight:700;font-size:.9rem;color:var(--ink);min-height:36px;display:flex;align-items:center}
form{display:grid;gap:.65rem}
.access-card form,.sheet-row form{margin-top:.2rem}
label{display:grid;gap:.25rem;font-size:.84rem;font-weight:600;color:var(--ink)}
label.tick{display:flex;align-items:center;gap:.55rem;font-weight:500;min-height:36px}
label.tick input{width:1.05rem;height:1.05rem;margin:0;accent-color:var(--accent)}
input,textarea,select{font:inherit;font-size:1rem;color:var(--ink);background:var(--surface-inset);border:1px solid var(--border-strong);border-radius:var(--radius-sm);padding:.55rem .7rem;width:100%;min-width:0}
input[type=file]{background:var(--surface);padding:.45rem .55rem}
textarea{min-height:4.5rem;resize:vertical}
button,.btn{display:inline-flex;align-items:center;justify-content:center;gap:.4rem;min-height:44px;padding:.55rem 1rem;font-family:var(--font-body);font-weight:700;font-size:.88rem;line-height:1.1;text-decoration:none;cursor:pointer;border-radius:var(--radius-sm);border:1.5px solid var(--border-strong);background:var(--accent);color:var(--accent-ink);justify-self:start}
button:hover,.btn:hover{background:var(--accent-hover)}
button.quiet,.btn.quiet{background:var(--surface);color:var(--ink);border-color:var(--border)}
button.quiet:hover,.btn.quiet:hover{border-color:var(--border-strong);background:var(--surface-2)}
.btn.sm,.btn-row button,.deliv-btns .btn{min-height:38px;padding:.42rem .78rem;font-size:.82rem}
@media (pointer:coarse),(max-width:700px){.btn.sm,.btn-row button,.deliv-btns .btn{min-height:44px;padding:.5rem .85rem}}
.btn-row{display:flex;flex-wrap:wrap;gap:.45rem;margin-top:.35rem}
.btn-row form{margin:0}
.task-note summary{font-size:13px;font-weight:500;color:var(--ink-muted);min-height:36px;display:flex;align-items:center}
.task-note summary:hover{color:var(--ink)}

/* who added it */
.by{margin-top:.45rem;font-size:.8rem;color:var(--ink-muted);min-width:0;overflow-wrap:anywhere}

/* footer */
.site-footer{border-top:1px solid var(--border);background:var(--surface);margin-top:auto}
.footer-inner{padding-block:1.15rem;display:flex;flex-wrap:wrap;justify-content:space-between;gap:.5rem 1rem;font-size:.72rem;color:var(--ink-muted);letter-spacing:.06em}
.footer-bar{height:var(--band-h);background:var(--band)}

/* one file, looked at in place */
.viewer-shell{padding-block:16px 32px;display:grid;gap:16px}
.viewer-head{display:grid;gap:.45rem}
.back-crumb{display:inline-flex;align-items:center;gap:.4rem;font-size:.74rem;text-decoration:none;color:var(--ink-muted);min-height:36px}
.back-crumb:hover{color:var(--ink)}
.file-name{font-family:var(--font-display);font-weight:800;font-size:clamp(1.85rem,4vw,2.75rem);line-height:1.05;letter-spacing:var(--display-track);text-transform:var(--display-case);color:var(--ink)}
.video-frame{background:#0d1013;border:1px solid var(--border-strong);border-radius:var(--radius);overflow:hidden}
.video-frame video,.video-frame img{display:block;width:100%;max-height:72vh;object-fit:contain;background:#0d1013}
@media (min-width:700px){.video-frame video,.video-frame img{max-height:62vh}}
.video-frame.light,.video-frame.light img{background:var(--surface-2)}
.video-frame audio{display:block;width:100%;padding:1.25rem;background:var(--surface)}
.video-frame iframe{display:block;width:100%;height:78vh;border:0;background:#fff}
.viewer-foot{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:1rem 1.2rem;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.85rem 1rem}
.viewer-foot strong{color:var(--ink)}
.message{padding-block:clamp(2.5rem,8vw,5rem);display:grid;gap:.85rem}
.ai-gate{width:min(100%,36rem);padding-block:clamp(1.75rem,6vw,4rem);display:grid;gap:1.1rem;align-content:start}
.ai-gate form{display:grid;gap:.9rem}
.ai-gate label{display:grid;gap:.4rem;font-weight:700;color:var(--ink)}
.ai-gate input[name=code]{font:600 1.35rem/1.3 var(--font-mono);letter-spacing:.08em;text-transform:uppercase;padding:.75rem .85rem}
.ai-gate .btn-row button{min-height:48px;padding:.6rem 1.35rem;font-size:.95rem}
.ai-can{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius)}
.ai-can li{display:grid;grid-template-columns:1.1rem minmax(0,1fr);gap:.7rem;padding:.85rem 1.1rem;border-top:1px solid var(--border)}
.ai-can li:first-child{border-top:0}
.ai-can svg{width:1.1rem;height:1.1rem;margin-top:.22rem;fill:none;stroke:var(--pass-bar);stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.ai-can .not svg{stroke:var(--fail-bar)}

/* a site open for testing: the screen-size switch is three radio buttons and their labels, no script */
.site-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.6rem 1rem}
.seg{display:inline-flex;border:1px solid var(--border-strong);border-radius:var(--radius-sm);overflow:hidden;background:var(--surface)}
.seg label{display:inline-flex;align-items:center;gap:.4rem;min-height:40px;padding:.4rem .85rem;font-size:.84rem;font-weight:600;color:var(--ink);cursor:pointer;border-left:1px solid var(--border)}
.seg label:first-child{border-left:0}
.seg label:hover{background:var(--surface-2)}
.seg .glyph{width:1.1rem;height:1.1rem}
${DEVICES.map((d) => `#dev-${d.id}:checked~.site-bar label[for=dev-${d.id}]`).join(",")}{background:var(--accent);color:var(--accent-ink)}
${DEVICES.map((d) => `#dev-${d.id}:focus-visible~.site-bar label[for=dev-${d.id}]`).join(",")}{outline:2px solid var(--accent);outline-offset:-2px}
${DEVICES.map((d) => `#dev-${d.id}:checked:focus-visible~.site-bar label[for=dev-${d.id}]`).join(",")}{outline:2px solid var(--accent-ink);outline-offset:-4px}
.site-bar .btn{min-height:42px}
.btn .glyph{width:1rem;height:1rem}
.site-stage{background:var(--stage);border:1px solid var(--border-strong);border-radius:var(--radius);overflow:auto;display:flex;justify-content:safe center;padding:clamp(.5rem,1.5vw,1rem)}
.site-stage iframe{display:block;flex:none;border:1px solid var(--border-strong);background:#fff;width:100%;height:74vh;height:max(420px,calc(100dvh - 330px));max-width:100%}
${DEVICES.filter((d) => d.id !== "desktop").map((d) => `#dev-${d.id}:checked~.site-stage iframe,#dev-${d.id}:checked~.rv-area .site-stage iframe{width:${d.width}px;height:min(${d.height}px,78vh);height:min(${d.height}px,max(480px,calc(100dvh - 330px)));max-width:none;border-radius:14px}#dev-${d.id}:checked~.rv-area .rv-wrap{width:auto}`).join("")}
.site-solo{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:1.4rem 1.3rem;display:grid;gap:.85rem;justify-items:start}
.site-narrow{display:none}
@media (max-width:700px){input[name=size],.site-bar,.site-stage,.site-hint,.site-foot .deliv-btns,.rv-tilt{display:none!important}.site-narrow{display:grid}}
.pin-error{border:1px solid var(--fail-bar);border-left-width:4px;background:var(--fail-bg);color:var(--fail-ink);border-radius:var(--radius-sm);padding:.6rem .8rem;font-weight:600;font-size:.9rem}

/* app builds: one card per platform, the newest on top with its QR code, older ones folded */
.build-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,26rem),1fr));gap:1.1rem;align-items:start}
.build-card{container:build/inline-size;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);overflow:hidden;min-width:0}
.build-head{display:flex;flex-wrap:wrap;align-items:center;gap:.55rem;padding:.8rem 1.1rem;border-bottom:1px solid var(--border);background:var(--surface-inset)}
.build-head .glyph{width:1.35rem;height:1.35rem;color:var(--ink)}
.build-platform{font-family:var(--font-display);font-weight:800;font-size:1.1rem;letter-spacing:var(--display-track);text-transform:var(--display-case);color:var(--ink)}
.build-body{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:1rem 1.25rem;padding:1.1rem}
.build-main{display:grid;gap:.45rem;min-width:0;align-content:start}
.build-label{font-size:1.25rem;font-weight:800;line-height:1.2;color:var(--ink);overflow-wrap:anywhere}
.build-notes{font-size:.92rem;max-height:12rem;overflow:auto}
.build-actions{display:flex;flex-wrap:wrap;gap:.45rem;margin-top:.35rem}
.build-verify{margin:.2rem 0 0;border-top:1px solid var(--border)}
.build-verify>summary{list-style:none;display:flex;align-items:center;gap:.4rem;min-height:44px;font:600 .7rem/1.3 var(--font-mono);letter-spacing:.08em;text-transform:uppercase;color:var(--ink-muted)}
.build-verify>summary::-webkit-details-marker{display:none}
.build-verify>summary::before{content:"+";font-weight:700}
.build-verify[open]>summary::before{content:"−"}
.build-verify .meta{margin:0 0 .4rem}
.build-verify code{display:block;padding:.55rem .7rem;background:var(--surface-inset);border-radius:var(--radius-sm);font:400 12px/1.45 var(--font-mono);color:var(--ink);overflow-wrap:anywhere;user-select:all}
.lock-note{border:1px solid var(--border-strong);border-left:4px solid var(--left-bar);background:var(--left-bg);color:var(--left-ink);border-radius:var(--radius-sm);padding:.55rem .75rem;font-size:.88rem;font-weight:600}
.lock-note a{color:inherit}
.build-qr{margin:0;display:grid;gap:.35rem;justify-items:center;align-content:start}
.build-qr svg{width:8.5rem;height:8.5rem;display:block;border:1px solid var(--border);border-radius:var(--radius-sm)}
.build-qr figcaption{font:600 .62rem/1.3 var(--font-mono);letter-spacing:.08em;text-transform:uppercase;color:var(--ink-muted);text-align:center;max-width:8.5rem}
@container build (max-width:30rem){.build-body{grid-template-columns:minmax(0,1fr)}.build-qr{justify-items:start}}
@media (max-width:700px){.build-qr{display:none}}
.build-older{border-top:1px solid var(--border)}
.build-older>summary{list-style:none;display:flex;align-items:center;justify-content:space-between;gap:.5rem;min-height:44px;padding:.55rem 1.1rem;font-weight:700;font-size:.88rem;color:var(--ink)}
.build-older>summary::-webkit-details-marker{display:none}
.build-older>summary::after{content:"Show";font:600 .68rem/1 var(--font-mono);letter-spacing:.08em;text-transform:uppercase;color:var(--ink-muted)}
.build-older[open]>summary::after{content:"Hide"}
.build-older ul{border-top:1px solid var(--border)}
.build-older li{display:grid;gap:.3rem;padding:.8rem 1.1rem;border-top:1px solid var(--border)}
.build-older li:first-child{border-top:0}
.build-row-top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.4rem .75rem}
.build-row-top strong{color:var(--ink);overflow-wrap:anywhere}
/* the client portal: where the project stands, what's waiting on the client, sign-offs */
.stage-strip{list-style:none;margin:1.15rem 0 0;padding:0;display:grid;grid-template-columns:repeat(5,minmax(0,1fr));max-width:40rem;counter-reset:stage}
.stage-strip li{position:relative;display:grid;justify-items:center;gap:.4rem;text-align:center;min-width:0;padding-top:0}
.stage-strip li::before{content:"";position:absolute;top:15px;left:-50%;width:100%;height:2px;background:var(--border-strong);z-index:0}
.stage-strip li:first-child::before{display:none}
.stage-strip li.done::before,.stage-strip li.current::before{background:var(--pass-bar)}
.stage-dot{position:relative;z-index:1;display:grid;place-items:center;width:32px;height:32px;border-radius:999px;border:2px solid var(--border-strong);background:var(--surface);color:var(--ink-muted);font:700 .8rem/1 var(--font-mono)}
.stage-dot svg{width:15px;height:15px;display:block;fill:none;stroke:currentColor;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}
.stage-strip li.done .stage-dot{background:var(--pass-bar);border-color:var(--pass-bar);color:#fff}
.stage-strip li.current .stage-dot{background:var(--accent);border-color:var(--ink);color:var(--accent-ink);box-shadow:0 0 0 4px var(--surface-2)}
.stage-name{font:600 .66rem/1.2 var(--font-mono);letter-spacing:.07em;text-transform:uppercase;color:var(--ink-muted);overflow-wrap:normal}
.stage-strip li.current .stage-name{color:var(--ink)}
.stage-line{margin-top:.7rem;max-width:40rem;font-size:.95rem;color:var(--ink-body)}
.stage-line strong{color:var(--ink)}
.portal{padding-block:clamp(1.5rem,3vw,2.5rem);border-bottom:1px solid var(--border);background:var(--surface-inset)}
.portal-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:1.75rem;align-items:start}
@media (min-width:62rem){.portal-grid.two{grid-template-columns:1fr 1fr;gap:2rem}}
.portal-card{background:var(--surface);border:1px solid var(--border-strong);border-radius:var(--radius);overflow:hidden;position:relative}
.portal-card::before{content:"";position:absolute;inset:0 0 auto 0;height:4px;background:var(--accent)}
.portal-head{padding:calc(1rem + 4px) 1.2rem .85rem;display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:.35rem .75rem;border-bottom:1px solid var(--border)}
.portal-head h2{font-family:var(--font-display);font-weight:800;font-size:clamp(1.3rem,2.2vw,1.65rem);line-height:1.05;letter-spacing:var(--display-track);text-transform:var(--display-case);color:var(--ink)}
.portal-card .lock-note{margin:.9rem 1.2rem 0}
.portal-row{padding:1rem 1.2rem;border-top:1px solid var(--border);display:grid;gap:.5rem;min-width:0}
.portal-head+.portal-row,.lock-note+.portal-row{border-top:0}
.portal-row h3{font-size:1rem;font-weight:700;color:var(--ink);line-height:1.35;overflow-wrap:anywhere}
.portal-row.is-done h3{color:var(--ink-muted)}
.portal-forms{display:grid;gap:.75rem;margin-top:.2rem}
.portal-forms form{background:var(--surface-inset);border:1px solid var(--border);border-radius:var(--radius-sm);padding:.75rem .85rem}
.answer{border-left:3px solid var(--pass-bar);background:var(--surface-inset);padding:.55rem .8rem;border-radius:0 var(--radius-sm) var(--radius-sm) 0;white-space:pre-wrap;color:var(--ink);font-size:.94rem}
.answer.changes{border-left-color:var(--fail-bar)}
.sent-files{display:flex;flex-wrap:wrap;gap:.35rem}
.sent-files li{display:inline-flex;align-items:center;gap:.3rem;padding:.2rem .55rem;background:var(--surface-2);border-radius:var(--radius-pill);font:500 .78rem/1.4 var(--font-mono);color:var(--ink);overflow-wrap:anywhere;max-width:100%}
.done-fold{border-top:1px solid var(--border)}
.done-fold>summary{list-style:none;display:flex;align-items:center;justify-content:space-between;gap:.5rem;min-height:44px;padding:.55rem 1.2rem;font-weight:700;font-size:.88rem;color:var(--ink)}
.done-fold>summary::-webkit-details-marker{display:none}
.done-fold>summary::after{content:"Show";font:600 .68rem/1 var(--font-mono);letter-spacing:.08em;text-transform:uppercase;color:var(--ink-muted)}
.done-fold[open]>summary::after{content:"Hide"}
.target-line{display:flex;flex-wrap:wrap;align-items:center;gap:.35rem .6rem;font-size:.88rem;color:var(--ink-muted)}
.target-line a{font-weight:600}
.stamp{display:grid;gap:.25rem;border:2px solid var(--pass-bar);background:var(--pass-bg);color:var(--pass-ink);border-radius:var(--radius-sm);padding:.65rem .85rem}
.stamp strong{display:flex;align-items:center;gap:.45rem;font:700 .8rem/1.3 var(--font-mono);letter-spacing:.08em;text-transform:uppercase}
.stamp strong svg{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}
.stamp.changes{border-color:var(--fail-bar);background:var(--fail-bg);color:var(--fail-ink)}
.stamp span{font-size:.86rem;overflow-wrap:anywhere}
.decide{display:grid;gap:.6rem;margin-top:.2rem}
.decide>form{background:var(--surface-inset);border:1px solid var(--border);border-radius:var(--radius-sm);padding:.75rem .85rem}
.decide details{border:1px solid var(--border);border-radius:var(--radius-sm);background:var(--surface)}
.decide details>summary{list-style:none;display:flex;align-items:center;justify-content:space-between;gap:.5rem;min-height:44px;padding:.5rem .85rem;font-weight:700;font-size:.88rem;color:var(--fail-ink);cursor:pointer;border-radius:var(--radius-sm)}
.decide details>summary:hover{background:var(--fail-bg)}
.decide details>summary::-webkit-details-marker{display:none}
.decide details>summary::after,.fp>summary::after,.more-file>summary::after{content:"+";font:700 1rem/1 var(--font-mono);color:currentColor}
.decide details[open]>summary::after,.fp[open]>summary::after,.more-file[open]>summary::after{content:"−"}
.decide details form{padding:0 .85rem .85rem}
button.approve{background:var(--pass-bar);border-color:var(--pass-bar);color:#fff}
button.approve:hover{background:var(--pass-bar);border-color:var(--pass-bar);filter:brightness(.92)}
@media (prefers-color-scheme:dark){button.approve{color:#0c120d}}
button.changes{background:var(--surface);border-color:var(--fail-bar);color:var(--fail-ink)}
button.changes:hover{background:var(--fail-bg)}
.fp{margin:0;border-top:1px dashed var(--border);padding-top:.15rem}
.fp>summary{list-style:none;display:flex;align-items:center;justify-content:space-between;gap:.5rem;min-height:44px;font:600 .66rem/1.3 var(--font-mono);letter-spacing:.08em;text-transform:uppercase;color:var(--ink-muted);cursor:pointer}
.fp>summary::-webkit-details-marker{display:none}
.more-file{border:1px solid var(--border);border-radius:var(--radius-sm);background:var(--surface)}
.more-file>summary{list-style:none;display:flex;align-items:center;justify-content:space-between;gap:.5rem;min-height:44px;padding:.5rem .85rem;font-weight:600;font-size:.86rem;color:var(--ink-muted);cursor:pointer}
.more-file>summary::-webkit-details-marker{display:none}
.more-file>summary:hover{color:var(--ink)}
.more-file form{margin:0 .85rem .85rem}
.target-note{margin:0;border-left:3px solid var(--border-strong);padding:.45rem .7rem;background:var(--surface-inset);font-size:.88rem;color:var(--ink-body)}
.fold>summary{list-style:none;display:flex;align-items:center;justify-content:space-between;gap:.5rem;cursor:pointer}
.fold>summary::-webkit-details-marker{display:none}
.fold>summary::after{content:"+";font:700 1rem/1 var(--font-mono);color:var(--ink-muted)}
.fold[open]>summary::after{content:"−"}
.fold-in{display:grid;gap:.6rem;padding:.2rem 0 .3rem}
.fp code,.tech code{display:block;padding:.45rem .6rem;background:var(--surface-inset);border-radius:var(--radius-sm);font:400 12px/1.45 var(--font-mono);color:var(--ink);overflow-wrap:anywhere}
@media (max-width:30rem){.stage-name{font-size:.58rem;letter-spacing:.04em}.stage-dot{width:28px;height:28px}.stage-strip li::before{top:13px}}
[hidden]{display:none!important}
/* review: click-to-pin notes, voice notes and the 3D showcase (Share Portal Phase 2) */
.review{display:grid;gap:.75rem}
.rv-tools{display:flex;flex-wrap:wrap;align-items:center;gap:.45rem}
button.rv-toggle[aria-pressed=true]{background:var(--ink);color:var(--surface);border-color:var(--ink)}
.rv-tilt{display:flex;flex-wrap:wrap;align-items:center;gap:.4rem}
.rv-tilt .meta-mono{margin-right:.25rem}
.rv-locked{display:flex;flex-wrap:wrap;align-items:center;gap:.35rem .6rem;font-size:.9rem;color:var(--ink-body);border:1px dashed var(--border-strong);border-radius:var(--radius-sm);padding:.55rem .8rem;background:var(--surface)}
.rv-locked a{font-weight:700}
.rv-area{position:relative}
.rv-wrap{position:relative;flex:none;width:100%;max-width:100%}
.pin-layer{position:absolute;inset:0;pointer-events:none;z-index:2}
.pin-layer.capturing{pointer-events:auto;cursor:crosshair;background:rgba(10,12,16,.06);outline:3px dashed var(--accent);outline-offset:-3px}
.pin-dot{position:absolute;transform:translate(-50%,-100%);pointer-events:auto;display:grid;place-items:center;width:32px;height:32px;min-height:32px;padding:0;border-radius:999px 999px 999px 3px;rotate:-45deg;background:var(--accent);color:var(--accent-ink);border:2px solid var(--ink);box-shadow:0 4px 10px rgba(0,0,0,.35);font:800 .8rem/1 var(--font-mono);cursor:pointer}
.pin-dot>span{rotate:45deg}
.pin-dot:hover{background:var(--accent-hover)}
.pin-dot.draft{background:var(--surface);color:var(--ink);border-style:dashed}
.pin-dot.on{box-shadow:0 0 0 4px var(--surface),0 0 0 7px var(--ink)}
.pin-composer{position:absolute;top:.75rem;right:.75rem;z-index:5;width:min(23rem,calc(100% - 1.5rem));max-height:calc(100% - 1.5rem);overflow:auto;background:var(--surface);border:1.5px solid var(--border-strong);border-radius:var(--radius);box-shadow:0 18px 44px rgba(0,0,0,.32);padding:1rem;display:grid;gap:.65rem}
.pin-composer.at-left{right:auto;left:.75rem}
/* a phone: the composer in the page's flow, full width, after the base rule so it wins (review round 2, T7) */
@media (max-width:700px){.pin-composer,.pin-composer.at-left{position:static;width:auto;max-height:none;box-shadow:none;margin-bottom:1rem}}
.pin-layer:focus-visible{outline:3px solid var(--ink);outline-offset:-3px}
.pin-dot.target{background:var(--surface);color:var(--ink);border-style:dotted;pointer-events:none}
.voice-len{font:700 .8rem/1.2 var(--font-mono);letter-spacing:.04em;color:var(--ink)}
.pin-row .no-spot{font:600 .66rem/1.4 var(--font-mono);letter-spacing:.06em;text-transform:uppercase;color:var(--ink-muted)}
.pin-composer h2{font:800 1.05rem/1.2 var(--font-display);letter-spacing:var(--display-track);text-transform:var(--display-case);color:var(--ink)}
.pin-where{font:600 .7rem/1.3 var(--font-mono);letter-spacing:.07em;text-transform:uppercase;color:var(--ink-muted)}
.rec{display:grid;gap:.5rem;border:1px solid var(--border);border-radius:var(--radius-sm);padding:.65rem .75rem;background:var(--surface-inset)}
.rec-row{display:flex;flex-wrap:wrap;align-items:center;gap:.45rem}
.rec-time{font:700 .85rem/1 var(--font-mono);color:var(--ink);min-width:6.5rem}
.rec-dot{width:10px;height:10px;border-radius:999px;background:var(--fail-bar);animation:rec-pulse 1.2s ease-in-out infinite}
@keyframes rec-pulse{50%{opacity:.25}}
.rec audio,.pin-row audio{width:100%;max-width:26rem;height:40px}
.rec-note{font-size:.8rem;color:var(--ink-muted)}
.composer-btns{display:flex;flex-wrap:wrap;gap:.45rem}
.rv-say{font-size:.88rem;font-weight:600;color:var(--ink)}
.rv-say.error{color:var(--fail-ink)}
.rv-notes{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);overflow:hidden}
.rv-notes>h2{padding:.85rem 1.1rem;border-bottom:1px solid var(--border);font:800 1.1rem/1.1 var(--font-display);letter-spacing:var(--display-track);text-transform:var(--display-case);color:var(--ink)}
.pin-list{list-style:none;margin:0;padding:0}
.pin-row{display:grid;grid-template-columns:auto minmax(0,1fr);gap:.35rem .8rem;padding:.85rem 1.1rem;border-top:1px solid var(--border)}
.pin-row:first-child{border-top:0}
.pin-row.on{background:var(--surface-inset);box-shadow:inset 4px 0 0 var(--accent)}
.pin-num{display:grid;place-items:center;width:28px;height:28px;border-radius:999px;background:var(--accent);color:var(--accent-ink);border:2px solid var(--ink);font:800 .75rem/1 var(--font-mono)}
.pin-body{display:grid;gap:.3rem;min-width:0}
.pin-meta{display:flex;flex-wrap:wrap;align-items:center;gap:.3rem .55rem;font-size:.8rem;color:var(--ink-muted)}
button.vp-chip{border:0;cursor:pointer;min-height:32px}
.vp-chip{display:inline-flex;align-items:center;padding:.15rem .5rem;border-radius:var(--radius-pill);background:var(--surface-2);color:var(--ink);font:600 .66rem/1.4 var(--font-mono);letter-spacing:.06em;text-transform:uppercase}
.transcript{font-size:.88rem;color:var(--ink-body);border-left:3px solid var(--border-strong);padding:.3rem .65rem;background:var(--surface-inset);white-space:pre-wrap}
.pin-ref{display:grid;gap:.35rem;margin-top:.2rem}
.site-stage.is-3d{perspective:1800px;background:radial-gradient(ellipse at 50% 28%,#30343c 0%,#121418 72%);padding:3rem 1rem 3.5rem;overflow:hidden;justify-content:center;touch-action:none;cursor:grab}
.site-stage.is-3d.dragging{cursor:grabbing}
.is-3d .rv-wrap{width:auto;padding:58px 13px 24px;border-radius:56px;background:linear-gradient(150deg,#5a5f69 0%,#23262c 42%,#3a3e46 100%);box-shadow:0 0 0 2px #0a0b0d,inset 0 0 0 1px rgba(255,255,255,.16),0 46px 90px rgba(0,0,0,.6);transform:rotateX(var(--rx,0deg)) rotateY(var(--ry,0deg));transform-style:preserve-3d;transition:transform .45s cubic-bezier(.2,.7,.2,1)}
.is-3d.dragging .rv-wrap{transition:none}
.is-3d .rv-wrap::before{content:"";position:absolute;top:25px;left:50%;width:100px;height:28px;margin-left:-50px;border-radius:20px;background:#050506;z-index:3}
.is-3d .pin-layer{display:none}
.is-3d .rv-wrap iframe{border:0!important;border-radius:10px 10px 36px 36px!important;width:390px!important;height:min(844px,72vh)!important;max-width:none!important;pointer-events:none}
@media (prefers-reduced-motion:reduce){.is-3d .rv-wrap{transform:none!important;transition:none}.rec-dot{animation:none}}
/* quotes and invoices (PIN only) */
.bill{padding-block:clamp(1.5rem,3vw,2.5rem);border-bottom:1px solid var(--border)}
.bill-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,30rem),1fr));gap:1.1rem;align-items:start}
.bill-card{background:var(--surface);border:1px solid var(--border-strong);border-radius:var(--radius);overflow:hidden;min-width:0}
.bill-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.5rem 1rem;padding:1rem 1.2rem;border-bottom:1px solid var(--border);background:var(--surface-inset)}
.bill-kind{font:600 .68rem/1.3 var(--font-mono);letter-spacing:.08em;text-transform:uppercase;color:var(--ink-muted)}
.bill-num{font:800 1.2rem/1.15 var(--font-display);letter-spacing:var(--display-track);color:var(--ink);overflow-wrap:anywhere}
.bill-dates{display:flex;flex-wrap:wrap;gap:.3rem 1.4rem;padding:.8rem 1.2rem 0;font-size:.86rem;color:var(--ink-body)}
.bill-dates strong{color:var(--ink)}
.bill-lines{width:100%;border-collapse:collapse;font-size:.92rem;margin-top:.6rem}
.bill-lines th{font:600 .66rem/1.3 var(--font-mono);letter-spacing:.07em;text-transform:uppercase;color:var(--ink-muted);text-align:right;padding:.45rem 1.2rem;border-bottom:1px solid var(--border)}
.bill-lines td{padding:.6rem 1.2rem;text-align:right;border-bottom:1px solid var(--border);color:var(--ink);vertical-align:top;font-variant-numeric:tabular-nums}
.bill-lines th:first-child,.bill-lines td:first-child{text-align:left;width:100%}
.bl-sub{display:none;font-size:.8rem;color:var(--ink-muted)}
.bill-lines tfoot td{border-bottom:0;padding-block:.35rem;color:var(--ink-body)}
.bill-lines tfoot tr:first-child td{border-top:1px solid var(--border)}
.bill-lines tfoot tr.total td{font-weight:800;font-size:1.05rem;color:var(--ink);padding-block:.6rem .9rem;border-top:2px solid var(--border-strong)}
.bill-pay{display:grid;gap:.8rem;padding:1rem 1.2rem 1.15rem;border-top:1px solid var(--border);background:var(--surface-inset)}
.pay-ways{display:flex;flex-wrap:wrap;gap:.5rem}
.pay-qr{display:flex;flex-wrap:wrap;gap:1.1rem}
.pay-qr figure{margin:0;display:grid;gap:.35rem;justify-items:center}
.pay-qr img{width:9.5rem;height:9.5rem;image-rendering:pixelated;background:#fff;border:1px solid var(--border);border-radius:var(--radius-sm);padding:.45rem;object-fit:contain}
.pay-qr figcaption{font:600 .64rem/1.3 var(--font-mono);letter-spacing:.08em;text-transform:uppercase;color:var(--ink-muted)}
.pay-qr-narrow{display:none}
.pay-qr-narrow>summary{list-style:none;display:flex;align-items:center;min-height:44px;font-weight:700;font-size:.88rem;color:var(--ink)}
.pay-qr-narrow>summary::-webkit-details-marker{display:none}
.pay-qr-narrow>summary::before{content:"+";font:700 1rem/1 var(--font-mono);margin-right:.45rem}
.pay-qr-narrow[open]>summary::before{content:"−"}
@media (max-width:700px){button.vp-chip{min-height:44px;padding-inline:.8rem}.pay-qr-wide{display:none}.pay-qr-narrow{display:block}.bill-lines .bl-n{display:none}.bl-sub{display:block}.bill-lines td,.bill-lines th{padding-inline:.9rem}.pay-ways .btn{flex:1 1 100%}}
`;

// Bruce Works' mark, drawn inline from the OS's own logo file (navy B on Bone, bone B on Night Ops; the tools stay amber)
const BW_LOGO = (() => {
  for (const at of [join(ROOT, "dist", "logo-brand.svg"), join(ROOT, "public", "logo-brand.svg")]) {
    try {
      const svg = readFileSync(at, "utf8");
      if (!/^<svg [^>]*viewBox="0 0 335 287"/.test(svg) || /<script|on\w+=|href=/i.test(svg)) continue;
      return svg.replace(/^<svg /, '<svg aria-hidden="true" focusable="false" ').replace(/fill="#2A4282"/g, 'class="lg-b"').replace(/fill="#FCAA20"/g, 'class="lg-t"');
    } catch { /* the next place */ }
  }
  return "";
})();

// ── The page's headers ────────────────────────────────────
// The policy is worked out for each page: its one <style> (the brand's tokens, faces at this link's own address, then
// the look) by hash. Beyond that a page may load only from its own link: pictures (file previews, a skin's logo) and
// the brand's faces. Forms post back to the link; nothing frames it.
const pagePolicy = (style: string) => `default-src 'none'; style-src ${style}; img-src 'self'; font-src 'self'; media-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`;
// One file in place: its picture, sound or video, or its sealed page in a frame (each served under its own policy in
// server/project-collab.ts), and no forms.
const viewPolicy = (style: string) => `default-src 'none'; style-src ${style}; img-src 'self'; font-src 'self'; media-src 'self'; frame-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`;
// A review page (a site open for testing, or a live link): the one script of the share pages, the same static file for
// every link (preview.js, under the link: 'self'), which only fetches this link's own pinned notes and posts new ones
// (connect-src 'self'), plays their voice notes and a recording before it's sent (media-src 'self' blob:). No inline
// script, no eval, no other address but the one site the page frames.
const reviewPolicy = (style: string) => `default-src 'none'; script-src 'self'; style-src ${style}; img-src 'self'; font-src 'self'; media-src 'self' blob:; connect-src 'self'; frame-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`;
/** What every share response starts with. A page replaces the policy with its own (SharePage.headers). */
export const SHARE_HEADERS: Record<string, string> = {
  "cache-control": "private, no-store",
  "content-security-policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  // same-origin (not no-referrer): keeps the share token off external links while letting browsers send the real Origin
  // header on same-origin form posts instead of Origin: null (which sameOrigin() rightly rejects).
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
};
export type SharePage = { html: string; headers: Record<string, string> };

/** `frames`: the one other address a view page may show in a frame (a site open for testing: its own web address). */
/** `returns`: the one app address a sign-in page's form may be answered with (server/project-ai-oauth.ts). */
type Frame = { brand: ShareBrand; base?: string; view?: boolean; frames?: string; script?: boolean; returns?: string };
/** A page's one stylesheet, its policy and its referrer rule: they depend on the brand and the link only. */
function frameOf(f: Frame) {
  const css = brandCss(f.brand, f.base ? `${f.base}/fonts/` : undefined) + CSS;
  const style = `'sha256-${createHash("sha256").update(css).digest("base64")}'`;
  const policy = f.script ? reviewPolicy(style) : viewPolicy(style);
  const view = f.frames && /^https?:\/\/[a-z0-9.-]+(:\d+)?$/.test(f.frames) ? policy.replace("frame-src 'self'", `frame-src 'self' ${f.frames}`) : policy;
  // a browser holds the form's answer to form-action too, so going back to the app has to be named there
  const plain = f.returns && /^https?:\/\/[a-z0-9.-]+(:\d+)?$/.test(f.returns) ? `${pagePolicy(style)} ${f.returns}` : pagePolicy(style);
  return { css, policy: f.view ? view : plain, referrer: f.view ? "no-referrer" : "same-origin" };
}
/** The project page's headers for the link at `base`, without drawing the page (a HEAD of the page: review round 2). */
export function pageHeaders(base: string, brand = shareBrand()): Record<string, string> {
  const { policy, referrer } = frameOf({ brand, base });
  return { ...SHARE_HEADERS, "content-security-policy": policy, "referrer-policy": referrer };
}
function document(title: string, body: string, f: Frame): SharePage {
  const { css, policy, referrer } = frameOf(f);
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="${referrer}">
<meta http-equiv="Content-Security-Policy" content="${esc(policy)}"><title>${esc(title)}</title><style>${css}</style></head>
<body>${body}</body></html>`;
  // a review page records voice notes: the microphone for the page itself, never for the site it frames (review round 1)
  const permissions: Record<string, string> = f.script ? { "permissions-policy": "microphone=(self), camera=(), geolocation=(), display-capture=()" } : {};
  return { html, headers: { ...SHARE_HEADERS, "content-security-policy": policy, "referrer-policy": referrer, ...permissions } };
}

function mark(b: ShareBrand, base?: string) {
  if (b.logo.kind === "bruce-works" && BW_LOGO) return `<span class="brand-mark">${BW_LOGO}</span>`;
  if (b.logo.kind === "skin" && base) {
    return `<span class="brand-mark"><img class="logo-light${b.logo.dark ? " has-dark" : ""}" src="${esc(base)}/brand/logo" alt="">${b.logo.dark ? `<img class="logo-dark" src="${esc(base)}/brand/logo-dark" alt="">` : ""}</span>`;
  }
  const letter = [...b.name.trim()][0]?.toUpperCase() ?? "";
  return letter ? `<span class="monogram" aria-hidden="true">${esc(letter)}</span>` : "";
}
function topbar(b: ShareBrand, sub: string, right: string, base?: string) {
  return `<header class="topbar" id="top"><div class="wrap topbar-inner"><div class="brand-lockup">${mark(b, base)}<div class="brand-meta"><span class="brand-name">${esc(b.name)}</span><span class="brand-sub">${esc(sub)}</span></div></div>
<div class="topbar-right">${right}</div></div></header>`;
}
function footer(b: ShareBrand, owner: string) {
  return `<footer class="site-footer"><div class="wrap footer-inner"><span>Shared by ${esc(b.name)}</span><span>Questions? Ask ${esc(owner)}.</span></div><div class="footer-bar" aria-hidden="true"></div></footer>`;
}

const note = (value: string) => value ? `<p class="note">${esc(value)}</p>` : "";

/** "Added by …": the person and when, one line. A guest sees who, never the setup behind it (share page review round 1:
 *  no agent, app, model or reasoning level; the payload comes here already down to the person, project-collab.ts
 *  forGuests). A name typed on the share page's PIN sign-in still says so. Every value is escaped. */
export function addedBy(author: Author | undefined, fallback: string, when: string, changed?: { author?: Author; by?: string; at?: string }) {
  const person = (a: Author | undefined, name: string) => a ? (a.via === "link" ? typedName(a.person) : a.person) : name;
  const who = person(author, fallback), at = formatWhen(author?.at ?? when, false);
  const later = changed && (changed.author || changed.by) ? person(changed.author, changed.by ?? "") : "";
  // an old item with no clear maker (its name could be one of the owner's agents) says no "Added by" at all: no guess
  const parts = [...(who ? [`Added by ${esc(who)}`, ...(at ? [esc(at)] : [])] : []), ...(later && later !== who ? [`Last changed by ${esc(later)}`] : [])];
  return parts.length ? `<p class="by">${parts.join(" · ")}</p>` : "";
}
/** A section of the page: its heading and count, then its rows on one sheet (or a line saying there are none). `first`
 *  and `after`: rows of controls at the top or the bottom of the sheet. */
function section(title: string, count: string, rows: string[], empty: string, id: string, before = "", after = "", first = "") {
  const body = rows.length ? rows.join("") : first || after ? `<div class="sheet-row"><p class="meta">${empty}</p></div>` : "";
  return `<section id="${id}"><div class="sec-bar"><h2 class="sec-heading">${title}</h2>${count ? `<span class="meta-mono">${count}</span>` : ""}</div>${before}`
    + (body ? `<div class="sheet">${first}${body}${after}</div>` : `<p class="empty">${empty}</p>`) + `</section>`;
}
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

export function formatBytes(bytes: number) {
  if (bytes < 1_024) return `${bytes} B`;
  if (bytes < 1_048_576) return `${(bytes / 1_024).toFixed(1)} KB`;
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}
/** A time as people read it, in the owner's own time zone. */
export function formatWhen(iso: string, withTime = true) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return at.toLocaleString("en-US", {
    timeZone: config.jot.timezone, month: "short", day: "numeric", year: "numeric", ...(withTime && { hour: "numeric", minute: "2-digit" }),
  });
}
/** How long a video runs, as a player shows it: 0:42, 12:05, 1:02:09. */
function formatDuration(seconds: number) {
  const s = Math.max(0, Math.round(seconds)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

export type FilePreview = { src: string; duration: number | null };

/** A file's name as a title people read: no extension, dashes and underscores as spaces, the first letter a capital and
 *  every other letter as it was ("IG-32-launch-teaser.mp4" is "IG 32 launch teaser"; "spring-menu-flyer-v3.png" is
 *  "Spring menu flyer v3"). The exact name is shown under it. */
function displayTitle(name: string) {
  const dot = name.lastIndexOf(".");
  const t = (dot > 0 ? name.slice(0, dot) : name).replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return name;
  const first = [...t][0];
  return first.toUpperCase() + t.slice(first.length);
}
const titled = (name: string, tag: string, cls: string) => {
  const t = displayTitle(name);
  return `<${tag} class="${cls}">${esc(t)}</${tag}>${t !== name ? `<p class="file-exact">${esc(name)}</p>` : ""}`;
};
export type RenderOptions = {
  /** The live link's own path. Absent for the owner's static bundle, which has no forms, no previews and no faces. */
  base?: string;
  /** Collaborator sign-in on this link: off, offered, or signed in. */
  signIn?: "off" | "locked" | "open";
  collaborator?: string | null;
  flash?: { error: boolean; text: string } | null;
  /** The owner's name, for "Share an update with …" and "Also tell …". */
  owner?: string;
  /** Why the last sign-in didn't work, shown beside the PIN form. */
  pinError?: string | null;
  /** The previews that are made, by the file's path in the project. A file with none shows a plain card. */
  previews?: Record<string, FilePreview>;
  /** The brand to wear (default: this OS's, share-brand.ts). */
  brand?: ShareBrand;
  /** The sites open for testing right now (server/project-sites.ts). Only a live link has any. */
  sites?: SharedSite[];
  /** The app builds the owner shared (server/project-builds.ts). Only a live link has any. */
  builds?: SharedBuild[];
  /** This page's own address as the visitor opened it (an Android build's QR code opens it, at #builds). */
  pageUrl?: string;
  /** Pinned links the owner set to preview in a frame (a live hosted site): their review pages, by the link's id. */
  lives?: { id: string; title: string; host: string }[];
};

const STATE = { pass: ["pass", "Pass"], fail: ["fail", "Fail"], "": ["left", "Left"] } as const;

function targetLabels(payload: SharedProject) {
  const labels = new Map<string, string>();
  for (const link of payload.links ?? []) labels.set(`link:${link.id}`, `Link: ${link.title}`);
  for (const task of payload.tasks ?? []) labels.set(`task:${task.id}`, `Task: ${task.title}`);
  for (const run of payload.checks ?? []) labels.set(`check:${run.id}`, `Build Check: ${run.title}`);
  return labels;
}

function commentRow(c: NonNullable<SharedProject["comments"]>[number], labels: Map<string, string>, checks: SharedCheckDetail[], tag = "div class=\"sheet-row\"", base?: string, pages?: Map<string, string>) {
  let about = "";
  if (c.targetType !== "project") {
    about = labels.get(`${c.targetType}:${c.targetId}`) ?? "An earlier item";
    if (c.itemId) {
      const item = checks.find((run) => run.id === c.targetId)?.items.find((i) => i.id === c.itemId);
      if (item) about += ` · ${item.title}`;
    }
  }
  const close = tag.split(" ")[0];
  // (an old comment whose name could be one of the owner's agents carries none: no guess, project-collab.ts forGuests)
  // (a pinned note's byline is the name and the time only: review round 1, L10)
  const by = c.by ? `<strong>${esc(c.via === "link" && !c.pin ? typedName(c.by) : c.by)}</strong> · ` : "";
  const voiceOnly = !!c.pin?.audioFile && c.body === "Voice note";
  return `<${tag}><p class="meta">${by}${esc(formatWhen(c.createdAt))}${about ? ` · ${esc(about)}` : ""}</p>
${voiceOnly ? "" : `<p class="prose">${esc(c.body)}</p>`}${c.pin ? pinRef(c.id, c.pin, base, pages?.get(`${c.pin.targetType}:${c.pin.targetId}`)) : ""}</${close}>`;
}
const TRANSCRIPT_SAID: Record<string, string> = {
  pending: "Voice note saved. Its words are on the way.",
  unavailable: "Voice note saved.",
  failed: "Voice note saved. Its words couldn’t be written out.",
};
/** Where a pinned note sits (a chip, "Phone · 42%, 18%", and the page it's on) and its voice note, for a signed-in
 *  visitor only (the payload carries pins only then). */
function pinRef(id: string, pin: NonNullable<NonNullable<SharedProject["comments"]>[number]["pin"]>, base?: string, page?: string) {
  const length = pin.seconds ? ` · ${clockLength(pin.seconds)}` : "";
  const audio = pin.audioFile && base ? `<p class="voice-len">Voice note${esc(length)}</p><audio controls preload="metadata" src="${esc(`${base}/pins/${id}/audio`)}"></audio>` : "";
  const said = pin.audioFile ? pin.transcriptStatus === "done" && pin.transcript ? `<p class="transcript">${esc(pin.transcript)}</p>`
    : `<p class="meta">${esc(TRANSCRIPT_SAID[pin.transcriptStatus ?? "unavailable"] ?? TRANSCRIPT_SAID.unavailable)}</p>` : "";
  const words = pinOnWords(pin, pin.title);
  const on = page ? `<a class="meta" href="${esc(page)}">${esc(words)}</a>` : `<span class="meta">${esc(words)}</span>`;
  return `<div class="pin-ref"><p class="chips"><span class="vp-chip">${esc(pinSpot(pin))}</span>${on}</p>${audio}${said}</div>`;
}

/** Pass, fail and left as one bar, each part's width to the nearest 5%. */
function meter(counts: { passed: number; failed: number; left: number; total: number }) {
  const share = (n: number) => counts.total ? Math.round((n / counts.total) * 20) * 5 : 0;
  const parts = [["m-pass", share(counts.passed)], ["m-fail", share(counts.failed)], ["m-left", share(counts.left)]] as const;
  return `<span class="meter" role="img" aria-label="${counts.passed} passed, ${counts.failed} failed, ${counts.left} left">${parts.filter(([, w]) => w).map(([c, w]) => `<span class="${c} w${Math.min(100, w)}"></span>`).join("")}</span>`;
}

function checkCard(run: SharedCheckDetail, payload: SharedProject, o: RenderOptions, labels: Map<string, string>) {
  const groups = new Map<string, SharedCheckDetail["items"]>();
  for (const item of run.items) groups.set(item.group || "General", [...groups.get(item.group || "General") ?? [], item]);
  const testerNotes = (payload.comments ?? []).filter((c) => c.targetType === "check" && c.targetId === run.id);
  const canNote = !!o.base && o.signIn === "open";
  const body = `<div class="check-body">
${run.summary ? `<h4>What Changed</h4><p class="prose">${esc(run.summary)}</p>` : ""}
${run.notes.length ? `<h4>Build Notes</h4><ul class="bullets">${run.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}
${[...groups].map(([group, items]) => `<h4>${esc(group)}</h4><ul class="items">${items.map((item) => {
    const [cls, label] = STATE[item.state];
    const tag = item.mustPass ? " · Must Pass" : item.optional ? " · Optional" : "";
    return `<li><span class="badge ${cls}">${label}</span><span>${esc(item.title)}${tag ? `<span class="meta">${tag}</span>` : ""}</span>${note(item.note)}</li>`;
  }).join("")}</ul>`).join("")}
${testerNotes.length ? `<h4>Tester Notes</h4><ul class="feed">${testerNotes.map((c) => commentRow(c, labels, payload.checks ?? [], "li")).join("")}</ul>` : ""}
${canNote ? `<form method="post" action="${esc(`${o.base}/checks/${encodeURIComponent(run.id)}/notes`)}">
<label>Which check<select name="item"><option value="">The whole checklist</option>${run.items.map((i) => `<option value="${esc(i.id)}">${esc(i.group ? `${i.group} — ${i.title}` : i.title)}</option>`).join("")}</select></label>
<label>Tester note<textarea name="body" required maxlength="2000"></textarea></label>
<button class="quiet">Add Tester Note</button><p class="meta">Your note sits beside the owner’s results and never changes them.</p></form>` : ""}
</div>`;
  // open when something failed, so the failure is the first thing seen
  return `<div class="check" id="check-${esc(run.id)}"><details${run.counts.failed ? " open" : ""}><summary><span class="check-head"><span class="check-title">${esc(run.title)}</span><span class="check-toggle"></span></span>
<span class="check-sum">${run.build && run.build !== run.title ? `${esc(run.build)} · ` : ""}${run.counts.passed} passed · ${run.counts.failed} failed · ${run.counts.left} left${run.status === "archived" ? " · Archived" : ""}</span>
${meter(run.counts)}</summary>
${body}</details>${addedBy(run.author, run.createdBy ?? "", "", run.changed && run.changed.at !== run.author?.at ? { author: run.changed } : undefined)}</div>`;
}

function taskRow(task: NonNullable<SharedProject["tasks"]>[number], o: RenderOptions) {
  const me = o.signIn === "open" ? o.collaborator : null;
  // who may change its status is worked out on the task's stored holder (project-collab.ts forGuests `free`), never on
  // the label shown here
  const free = task.free ?? (!task.assignee || task.assignee === me);
  const action = (step: string, label: string, quiet = false) =>
    `<form method="post" action="${esc(`${o.base}/tasks/${encodeURIComponent(task.id)}`)}"><input type="hidden" name="action" value="${step}"><button${quiet ? ' class="quiet"' : ""}>${label}</button></form>`;
  const steps = me && o.base ? [
    ...(task.status === "open" ? [action("claim", "Claim"), action("done", "Mark Done", true)] : []),
    ...(task.status === "claimed" && free ? [action("done", "Mark Done"), action("reopen", "Reopen", true)] : []),
    ...(task.status === "done" && free ? [action("reopen", "Reopen", true)] : []),
  ] : [];
  const controls = me && o.base ? `${steps.length ? `<div class="btn-row">${steps.join("")}</div>` : ""}
<details class="task-note"><summary>+ Edit Note</summary><form method="post" action="${esc(`${o.base}/tasks/${encodeURIComponent(task.id)}`)}"><input type="hidden" name="action" value="note">
<label>Note<textarea name="note" maxlength="2000">${esc(task.note)}</textarea></label><button class="quiet">Save Note</button></form></details>` : "";
  return `<div class="sheet-row${task.status === "done" ? " is-done" : ""}"><div class="chips"><span class="badge${task.status === "done" ? " pass" : ""}">${TASK_LABELS[task.status]}</span>${task.priority === "high" ? '<span class="badge high">High priority</span>' : ""}${task.assignee ? `<span class="meta">${esc(task.assignee)}</span>` : ""}</div>
<h3>${esc(task.title)}</h3>${note(task.note)}${addedBy(task.author, task.createdBy ?? "", "", task.changed || (task.updatedBy && task.updatedBy !== task.createdBy) ? { author: task.changed, by: task.updatedBy } : undefined)}${controls}</div>`;
}

// ── Shared Files as cards ─────────────────────────────────
/** Past this many files a folder's cards turn into a plain list, so a big share stays light on a phone. */
const CARD_LIMIT = 36;
const GLYPH: Record<FileKind, string> = {
  image: '<rect x="4" y="6" width="24" height="20" rx="1"/><circle cx="12" cy="13" r="2.5"/><path d="M5 24l7-7 5 5 4-4 6 6"/>',
  video: '<rect x="4" y="7" width="24" height="18" rx="1"/><path d="M14 12v8l7-4z"/>',
  audio: '<path d="M12 22V8l14-3v14"/><circle cx="9" cy="22" r="3"/><circle cx="23" cy="19" r="3"/>',
  pdf: '<path d="M8 4h11l6 6v18H8z"/><path d="M19 4v6h6M12 17h9M12 21h9"/>',
  html: '<rect x="4" y="6" width="24" height="20" rx="1"/><path d="M4 11h24M13 16l-3 3 3 3M19 16l3 3-3 3"/>',
  file: '<path d="M8 4h11l6 6v18H8z"/><path d="M19 4v6h6"/>',
};
const glyph = (kind: FileKind) => `<svg class="glyph" viewBox="0 0 32 32" aria-hidden="true">${GLYPH[kind]}</svg>`;
/** A website as people know one: a browser window with a page in it (never the angle brackets of code). */
const SITE_GLYPH = '<svg class="glyph" viewBox="0 0 32 32" aria-hidden="true"><rect x="3" y="6" width="26" height="20" rx="1"/><path d="M3 11h26M6.5 8.5h.01M9.5 8.5h.01M12.5 8.5h.01M7 15h9M7 19h6"/><rect x="19" y="14.5" width="6.5" height="7.5"/></svg>';
/** Opens in a tab of its own. */
const OUT_GLYPH = '<svg class="glyph" viewBox="0 0 32 32" aria-hidden="true"><path d="M14 7H7v18h18v-7M19 7h6v6M25 7L14 18"/></svg>';
const OPEN_LABEL: Record<Exclude<FileKind, "file">, string> = { image: "View", video: "Watch", audio: "Listen", pdf: "Open", html: "Open Page" };

function fileCard(file: NonNullable<SharedProject["sharedFiles"]>[number], o: RenderOptions) {
  const view = o.base && file.kind !== "file" ? file.href.replace("/files/", "/view/") : null;
  const shown = o.previews?.[file.path];
  const size = formatBytes(file.size), kind = KIND_LABELS[file.kind];
  let stage: string, cls: string;
  if (file.kind === "video") {
    cls = "dark";
    stage = `${shown ? `<img src="${esc(shown.src)}" alt="">` : glyph("video")}<span class="corner-chip">Video${shown?.duration ? ` · ${formatDuration(shown.duration)}` : ""}</span>${view ? '<span class="play-badge">&#9656; Watch Video</span>' : ""}`;
  } else if (file.kind === "image" && shown) {
    cls = "mat";
    stage = `<img src="${esc(shown.src)}" alt=""><span class="corner-chip">Image</span>`;
  } else if (file.kind === "pdf") {
    cls = "doc-mat";
    stage = `<span class="corner-chip">PDF</span><span class="doc-preview" aria-hidden="true"><span class="doc-preview-kicker">PDF Document</span><span class="doc-preview-name">${esc(displayTitle(file.name))}</span><span class="doc-preview-rule"></span><span class="doc-preview-lines"><i></i><i></i><i></i></span></span>`;
  } else {
    cls = "plain";
    stage = `${glyph(file.kind)}<span class="corner-chip">${kind}</span>`;
  }
  const label = view ? `${OPEN_LABEL[file.kind as Exclude<FileKind, "file">]} ${file.name}` : file.name;
  const stageTag = view ? `<a class="deliv-stage ${cls}" href="${esc(view)}" aria-label="${esc(label)}">${stage}</a>` : `<div class="deliv-stage ${cls}">${stage}</div>`;
  const open = view ? `<a class="btn sm${file.kind === "video" ? "" : " quiet"}" href="${esc(view)}">${OPEN_LABEL[file.kind as Exclude<FileKind, "file">]}</a>` : "";
  return `<article class="deliverable">${stageTag}<div class="deliv-info"><p class="folder">${esc(folderLabel(file.folder))}</p>${titled(file.name, "h3", "deliv-title")}
<div class="deliv-foot"><span class="meta-mono">${size}</span><div class="deliv-btns">${open}<a class="btn sm quiet" href="${esc(file.href)}" download>Download</a></div></div></div></article>`;
}
/** A compact row: a file with nothing to show on a card (or one past CARD_LIMIT), its kind, title, size and buttons. */
function fileRow(file: NonNullable<SharedProject["sharedFiles"]>[number], o: RenderOptions) {
  const view = o.base && file.kind !== "file" ? file.href.replace("/files/", "/view/") : null;
  const t = displayTitle(file.name);
  const open = view ? `<a class="btn sm quiet" href="${esc(view)}">${OPEN_LABEL[file.kind as Exclude<FileKind, "file">]}</a>` : "";
  return `<li><span class="badge">${KIND_LABELS[file.kind]}</span><span class="file-row-name"><span>${esc(t)}</span>${t !== file.name ? `<span class="file-exact">${esc(file.name)}</span>` : ""}</span>
<span class="file-row-end"><span class="meta-mono">${formatBytes(file.size)}</span><span class="deliv-btns">${open}<a class="btn sm quiet" href="${esc(file.href)}" download>Download</a></span></span></li>`;
}
// what people came to look at first: videos, pictures and documents lead, the rest after (each kind in folder order)
const LEAD: Record<FileKind, number> = { video: 0, image: 1, pdf: 2, html: 3, audio: 4, file: 5 };
/** Files with a picture to show (a video's still, an image, a PDF's spec card) are cards; the rest are compact rows. */
const CARD_KINDS = new Set<FileKind>(["video", "image", "pdf"]);
/** The order the gallery shows its files in (previews are asked for in the same order). */
export function galleryOrder<T extends { kind: FileKind }>(files: T[]): T[] {
  return files.map((f, i) => [f, i] as const).sort((a, b) => LEAD[a[0].kind] - LEAD[b[0].kind] || a[1] - b[1]).map(([f]) => f);
}
/** One gallery, each card naming its folder; past CARD_LIMIT cards, and every file with nothing to show, compact rows. */
function fileGallery(files: NonNullable<SharedProject["sharedFiles"]>, o: RenderOptions) {
  const order = galleryOrder(files), visual = order.filter((f) => CARD_KINDS.has(f.kind));
  const cards = visual.slice(0, CARD_LIMIT), rest = [...visual.slice(CARD_LIMIT), ...order.filter((f) => !CARD_KINDS.has(f.kind))];
  return (cards.length ? `<div class="gallery-grid">${cards.map((f) => fileCard(f, o)).join("")}</div>` : "")
    + (rest.length ? `<ul class="files">${rest.map((f) => fileRow(f, o)).join("")}</ul>` : "");
}

// ── App builds ────────────────────────────────────────────
const buildGlyph = (platform: SharedBuild["platform"]) => {
  const { rect: r, d } = BUILD_GLYPH[platform];
  return `<svg class="glyph" viewBox="0 0 32 32" aria-hidden="true"><rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" rx="${r.rx}"/><path d="${d}"/></svg>`;
};
/** The day a build was made, as people read it (its YYYY-MM-DD read as that day, never shifted by a time zone). */
function buildDay(date: string) {
  const at = new Date(`${date}T12:00:00Z`);
  return Number.isNaN(at.getTime()) ? date : at.toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
}
/** What a build offers: an iPhone build's TestFlight link to anyone; an Android build's file only to a visitor signed in
 *  with this link's PIN (the server checks again on the download itself), else a plain note saying how to get it. */
function buildAction(b: SharedBuild, o: RenderOptions, small = false) {
  const cls = small ? "btn sm quiet" : "btn";
  if (b.platform === "ios") return `<a class="${cls}" href="${esc(b.testflight ?? "")}" rel="noreferrer noopener">Open TestFlight</a>`;
  const owner = o.owner || "the owner";
  if (o.signIn === "open" && o.collaborator) return `<a class="${cls}" href="${esc(`${o.base}/build/${b.id}`)}" download>Download for Android</a>`;
  if (small) return "";
  return o.signIn === "locked"
    ? `<p class="lock-note">Sign in with the collaborator PIN on this page to download the Android build. <a href="#access">Go to sign-in</a></p>`
    : `<p class="lock-note">Downloading the Android build needs a collaborator PIN. Ask ${esc(owner)} to set one for this link.</p>`;
}
/** The fingerprint of a build a visitor can download, folded away (people who check a download open it): only for a
 *  visitor signed in with the PIN, who can download it. */
function buildVerify(b: SharedBuild, o: RenderOptions) {
  if (!b.sha256 || !(o.signIn === "open" && o.collaborator)) return "";
  return `<details class="build-verify"><summary>Verify download</summary><p class="meta">The file you download has exactly this fingerprint. A checksum app shows the same characters.</p><code>${esc(b.sha256)}</code></details>`;
}
function buildCard(platform: SharedBuild["platform"], latest: SharedBuild, older: SharedBuild[], o: RenderOptions) {
  const facts = [buildDay(latest.date), ...(latest.size !== null ? [buildSize(latest.size)] : [])].join(" · ");
  // a QR code opens this page at its own https address (an Android build: the visitor signs in on their phone, so nothing
  // that signs in is in it) or the TestFlight link; never the download itself
  const target = platform === "ios" ? latest.testflight ?? "" : o.pageUrl ? `${o.pageUrl}#builds` : "";
  const qr = target ? qrSvg(target, platform === "ios" ? "QR code: opens this build in TestFlight" : "QR code: opens this page on a phone") : "";
  const rows = older.map((b) => `<li><div class="build-row-top"><strong>${esc(b.label)}</strong><span class="meta-mono">${esc([buildDay(b.date), ...(b.size !== null ? [buildSize(b.size)] : [])].join(" · "))}</span></div>
${b.notes ? `<p class="prose note">${esc(b.notes)}</p>` : ""}${buildAction(b, o, true) ? `<div class="build-actions">${buildAction(b, o, true)}</div>` : ""}${buildVerify(b, o)}</li>`).join("");
  return `<article class="build-card" id="build-${esc(platform)}"><header class="build-head">${buildGlyph(platform)}<span class="build-platform">${PLATFORM_LABEL[platform]}</span><span class="badge pass">Latest</span></header>
<div class="build-body"><div class="build-main"><h3 class="build-label">${esc(latest.label)}</h3><p class="meta-mono">${esc(facts)}</p>
${latest.notes ? `<p class="prose build-notes">${esc(latest.notes)}</p>` : ""}
<div class="build-actions">${buildAction(latest, o)}</div><p class="meta">${INSTALL_HINT[platform]}</p>
${buildVerify(latest, o)}</div>
${qr ? `<figure class="build-qr">${qr}<figcaption>${platform === "ios" ? "Scan to open in TestFlight" : "Scan to open on your phone"}</figcaption></figure>` : ""}</div>
${older.length ? `<details class="build-older"><summary>Older builds (${older.length})</summary><ul>${rows}</ul></details>` : ""}</article>`;
}
function buildsSection(list: SharedBuild[], o: RenderOptions) {
  if (!list.length) return "";
  // (the list comes newest first: each platform's first is its latest)
  const cards = BUILD_PLATFORMS.map((platform) => list.filter((b) => b.platform === platform)).filter((g) => g.length)
    .map((g) => buildCard(g[0].platform, g[0], g.slice(1), o)).join("");
  return `<section class="showcase" id="builds"><div class="wrap"><div class="sec-bar"><h2 class="sec-heading">App Builds</h2><span class="meta-mono">${plural(list.length, "build")}</span></div>
<div class="build-grid">${cards}</div></div></section>`;
}

/** The running note as people read it: its title and "Updated …" line left out (the card says who and when), its
 *  "## Now" and the like as small headings, the rest as written. */
function noteBody(text: string) {
  const lines = text.split("\n");
  if (/^# /.test(lines[0] ?? "")) lines.shift();
  if (/^Updated .{1,120}$/.test(lines[0] ?? "")) lines.shift();
  const out: string[] = [];
  let para: string[] = [];
  const flush = () => { const t = para.join("\n").trim(); if (t) out.push(`<p class="prose">${esc(t)}</p>`); para = []; };
  for (const line of lines) {
    const head = /^#{2,4} +(.+)$/.exec(line);
    if (head) { flush(); out.push(`<h3 class="note-head">${esc(head[1].trim())}</h3>`); } else para.push(line);
  }
  flush();
  return out.join("");
}

// ── The client portal ─────────────────────────────────────
// Where the project stands (five steps), what it's waiting on the client for, and sign-offs. A visitor reads all of it;
// one signed in with the collaborator PIN answers, sends a file, approves or asks for changes, with plain forms that post
// back to the link (no script). Every value is escaped.
const TICK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.8"/></svg>';
function stageStrip(stage: NonNullable<SharedProject["stage"]>) {
  const now = PORTAL_STAGES.indexOf(stage.stage);
  const steps = PORTAL_STAGES.map((id, i) => {
    const state = i < now ? "done" : i === now ? "current" : "next";
    const word = state === "done" ? "done" : state === "current" ? "where it is now" : "still to come";
    return `<li class="${state}"${state === "current" ? ' aria-current="step"' : ""}><span class="stage-dot" aria-hidden="true">${state === "done" ? TICK : i + 1}</span><span class="stage-name">${STAGE_LABELS[id]}</span><span class="sr">, ${word}</span></li>`;
  }).join("");
  return `<ol class="stage-strip" aria-label="Project progress">${steps}</ol>${stage.line ? `<p class="stage-line"><strong>${STAGE_LABELS[stage.stage]}:</strong> ${esc(stage.line)}</p>` : ""}`;
}
/** What a visitor sees above the items when they can't answer: how to get there. */
function portalLock(o: RenderOptions, what: string) {
  if (!o.base || (o.signIn === "open" && o.collaborator)) return "";
  const owner = esc(o.owner || "the owner");
  return o.signIn === "locked"
    ? `<p class="lock-note">Sign in with the collaborator PIN to ${what}. <a href="#access">Go to sign-in</a></p>`
    : `<p class="lock-note">To ${what}, ask ${owner} for a collaborator PIN for this link.</p>`;
}
const answeredLine = (by: string | null, at: string | null, verb: string) =>
  by ? `<p class="meta">${verb} by ${esc(typedName(by))}${at ? ` · ${esc(formatWhen(at))}` : ""}</p>` : "";
/** The round a form was drawn for: an answer for another round (the owner asked again meanwhile) is refused. */
const roundField = (round: string) => `<input type="hidden" name="round" value="${esc(round)}">`;
/** Before signing in, an item shows its question and whether it's answered, never the answer, the files or who sent
 *  them (the payload comes here without them: project-collab.ts sharedPortal). */
function waitingRow(w: SharedWaiting, o: RenderOptions) {
  const me = !!o.base && o.signIn === "open" && !!o.collaborator;
  const badge = w.status === "waiting" ? '<span class="badge wait">Waiting on you</span>' : w.status === "answered" ? '<span class="badge pass">Answered</span>' : '<span class="badge">Done</span>';
  const files = w.files.length ? `<ul class="sent-files" aria-label="Files sent">${w.files.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>` : "";
  const action = (step: string) => esc(`${o.base}/waiting/${w.id}/${step}`);
  const canAnswer = me && w.status === "waiting" && w.kind !== "file" && !w.answer;
  const canFile = me && w.status !== "done" && w.kind !== "answer" && w.files.length < 10;
  const fileForm = (label: string, quiet: boolean) => `<form method="post" action="${action("file")}" enctype="multipart/form-data">${roundField(w.roundId)}<label><span>${label} <span class="meta">(up to 25 MB)</span></span><input type="file" name="file" required></label><button${quiet ? ' class="quiet"' : ""}>Send File</button></form>`;
  // an item already answered keeps "send another file" folded away, so it never outshines what's still open
  const forms = [
    canAnswer ? `<form method="post" action="${action("answer")}">${roundField(w.roundId)}<label>Your answer<textarea name="answer" required maxlength="${WAITING_ANSWER_MAX}"></textarea></label><button>Send Answer</button></form>` : "",
    canFile && w.status === "answered" ? `<details class="more-file"><summary>Send another file</summary>${fileForm("Another file", true)}</details>` : "",
    canFile && w.status !== "answered" ? fileForm("Send a file", canAnswer) : "",
  ].filter(Boolean).join("");
  return `<div class="portal-row${w.status === "done" ? " is-done" : ""}" id="wait-${esc(w.id)}"><div class="row-top keep"><h3>${esc(w.title)}</h3>${badge}</div>
${w.detail ? `<p class="note">${esc(w.detail)}</p>` : ""}${w.answer ? `<p class="answer">${esc(w.answer)}</p>` : ""}${files}${answeredLine(w.answeredBy, w.answeredAt, w.status === "done" ? "Answered" : "Sent")}
${forms ? `<div class="portal-forms">${forms}</div>` : ""}</div>`;
}
function waitingSection(list: SharedWaiting[], o: RenderOptions) {
  // what still waits on the client first, then what they've answered; done ones folded away
  const open = [...list.filter((w) => w.status === "waiting"), ...list.filter((w) => w.status === "answered")], done = list.filter((w) => w.status === "done");
  const waiting = open.filter((w) => w.status === "waiting").length;
  return `<section class="portal-card" id="waiting" aria-labelledby="waiting-h"><div class="portal-head"><h2 id="waiting-h">Waiting on You</h2><span class="meta-mono">${waiting ? `${plural(waiting, "item")} open` : "All caught up"}</span></div>
${waiting ? portalLock(o, "reply or send files") : ""}${open.map((w) => waitingRow(w, o)).join("")}${!open.length ? '<div class="portal-row"><p class="meta">Nothing is waiting on you right now. Thank you.</p></div>' : ""}
${done.length ? `<details class="done-fold"><summary>Done (${done.length})</summary>${done.map((w) => waitingRow(w, o)).join("")}</details>` : ""}</section>`;
}
/** Where the thing to sign off is on this page (an app build, a site open for testing) or the link itself (only while
 *  it's still pinned and the link shows links: the payload carries its address only then). A link's address is never
 *  printed as words. */
function signoffTarget(s: SharedSignoff, o: RenderOptions) {
  const kind = SIGNOFF_TARGET_LABELS[s.targetType];
  let go = "";
  if (s.targetType === "link" && s.url) go = `<a href="${esc(s.url)}" rel="noreferrer noopener">Open the link</a>`;
  if (s.targetType === "build" && !s.changed && (o.builds ?? []).some((b) => b.id === s.targetId)) go = '<a href="#builds">See the build</a>';
  if (s.targetType === "site" && !s.changed) {
    const site = (o.sites ?? []).find((x) => x.name === s.targetId);
    if (site && o.base) go = `<a href="${esc(`${o.base}/site/${site.id}`)}">Open the preview</a>`;
  }
  return `<p class="target-line"><span class="badge">${kind}</span>${s.targetVersion && s.targetType !== "link" ? `<span>${esc(s.targetVersion)}</span>` : ""}${go}</p>`;
}
/** A build's exact file, for a signed-in visitor (the payload carries it only then), under the note and the buttons. */
const fingerprint = (s: SharedSignoff) => s.targetFingerprint
  ? `<details class="fp"><summary>Exact file</summary><p class="meta">The build up for sign-off has exactly this fingerprint.</p><code>${esc(s.targetFingerprint)}</code></details>` : "";
function signoffRow(s: SharedSignoff, o: RenderOptions) {
  const me = !!o.base && o.signIn === "open" && !!o.collaborator;
  const badge = s.status === "pending" ? '<span class="badge wait">Ready for you</span>' : s.status === "approved" ? '<span class="badge pass">Approved</span>' : '<span class="badge fail">Needs changes</span>';
  const action = (step: string) => esc(`${o.base}/signoffs/${s.id}/${step}`);
  // who decided and their note only for a signed-in visitor (the payload carries them only then)
  const by = s.decidedBy ? `By ${esc(typedName(s.decidedBy))} · ` : "";
  const when = esc(formatWhen(s.decidedAt ?? ""));
  const decided = s.status === "pending" ? "" : s.status === "approved"
    ? `<div class="stamp"><strong>${TICK}Approved</strong><span>${by}${when}</span></div>${s.responseNote ? `<p class="answer">${esc(s.responseNote)}</p>` : ""}`
    : `<div class="stamp changes"><strong>Changes asked for</strong><span>${by}${when}. ${esc(o.owner || "The owner")} will send a new version.</span></div>${s.responseNote ? `<p class="answer changes">${esc(s.responseNote)}</p>` : ""}`;
  const changed = s.status === "pending" && s.changed
    ? `<p class="target-note">This changed since it was sent for sign-off, or isn’t on this link right now. ${esc(o.owner || "The owner")} will send it again.</p>` : "";
  const forms = me && s.status === "pending" && !s.changed ? `<div class="decide">
<form method="post" action="${action("approve")}">${roundField(s.roundId)}<label><span>Note <span class="meta">(optional)</span></span><textarea name="note" maxlength="${SIGNOFF_NOTE_MAX}"></textarea></label><button class="approve">Approve</button></form>
<details><summary>Needs changes</summary><form method="post" action="${action("changes")}">${roundField(s.roundId)}<label>What needs to change?<textarea name="note" required maxlength="${SIGNOFF_NOTE_MAX}"></textarea></label><button class="changes">Send Changes</button></form></details></div>` : "";
  return `<div class="portal-row" id="signoff-${esc(s.id)}"><div class="row-top keep"><h3>${esc(s.title)}</h3>${badge}</div>
${signoffTarget(s, o)}${s.note ? `<p class="note">${esc(s.note)}</p>` : ""}${changed}${decided}${forms}${fingerprint(s)}</div>`;
}
const SIGNOFF_ORDER = { pending: 0, changes: 1, approved: 2 } as const;
function signoffSection(list: SharedSignoff[], o: RenderOptions) {
  const pending = list.filter((s) => s.status === "pending").length;
  // waiting on the client first, then what they sent back, then what they approved (each as it was)
  const ordered = [...list].sort((a, b) => SIGNOFF_ORDER[a.status] - SIGNOFF_ORDER[b.status]);
  return `<section class="portal-card" id="signoff" aria-labelledby="signoff-h"><div class="portal-head"><h2 id="signoff-h">Ready for Your Sign-Off</h2><span class="meta-mono">${pending ? `${plural(pending, "item")} to review` : "All signed off"}</span></div>
${pending ? portalLock(o, "approve or ask for changes") : ""}${ordered.map((s) => signoffRow(s, o)).join("")}</section>`;
}
function portalSection(payload: SharedProject, o: RenderOptions) {
  const waiting = payload.waiting?.length ? waitingSection(payload.waiting, o) : "";
  const signoffs = payload.signoffs?.length ? signoffSection(payload.signoffs, o) : "";
  if (!waiting && !signoffs) return "";
  return `<section class="portal" aria-label="What we need from you"><div class="wrap portal-grid${waiting && signoffs ? " two" : ""}">${waiting}${signoffs}</div></section>`;
}

// ── Quotes and invoices (Share Portal Phase 2): only for a visitor signed in with the PIN, while the link shows them ──
const money = (n: number) => `$${(Math.round(n * 100) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const BILL_BADGE: Record<string, string> = { paid: "pass", accepted: "pass", invoiced: "pass", overdue: "fail", declined: "fail" };
const billDay = (date: string | null) => date ? formatWhen(`${date}T12:00:00Z`, false) : "";
function billingCard(d: SharedBillingDoc, base: string) {
  const kind = d.kind === "invoice" ? "Invoice" : "Quote";
  const dates = [["Issued", billDay(d.issued)], [d.kind === "invoice" ? "Due" : "Good until", billDay(d.until)]].filter(([, v]) => v);
  const lines = d.items.map((i) => `<tr><td>${esc(i.desc)}<span class="bl-sub">${esc(`${i.qty} × ${money(i.rate)}`)}</span></td><td class="bl-n">${esc(String(i.qty))}</td><td class="bl-n">${money(i.rate)}</td><td>${money(i.total)}</td></tr>`).join("");
  const foot = [...(d.tax ? [["Subtotal", d.subtotal], [`Tax${d.taxRate ? ` (${d.taxRate}%)` : ""}`, d.tax]] : []), ["Total", d.total]] as [string, number][];
  const pay = d.pay;
  const ways = [
    d.payUrl ? `<a class="btn" href="${esc(d.payUrl)}" rel="noreferrer noopener" target="_blank">Pay by Card</a>` : "",
    pay?.venmo ? `<a class="btn quiet" href="${esc(pay.venmo)}" rel="noreferrer noopener" target="_blank">Pay with Venmo</a>` : "",
    pay?.zelle ? `<a class="btn quiet" href="${esc(pay.zelle)}" rel="noreferrer noopener" target="_blank">Pay with Zelle</a>` : "",
  ].filter(Boolean).join("");
  const qrs = pay ? (["venmo", "zelle"] as const).filter((w) => pay[w]).map((w) => `<figure><img src="${esc(`${base}/billing/qr/${w}`)}" alt="${w === "venmo" ? "Venmo" : "Zelle"} QR code" width="152" height="152"><figcaption>${w === "venmo" ? "Venmo" : "Zelle"}</figcaption></figure>`).join("") : "";
  const payBlock = ways || qrs ? `<div class="bill-pay">${ways ? `<div class="pay-ways">${ways}</div>` : ""}${qrs ? `<div class="pay-qr pay-qr-wide">${qrs}</div><details class="pay-qr-narrow"><summary>Show QR code</summary><div class="pay-qr">${qrs}</div></details>` : ""}</div>` : "";
  return `<article class="bill-card"><div class="bill-head"><div><p class="bill-kind">${kind}</p><h3 class="bill-num">${esc(d.number)}</h3></div><span class="badge ${BILL_BADGE[d.status] ?? "left"}">${esc(BILLING_STATUS_LABELS[d.status as keyof typeof BILLING_STATUS_LABELS] ?? d.status)}</span></div>
${dates.length ? `<p class="bill-dates">${dates.map(([k, v]) => `<span>${k} <strong>${esc(v)}</strong></span>`).join("")}</p>` : ""}
<table class="bill-lines"><thead><tr><th scope="col">Item</th><th scope="col" class="bl-n">Qty</th><th scope="col" class="bl-n">Rate</th><th scope="col">Amount</th></tr></thead><tbody>${lines}</tbody>
<tfoot>${foot.map(([k, v]) => `<tr${k === "Total" ? ' class="total"' : ""}><td>${esc(k)}</td><td class="bl-n"></td><td class="bl-n"></td><td>${money(v)}</td></tr>`).join("")}</tfoot></table>${payBlock}</article>`;
}
function billingSection(docs: SharedBillingDoc[], base: string) {
  return `<section class="bill" id="billing"><div class="wrap"><div class="sec-bar"><h2 class="sec-heading">Quotes &amp; Invoices</h2><span class="meta-mono">${plural(docs.length, "document")}</span></div>
<div class="bill-grid">${docs.map((d) => billingCard(d, base)).join("")}</div></div></section>`;
}

// ── The Security Check (server/project-security.ts): only for a visitor signed in with the PIN, while the link shows it ──
const SECURITY_BADGE: Record<SecurityStatus, string> = { pass: "pass", warn: "left", fail: "fail", unknown: "left" };
const securityTop = (s: SharedSecurity) => `<div class="sheet-row"><div class="row-top"><h3>${esc(s.site)}</h3><span class="badge ${s.score !== null && s.score >= 75 ? "pass" : "left"}">${esc(s.band)}</span></div>
<p class="note">${esc([scoreWords(s), changeWords(s, s.change)].filter(Boolean).join(" · "))}</p>${s.score === null ? "" : `<span class="meter" aria-hidden="true"><span class="${s.score >= 75 ? "m-pass" : "m-warn"} w${Math.round(s.score / 5) * 5}"></span></span>`}<p class="meta-mono">Checked ${esc(formatWhen(s.at))}</p></div>`;
const securityWhy = (f: SecurityFix) => `<p class="note">${esc(`${f.wrong} ${f.do}`)}</p>
<p class="meta-mono">${esc(fixBy(f))}</p><div class="tech"><p class="meta">For whoever runs the site</p><code>${esc(f.tech)}</code></div>`;
/** Written out in the report; on the page a line that opens. */
const securityFix = (f: SecurityFix, open: boolean) => `<div class="sheet-row">${open ? `<h3>${esc(f.title)}</h3>${securityWhy(f)}` : `<details class="fold"><summary class="add-sum">${esc(f.title)}</summary><div class="fold-in">${securityWhy(f)}</div></details>`}</div>`;
/** Everything that was looked at, by part. */
const securityList = (s: SharedSecurity) => byGroup(s.items).map(([group, items]) => `<div class="check-body"><h4>${esc(group)}</h4><ul class="bullets">${items.map((c) =>
  `<li>${esc(c.label)} <span class="badge ${SECURITY_BADGE[c.status]}">${esc(STATUS_WORDS[c.status])}</span></li>`).join("")}</ul></div>`).join("");
function securitySection(s: SharedSecurity) {
  return section("Security Check", esc(fixWords(s)), [securityTop(s), ...s.fixes.map((f) => securityFix(f, false)),
    `<div class="sheet-row"><details class="fold"><summary class="add-sum">Everything that was checked</summary><div class="fold-in">${securityList(s)}</div></details><p class="meta">${esc(SECURITY_SCOPE)}</p></div>`], "", "security");
}
/** What got better or worse, in the words the list below has for it. */
const changed = (labels: string[]) => `<ul class="bullets">${labels.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`;
/** The report the owner saves in the project's Docs: one page that needs nothing else, in the look projects are shared in. */
export function renderSecurityReport(s: SharedSecurity & { project: string; owner: string }): string {
  const brand = shareBrand();
  const body = `${topbar(brand, "Security Check", "")}<main class="wrap body-grid"><div class="col-stack"><div><p class="hero-kicker">${esc(s.project)}</p><h1 class="file-name">Security Check</h1>
<p class="hero-brief">${esc(SECURITY_SCOPE)}</p></div>
${section("The Score", "", [securityTop(s), ...(s.change?.better.length ? [`<div class="sheet-row"><h3>Better Than Last Time</h3>${changed(s.change.better)}</div>`] : []),
    ...(s.change?.worse.length ? [`<div class="sheet-row"><h3>Slipped Since Last Time</h3>${changed(s.change.worse)}</div>`] : [])], "", "score")}
${section("What to Fix", s.fixes.length ? "Biggest difference first" : "", s.fixes.map((f) => securityFix(f, true)), "Nothing to fix. Check again in a few months: certificates run out and settings change.", "fixes")}
${section("Everything That Was Checked", plural(s.items.length, "check"), [`<div class="sheet-row">${securityList(s)}</div>`], "", "all")}</div></main>${footer(brand, s.owner)}`;
  return document(`Security Check: ${s.site}`, body, { brand }).html;
}

// ── The project page ──────────────────────────────────────
export function renderShare(payload: SharedProject, o: RenderOptions = {}): SharePage {
  const brand = o.brand ?? shareBrand();
  const { project, links, tasks, checks, sharedFiles, decisions, comments } = payload;
  const status = { active: "Active", paused: "Paused", done: "Done" }[project.status];
  const signedIn = !!o.base && o.signIn === "open" && !!o.collaborator;
  const locked = !!o.base && o.signIn === "locked";
  const labels = targetLabels(payload);
  const owner = o.owner || "the owner";

  const who = signedIn ? `<span class="who-pill">${esc(o.collaborator!)}</span>` : locked ? '<a class="who-pill cta" href="#access">Sign in with PIN &darr;</a>' : "";
  const flash = o.flash ? `<div class="wrap"><p class="flash${o.flash.error ? " error" : ""}" role="${o.flash.error ? "alert" : "status"}">${esc(o.flash.text)}</p></div>` : "";

  // the jump chips: one per part of the project this link shows, with what's in it
  const openTasks = tasks?.filter((t) => t.status !== "done").length ?? 0;
  const passed = (checks ?? []).reduce((n, c) => n + c.counts.passed, 0), total = (checks ?? []).reduce((n, c) => n + c.counts.total, 0);
  const general = comments?.filter((c) => c.targetType !== "check");
  const sites = o.base ? o.sites ?? [] : [];
  const lives = o.base ? o.lives ?? [] : [];
  // quotes and invoices only ever on a live page for someone signed in (the payload has them only then, too)
  const bills = signedIn && o.base ? payload.billing ?? [] : [];
  const appBuilds = o.base ? o.builds ?? [] : [];
  const waitingOpen = payload.waiting?.filter((w) => w.status === "waiting").length ?? 0;
  const signoffsOpen = payload.signoffs?.filter((x) => x.status === "pending").length ?? 0;
  const chips = [
    payload.waiting?.length && ["waiting", "Waiting on you", String(waitingOpen)],
    payload.signoffs?.length && ["signoff", "Sign-off", signoffsOpen ? `${signoffsOpen} to review` : "Done"],
    bills.length && ["billing", "Billing", String(bills.length)],
    appBuilds.length && ["builds", "Builds", String(appBuilds.length)],
    (sites.length + lives.length) && ["sites", "Sites", String(sites.length + lives.length)],
    sharedFiles && ["files", "Files", String(sharedFiles.length)],
    tasks && ["tasks", "Tasks", `${openTasks} open`],
    checks && ["checks", "Checks", total ? `${passed}/${total}` : "0"],
    links && ["links", "Links", String(links.length)],
    signedIn && payload.security && ["security", "Security", payload.security.score === null ? "—" : String(payload.security.score)],
    decisions && ["decisions", "Decisions", String(decisions.length)],
    general && ["comments", "Comments", String(general.length)],
  ].filter(Boolean) as [string, string, string][];
  const nav = chips.length ? `<nav class="pill-nav" aria-label="Jump to a section">${chips.map(([id, label, n]) => `<a class="pill-link" href="#${id}">${label} <span class="pill-count">${esc(n)}</span></a>`).join("")}</nav>` : "";

  const leftOff = payload.note === undefined ? "" : `<section class="left-off-card" id="left-off"><div class="left-off-top"><h2 class="left-off-label">Where We Left Off</h2>${payload.note
    ? `<span class="meta-mono">${payload.note.updatedBy ? `${esc(payload.note.updatedBy)} · ` : ""}${esc(formatWhen(payload.note.updatedAt))}${payload.note.cut ? " · Shortened" : ""}</span></div>${noteBody(payload.note.text)}`
    : '</div><p class="meta">Nothing written yet.</p>'}</section>`;
  const hero = `<section class="hero"><div class="wrap hero-grid${leftOff ? " two" : ""}"><div><p class="hero-kicker">Shared by ${esc(brand.name)}</p><h1>${esc(project.name)}</h1>
${project.brief ? `<p class="hero-brief">${esc(project.brief)}</p>` : ""}${payload.stage ? stageStrip(payload.stage) : ""}${nav}</div>${leftOff}</div></section>`;

  const upload = signedIn && sharedFiles ? `<form class="upload-strip" method="post" action="${esc(o.base + "/upload")}" enctype="multipart/form-data">
<span class="meta-mono">Upload to Shared / Inbox · Up to 25 MB · Never replaces a file</span>
<div class="upload-grid"><label>Add a file for ${esc(owner)}<input type="file" name="file" required></label><button>Upload File</button></div></form>` : "";
  const files = sharedFiles ? `<section class="showcase" id="files"><div class="wrap"><div class="sec-bar"><h2 class="sec-heading">Shared Files</h2><span class="meta-mono">${plural(sharedFiles.length, "file")}</span></div>
${sharedFiles.length ? fileGallery(sharedFiles, o) : '<p class="empty">No shared files yet.</p>'}${upload}</div></section>` : "";

  // sites open for testing: each opens on its own preview page (and from there in a frame, or a tab of its own)
  const liveCards = lives.map((l) => {
    const to = esc(`${o.base}/live/${l.id}`);
    return `<article class="deliverable"><a class="deliv-stage plain" href="${to}" aria-label="${esc(`Open Preview of ${l.title}`)}">${SITE_GLYPH}<span class="corner-chip">Live site</span></a>
<div class="deliv-info"><p class="folder">${esc(l.host)}</p><h3 class="deliv-title">${esc(l.title)}</h3>
<div class="deliv-foot"><span class="meta-mono">Live on the web</span><div class="deliv-btns"><a class="btn sm" href="${to}">Open Preview</a></div></div></div></article>`;
  }).join("");
  const testing = sites.length + lives.length ? `<section class="showcase" id="sites"><div class="wrap"><div class="sec-bar"><h2 class="sec-heading">Sites to Test</h2><span class="meta-mono">${plural(sites.length + lives.length, "site")}</span></div>
<div class="gallery-grid">${liveCards}${sites.map((site) => {
    const to = esc(`${o.base}/site/${site.id}`);
    return `<article class="deliverable"><a class="deliv-stage plain" href="${to}" aria-label="${esc(`Open Preview of ${siteTitle(site.name)}`)}">${SITE_GLYPH}<span class="corner-chip">Website</span></a>
<div class="deliv-info"><p class="folder">Live preview</p><h3 class="deliv-title">${esc(siteTitle(site.name))}</h3>
<div class="deliv-foot"><span class="meta-mono">Open until ${esc(formatUntil(site.until))}</span><div class="deliv-btns"><a class="btn sm" href="${to}">Open Preview</a></div></div></div></article>`;
  }).join("")}</div></div></section>` : "";

  const access = !o.base || !o.signIn || o.signIn === "off" ? "" : signedIn
    ? `<section class="access-card signin signed" id="access" aria-label="Collaborator access"><div class="row-top"><span class="meta-mono">Collaborator Access</span>
<form method="post" action="${esc(o.base + "/sign-out")}"><button class="quiet">Sign Out</button></form></div>
<p>Signed in as <strong>${esc(o.collaborator!)}</strong>. You can ${payload.waiting?.length || payload.signoffs?.length ? "reply to what’s waiting on you, sign off, " : ""}work on tasks, add files and post comments.</p>
<details class="ping"><summary>Share an Update with ${esc(o.owner || "the Owner")}</summary><form method="post" action="${esc(o.base + "/ping")}">
<label>What do you want them to look at?<input name="message" required maxlength="300"></label>
<label><span>Link <span class="meta">(optional)</span></span><input name="url" type="url" maxlength="2048" placeholder="https://"></label>
<button>Send Update</button><p class="meta">Goes to ${esc(owner)} only. Routine edits stay quiet.</p></form></details></section>`
    : `<section class="access-card signin pin-open" id="access" aria-label="Collaborator Sign-In"><h2 class="meta-mono">Collaborator Sign-In</h2>
<p class="meta">Enter your name and the PIN from ${esc(owner)} to ${payload.waiting?.length || payload.signoffs?.length ? "reply, sign off, " : ""}add files, work on tasks and post comments.</p>
${o.pinError ? `<p class="pin-error" role="alert">${esc(o.pinError)}</p>` : ""}<form method="post" action="${esc(o.base + "/sign-in#access")}"><label>Your name<input name="name" required maxlength="60" autocomplete="name"></label>
<label>PIN<input name="pin" type="password" required minlength="6" maxlength="64" autocomplete="current-password"></label>
<button>Sign In</button></form></section>`;

  // open high-priority tasks first, then the other open ones, done last (each as they were)
  const rank = (t: NonNullable<typeof tasks>[number]) => t.status === "done" ? 2 : t.priority === "high" ? 0 : 1;
  const taskList = tasks && section("Project Tasks", `${openTasks} open`, [...tasks].sort((x, y) => rank(x) - rank(y)).map((task) => taskRow(task, o)), "No tasks yet.", "tasks", "", "",
    signedIn ? `<div class="sheet-row inset"><details><summary class="add-sum">+ Add a New Task</summary><form method="post" action="${esc(o.base + "/tasks")}"><label>New task<input name="title" required maxlength="180"></label>
<label><span>Note <span class="meta">(optional)</span></span><textarea name="note" maxlength="2000"></textarea></label><button>Add Task</button></form></details></div>` : "");
  const repo = payload.repo ? `<p class="repo"><span class="badge">Repo</span><a href="${esc(payload.repo)}" rel="noreferrer noopener">${esc(payload.repo.replace(/^https:\/\//, ""))}</a></p>` : "";
  const pinned = links && section("Pinned Artifacts &amp; Links", plural(links.length, "link"), links.map((link) => `<div class="sheet-row"><div class="row-top keep">
<h3><a href="${esc(link.url)}" rel="noreferrer noopener">${esc(link.title)}</a></h3><span class="badge">${LINK_LABELS[link.kind]}</span></div>${note(link.note)}${addedBy(link.author, link.createdBy ?? "", "")}</div>`),
  "No pinned links yet.", "links", repo ? `<div class="sec-bar">${repo}</div>` : "");
  const progress = checks && section("Build Checks", total ? `${passed} of ${total} passed` : "", checks.map((run) => checkCard(run, payload, o, labels)), "No build checks yet.", "checks");
  const settled = decisions && section("Decisions", `${decisions.length} logged`, decisions.map((d) => `<div class="sheet-row"><h3>${esc(d.title)}</h3>${d.rationale ? `<p class="prose note">${esc(d.rationale)}</p>` : ""}
<p class="meta-mono">${d.decidedBy ? `Decided by ${esc(d.author?.via === "link" ? typedName(d.decidedBy) : d.decidedBy)} · ` : ""}${esc(formatWhen(d.createdAt, false))}</p>${addedBy(d.author, d.decidedBy, d.createdAt)}</div>`), "No decisions logged yet.", "decisions");
  // each pinned note's page, opened from its comment (C7): the sites open for testing, the live links the link shows
  const pages = new Map<string, string>(o.base ? [...(o.sites ?? []).map((x) => [`site:${x.name}`, `${o.base}/site/${x.id}`] as [string, string]),
    ...(o.lives ?? []).map((x) => [`url:${x.id}`, `${o.base}/live/${x.id}`] as [string, string])] : []);
  const talk = general && section("Comments", plural(general.length, "comment"), general.map((c) => commentRow(c, labels, checks ?? [], undefined, o.base, pages)), "No comments yet.", "comments", "",
    signedIn ? `<div class="sheet-row inset"><form method="post" action="${esc(o.base + "/comments")}">
<label>Comment<textarea name="body" required maxlength="2000"></textarea></label>
<label>About<select name="target"><option value="project">The whole project</option>${[...labels].map(([key, label]) => `<option value="${esc(key)}">${esc(label)}</option>`).join("")}</select></label>
<label class="tick"><input type="checkbox" name="notify" value="owner"> Also tell ${esc(owner)}</label>
<button>Post Comment</button></form></div>` : "");

  // the Security Check only ever for someone signed in (the payload has it only then, too)
  const locks = signedIn && payload.security ? securitySection(payload.security) : "";
  const main = [pinned, progress, locks, settled, talk].filter(Boolean).join("");
  const side = access + (taskList ?? "");
  const rest = main || side ? `<div class="wrap body-grid${main && side ? " two" : ""}">${main ? `<main class="col-stack">${main}</main>` : ""}${side ? `<aside class="col-stack" aria-label="Tasks and collaborator access">${side}</aside>` : ""}</div>` : "";

  return document(project.name, topbar(brand, "Shared Project", `<span class="status-pill ${project.status}"><span class="status-dot" aria-hidden="true"></span>${status}</span>${who}`, o.base)
    + flash + hero + portalSection(payload, o) + (bills.length ? billingSection(bills, o.base!) : "") + buildsSection(appBuilds, o) + testing + files + rest + footer(brand, owner), { brand, base: o.base });
}

/** When a test run ends, as people read it, with the time zone it's told in (the owner's). */
export function formatUntil(iso: string) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return at.toLocaleString("en-US", { timeZone: config.jot.timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
}

const DEVICE_GLYPH: Record<(typeof DEVICES)[number]["id"], string> = {
  phone: '<rect x="10" y="4" width="12" height="24" rx="2"/><path d="M15 24h2"/>',
  tablet: '<rect x="7" y="4" width="18" height="24" rx="2"/><path d="M15 24h2"/>',
  desktop: '<rect x="4" y="6" width="24" height="16" rx="1"/><path d="M12 27h8M16 22v5"/>',
};

/** What a review page knows about pinned notes: the link has no PIN ("off"), the visitor hasn't signed in ("locked"), or
 *  they have ("open": the page's script lists the notes and lets them leave one). `target` is "site:<folder>" or
 *  "url:<link id>". */
export type ReviewOptions = { state: "off" | "locked" | "open"; who: string | null; target: string; tasks?: boolean; voice?: boolean };

const SHOWCASE_GLYPH = '<svg class="glyph" viewBox="0 0 32 32" aria-hidden="true"><rect x="11" y="4" width="11" height="22" rx="2" transform="rotate(-12 16 15)"/><path d="M6 28h20"/></svg>';
const PIN_GLYPH = '<svg class="glyph" viewBox="0 0 32 32" aria-hidden="true"><path d="M16 29s9-8.6 9-15a9 9 0 0 0-18 0c0 6.4 9 15 9 15z"/><circle cx="16" cy="14" r="3"/></svg>';

/** The frame, the screen-size switch and (with a PIN on the link) everything click-to-pin needs, laid out for the page's
 *  one script (share-review.js). The radio buttons and the frame work with no script at all; the script only adds the
 *  Comment, 3D Showcase and voice note controls, which stay hidden without it, and sizes the frame as the OS does (each
 *  screen size at its true width and height, shrunk to fit), so a note lands where it was left on either side.
 *  `live`: a live site on the web, framed in a sandbox (no top navigation, no full screen). `framed` false: its address
 *  didn't pass the check when the page opened, so it isn't framed at all (Open Full Tab only). */
function reviewBody(src: string, title: string, tab: (label: string, cls?: string) => string, base: string, r: ReviewOptions | undefined, owner: string,
  frame: { live?: boolean; framed?: boolean } = {}) {
  const state = r?.state ?? "off";
  const voice = r?.voice !== false, tasks = r?.tasks !== false;
  const lockedNote = state === "locked"
    ? `<p class="rv-locked">${PIN_GLYPH}<span>Pinned notes are for collaborators.</span><a href="${esc(base)}#access">Sign in to leave pinned notes</a></p>`
    : state === "off" ? `<p class="rv-locked">${PIN_GLYPH}<span>Pinned notes open once ${esc(owner)} sets a collaborator PIN on this link.</span></p>` : "";
  const recorder = voice ? `<div class="rec" id="rv-rec"><div class="rec-row"><span class="rec-dot" id="rv-rec-dot" hidden></span><span class="rec-time" id="rv-rec-time">Voice note · up to ${VOICE_SECONDS} s</span></div>
<div class="rec-row"><button type="button" class="btn sm quiet" id="rv-rec-start">Record Voice Note</button><button type="button" class="btn sm" id="rv-rec-stop" hidden>Stop</button><button type="button" class="btn sm quiet" id="rv-rec-again" hidden>Re-record</button><button type="button" class="btn sm quiet" id="rv-rec-drop" hidden>Remove</button></div>
<audio id="rv-rec-audio" controls hidden></audio><p class="rec-note" id="rv-rec-note"></p></div>` : "";
  const composer = state === "open" ? `<form class="pin-composer" id="rv-compose" hidden aria-labelledby="rv-compose-h">
<h2 id="rv-compose-h">Leave a Note</h2><p class="pin-where" id="rv-where"></p>
<label>What should change here?<textarea name="body" maxlength="${PIN_BODY_MAX}" rows="3"></textarea></label>
${recorder}${tasks ? `<label class="tick"><input type="checkbox" name="task" value="1"> Also add to Tasks</label>` : ""}
<p class="rv-say" id="rv-say" role="status" aria-live="polite"></p>
<div class="composer-btns"><button class="btn" type="submit" id="rv-save">Save Note</button><button class="btn quiet" type="button" id="rv-cancel">Cancel</button></div></form>` : "";
  const framed = frame.framed !== false;
  // a live site runs in a sandbox: its own scripts and forms, never this page's window, a full screen or the microphone
  const iframe = framed ? `<iframe src="${esc(src)}" title="${esc(title)}" loading="lazy" referrerpolicy="no-referrer"${frame.live
    ? ' sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox" allow=""' : ' allow="fullscreen"'}></iframe>` : "";
  const stage = framed ? `<div class="rv-area"><div class="site-stage" id="rv-stage"><div class="rv-wrap" id="rv-wrap">${iframe}<div class="pin-layer" id="rv-layer" role="group" aria-label="Pinned notes on the page"></div></div></div>${composer}</div>
<p class="meta site-hint">Not loading? Some sites only open in a tab of their own: <a href="${esc(src)}" target="_blank" rel="noopener noreferrer">open it in a full tab</a>.</p>`
    : `<div class="site-solo"><p>This site can’t be shown inside this page right now, so it opens in its own tab.</p>${tab("Open Site")}</div>`;
  return `<section class="review" id="review" data-base="${esc(base)}" data-target="${esc(r?.target ?? "")}" data-state="${state}" data-seconds="${VOICE_SECONDS}" data-voice="${voice ? "on" : "off"}">
<span class="sr" id="site-size-label">Screen size</span>${DEVICES.map((d) => `<input class="sr" type="radio" name="size" id="dev-${d.id}" value="${d.id}" aria-describedby="site-size-label"${d.id === "desktop" ? " checked" : ""}>`).join("")}
<div class="site-bar"><div class="seg">${DEVICES.map((d) => `<label for="dev-${d.id}"><svg class="glyph" viewBox="0 0 32 32" aria-hidden="true">${DEVICE_GLYPH[d.id]}</svg>${d.label}</label>`).join("")}</div>
<div class="rv-tools">${framed ? `<button type="button" class="btn sm quiet rv-toggle" id="rv-showcase" aria-pressed="false" hidden>${SHOWCASE_GLYPH}3D Showcase</button>` : ""}${state === "open" && framed ? `<button type="button" class="btn sm quiet rv-toggle" id="rv-pin" aria-pressed="false" hidden>${PIN_GLYPH}Comment</button>` : ""}${tab("Open Full Tab", "btn sm quiet")}</div></div>
<div class="rv-tilt" id="rv-tilt" hidden><span class="meta-mono">Angle</span><button type="button" class="btn sm quiet" data-tilt="front">Front</button><button type="button" class="btn sm quiet" data-tilt="left">Left</button><button type="button" class="btn sm quiet" data-tilt="right">Right</button><button type="button" class="btn sm quiet" data-tilt="reset">Reset</button><span class="meta">Drag the phone to tilt it.</span></div>
${lockedNote}
${stage}
<div class="site-solo site-narrow"><p>On a phone, this site works best in its own tab.${state === "open" ? " Leave a note here: it goes with the phone size, without a spot." : ""}</p><div class="deliv-btns">${tab("Open Site")}${state === "open" ? '<button type="button" class="btn quiet" id="rv-leave" hidden>Leave a Note</button>' : ""}</div></div>
${state === "open" && !framed ? composer : ""}
${state === "open" ? '<section class="rv-notes" id="rv-notes" hidden aria-labelledby="rv-notes-h"><h2 id="rv-notes-h">Pinned Notes</h2><ol class="pin-list" id="rv-list"></ol></section>' : ""}
</section><script src="${esc(base)}/preview.js" defer></script>`;
}

/** A pinned link the owner set to preview (a live site on the web): its review page. The site is framed from its own
 *  address, which the page's policy names exactly, in a sandbox; its name is checked again when the page opens
 *  (`framed` false: it didn't pass just now, so Open Full Tab only). Whether a site lets itself be framed can't be known
 *  from here, so a tab of its own is always offered beside it. */
export function renderLivePage(link: { id: string; title: string; url: string; project: string },
  href: { base: string; back: string; review?: ReviewOptions; framed?: boolean }, owner = "the owner", brand = shareBrand()): SharePage {
  const origin = URL.parse(link.url)?.origin ?? "";
  const framed = href.framed !== false;
  const tab = (label: string, cls = "btn") => `<a class="${cls}" href="${esc(link.url)}" target="_blank" rel="noopener noreferrer">${OUT_GLYPH}${label}</a>`;
  return document(link.title, topbar(brand, link.project, `<a class="who-pill back" href="${esc(href.back)}">&larr; Project</a>`, href.base)
    + `<main class="wrap viewer-shell"><div class="viewer-head"><a class="back-crumb" href="${esc(href.back)}">&larr; ${esc(`${link.project} / Sites to Test`)}</a>
<h1 class="file-name">${esc(link.title)}</h1><p class="meta-mono">Live site · ${esc(URL.parse(link.url)?.host ?? "")}</p></div>
${reviewBody(link.url, link.title, tab, href.base, href.review, owner, { live: true, framed })}
<div class="viewer-foot site-foot"><p class="meta">Shared by <strong>${esc(brand.name)}</strong>. Pinned notes stay with this project.</p><div class="deliv-btns"><a class="btn quiet" href="${esc(href.back)}">Back to Project</a></div></div></main>`
    + footer(brand, owner), { brand, base: href.base, view: true, frames: framed ? origin : undefined, script: true });
}

/** A site open for testing: its preview page. The site itself runs on a web address of its own (`site.origin`), shown
 *  here in a frame at a phone's, a tablet's or a desktop's size (three radio buttons, no script), or in a tab of its
 *  own. A site that refuses to be shown inside another page is never framed: it gets the tab only. `go` is the link's
 *  own way in (it hands the browser a fresh grant and sends it on). */
export function renderSitePage(site: SharedSite & { origin: string; frames: boolean; project: string },
  href: { base: string; go: string; back: string; review?: ReviewOptions }, owner = "the owner", brand = shareBrand()): SharePage {
  const title = siteTitle(site.name), go = esc(href.go);
  const tab = (label: string, cls = "btn") => `<a class="${cls}" href="${go}" target="_blank" rel="noopener">${OUT_GLYPH}${label}</a>`;
  const review = !!href.review && site.frames;
  const body = review ? reviewBody(href.go, title, tab, href.base, href.review, owner) : site.frames
    ? `<span class="sr" id="site-size-label">Screen size</span>${DEVICES.map((d) => `<input class="sr" type="radio" name="size" id="dev-${d.id}" aria-describedby="site-size-label"${d.id === "desktop" ? " checked" : ""}>`).join("")}
<div class="site-bar"><div class="seg">${DEVICES.map((d) => `<label for="dev-${d.id}"><svg class="glyph" viewBox="0 0 32 32" aria-hidden="true">${DEVICE_GLYPH[d.id]}</svg>${d.label}</label>`).join("")}</div>${tab("Open Full Tab", "btn sm quiet")}</div>
<div class="site-stage"><iframe src="${go}" title="${esc(title)}" loading="lazy" referrerpolicy="no-referrer" allow="fullscreen"></iframe></div>
<p class="meta site-hint">Not loading? Some sites only open in a tab of their own: <a href="${go}" target="_blank" rel="noopener">open it in a full tab</a>.</p>
<div class="site-solo site-narrow"><p>On a phone, this site works best in its own tab.</p>${tab("Open Site")}</div>`
    : `<div class="site-solo"><p>This site doesn’t let itself be shown inside another page, so it opens in its own tab.</p>${tab("Open Site")}</div>`;
  return document(title, topbar(brand, site.project, `<a class="who-pill back" href="${esc(href.back)}">&larr; Project</a>`, href.base)
    + `<main class="wrap viewer-shell"><div class="viewer-head"><a class="back-crumb" href="${esc(href.back)}">&larr; ${esc(`${site.project} / Sites to Test`)}</a>
<h1 class="file-name">${esc(title)}</h1><p class="meta-mono">Website · Open until ${esc(formatUntil(site.until))}</p></div>
${body}
<div class="viewer-foot site-foot"><p class="meta">Shared by <strong>${esc(brand.name)}</strong>. The preview stops when its time is up.</p><div class="deliv-btns"><a class="btn quiet" href="${esc(href.back)}">Back to Project</a></div></div></main>`
    + footer(brand, owner), { brand, base: href.base, view: true, frames: site.frames ? site.origin : undefined, script: review });
}

/** One shared file, looked at in place. A page made by an AI runs in a sealed frame; anything can still be downloaded. */
export function renderPreview(file: { name: string; kind: Exclude<FileKind, "file">; size: number; folder?: string; project?: string; duration?: number | null },
  href: { raw: string; download: string; back: string; base?: string; poster?: string }, owner = "the owner", brand = shareBrand()): SharePage {
  const raw = esc(href.raw), name = esc(file.name);
  const view = {
    image: `<div class="video-frame light"><img src="${raw}" alt="${name}"></div>`,
    // the card's still as its first frame, so the player isn't a spinner on black until the video loads
    video: `<div class="video-frame"><video controls preload="metadata" playsinline${href.poster ? ` poster="${esc(href.poster)}"` : ""} src="${raw}"></video></div>`,
    audio: `<div class="video-frame"><audio controls preload="metadata" src="${raw}"></audio></div>`,
    pdf: `<div class="video-frame"><iframe src="${raw}" title="${name}"></iframe></div>`,
    html: `<div class="video-frame"><iframe src="${raw}" title="${name}" sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer"></iframe></div>
<p class="meta">This interactive page runs in a sealed box: it can’t reach the internet, your sign-ins or the rest of this project.</p>`,
  }[file.kind];
  const where = [file.project, file.folder ? folderLabel(file.folder) : ""].filter(Boolean).join(" / ");
  const facts = [KIND_LABELS[file.kind], formatBytes(file.size), ...(file.duration ? [formatDuration(file.duration)] : [])].join(" · ");
  return document(file.name, topbar(brand, file.project ?? "Shared Project", `<a class="who-pill back" href="${esc(href.back)}">&larr; Project</a>`, href.base)
    + `<main class="wrap viewer-shell"><div class="viewer-head"><a class="back-crumb" href="${esc(href.back)}">&larr; ${esc(where || "Back to the project")}</a>
${titled(file.name, "h1", "file-name")}<p class="meta-mono">${esc(facts)}</p></div>
${view}
<div class="viewer-foot"><p class="meta">Shared by <strong>${esc(brand.name)}</strong></p><div class="deliv-btns"><a class="btn" href="${esc(href.download)}" download>Download</a><a class="btn quiet" href="${esc(href.back)}">All Shared Files</a></div></div></main>`
    + footer(brand, owner), { brand, base: href.base, view: true });
}

/** A page with no project behind it (a link that isn't one, or one that has ended) or a refusal: plain, unbranded, naming
 *  no OS and nobody, since whoever holds a dead link shouldn't learn whose it was. */
export function shareMessage(message: string): SharePage {
  return document(message, `<main class="wrap message"><h1 class="file-name">${esc(message)}</h1><p class="hero-brief">Ask the person who shared it for a current link.</p></main>`,
    { brand: neutralBrand() });
}

// ── Signing in from ChatGPT or Claude (server/project-ai-oauth.ts) ──
/** What an app is called in a sentence, and who reads what it's shown. */
const AI_MAKER: Record<string, string> = { Claude: "Anthropic, the company behind Claude", ChatGPT: "OpenAI, the company behind ChatGPT" };
type AiGate = { app: string; local: boolean; to: string; owner: string };
function aiGate(title: string, body: string, to?: string): SharePage {
  const b = shareBrand();
  return document(title, `${topbar(b, "Shared project", "", "/ai")}<main class="wrap ai-gate">${body}</main>`,
    { brand: b, base: "/ai", returns: to ? new URL(to).origin : undefined });
}
const aiLocal = (o: AiGate) => o.local ? `<p class="flash error">This is an app running on this computer, not the ChatGPT or Claude website. Go on only if you started it yourself.</p>` : "";
const aiName = (o: AiGate) => o.local ? "your AI app" : o.app;
/** The first page: the code. It names no project: that's for someone with the code. */
export function renderAiCode(o: AiGate & { request: string; error: string | null }): SharePage {
  return aiGate("Open a shared project", `<div><h1 class="file-name">Type Your Code</h1><p class="hero-brief">${esc(o.owner)} sent you a code to open a project in ${esc(aiName(o))}.</p></div>${aiLocal(o)}
${o.error ? `<p class="pin-error" role="alert">${esc(o.error)}</p>` : ""}<form method="post" action="/ai/oauth/authorize"><input type="hidden" name="request" value="${esc(o.request)}">
<label>Code<input name="code" required maxlength="40" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX" autofocus></label>
<div class="btn-row"><button name="answer" value="go">Continue</button><button class="quiet" name="answer" value="cancel" formnovalidate>Cancel</button></div></form>
<p class="meta">Go on only if you just pressed Connect in ${esc(aiName(o))} yourself. Nobody else needs this code, so don’t type it for someone who sent you a link to this page.</p>`, o.to);
}
/** The second page: exactly what they're opening, for whom, and who reads it. */
export function renderAiAllow(o: AiGate & { ticket: string; project: string; person: string; role: "viewer" | "collaborator"; parts: AiPart[] }): SharePage {
  const app = aiName(o), App = app.charAt(0).toUpperCase() + app.slice(1), no = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
  const adds = [o.parts.includes("showTasks") && "add tasks and mark them done", "leave comments", o.parts.includes("showWaiting") && "answer what’s waiting on you"].filter((x): x is string => !!x);
  return aiGate(`Open ${o.project}`, `<div><p class="hero-kicker">For ${esc(o.person)}</p><h1 class="file-name">Open ${esc(o.project)} in ${esc(o.local ? "Your AI App" : o.app)}?</h1></div>${aiLocal(o)}
<ul class="ai-can"><li>${TICK}<span>${esc(App)} can read this project’s ${esc(o.parts.length ? listWords(o.parts.map((p) => AI_PART_WORDS[p])) : "name")}.</span></li>
${o.role === "collaborator" ? `<li>${TICK}<span>When you ask, it can ${esc(listWords(adds))}. ${esc(o.owner)} sees that it came from you.</span></li>` : ""}
<li class="not">${no}<span>It can’t open any other project, see quotes or invoices, ${o.role === "collaborator" ? "or delete anything" : "or change anything"}.</span></li></ul>
<p>What it reads goes to ${esc(AI_MAKER[o.app] ?? "the company behind that app")}, in your own account.</p>
<form method="post" action="/ai/oauth/authorize"><input type="hidden" name="ticket" value="${esc(o.ticket)}"><div class="btn-row"><button name="answer" value="allow">Allow</button><button class="quiet" name="answer" value="cancel">Cancel</button></div></form>
<p class="meta">Your code is used up once you’re connected. To stop, disconnect it in ${esc(app)}, or ask ${esc(o.owner)}.</p>`, o.to);
}
/** A sign-in that can't go on. */
export const renderAiMessage = (title: string, words: string): SharePage => document(title, `<main class="wrap message"><h1 class="file-name">${esc(title)}</h1><p class="hero-brief">${esc(words)}</p></main>`, { brand: neutralBrand() });
/** The project's address opened in a browser: it's for an app. */
export const renderAiAddress = (): SharePage => renderAiMessage("This address is for ChatGPT or Claude", "Paste it there as a connector. The message it came in has the steps.");
