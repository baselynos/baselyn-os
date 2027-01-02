// The closed box every artifact is drawn in, on the computer and in the phone app. The page is content from outside, even
// when our own agent made it, so it's boxed by how it's built: an outer page the OS (or the app) wrote, whose first tag is
// a strict policy, holds the agent's page as the words of one sandboxed frame. There it has an origin of its own: no
// cookies, no way to the OS, no address to go to, no network but the public libraries. Its scripts, 3D, sound and touch
// work as anywhere.
//
// The phone app has these same walls for any page an agent sends (its src/web/rules.ts). This box adds what a thing you
// play with needs, and nothing that reaches out:
//   • `localStorage` works. A page in a frame like this has none, so it gets one the page's own words are kept in, and every
//     change is told to the outer page, which hands it to the screen around it to keep on the OS;
//   • forms answer to their own scripts (`allow-forms`; the policy still refuses sending one anywhere);
//   • data and blob addresses may be read, and blob ones run as workers: both are inside the page already;
//   • what goes wrong in the page is told too, so the agent that made it hears about it.
//
// The app carries a copy of this file, written by scripts/artifact-box.ts and never changed there.

import type { From } from "./saver.ts";

/** The public library hosts a page may take scripts, styles and fonts from. */
export const LIBRARIES = ["https://cdnjs.cloudflare.com", "https://cdn.jsdelivr.net", "https://unpkg.com", "https://cdn.tailwindcss.com", "https://code.jquery.com"];
const LIBS = LIBRARIES.join(" ");
export const POLICY = [
  "default-src 'none'", `script-src 'unsafe-inline' 'unsafe-eval' data: blob: ${LIBS}`, `style-src 'unsafe-inline' ${LIBS} https://fonts.googleapis.com`,
  "img-src data: blob:", "media-src data: blob:", `font-src data: ${LIBS} https://fonts.gstatic.com`, "connect-src data: blob:", "object-src 'none'", "manifest-src 'none'",
  "worker-src blob:", "frame-src about:", "form-action 'none'", "webrtc 'block'",
].join("; ");
/** What the frame is allowed. Not its own origin, not windows, not dialogs, not downloads, not moving the page round it. */
export const SANDBOX = "allow-scripts allow-forms allow-pointer-lock";

/** The first lines in the frame, before any of the agent's own: no peer connections, no frame inside it, and no way to
 *  write either back in. It only ever calls the browser's own functions, kept before the page could touch them.
 *  A script written in the page runs only with the box's mark (`nonce`), and these lines mark every one as it arrives. It's
 *  no secret and keeps no script out: what can't carry a mark is a script ADDRESS. `location = "javascript:'…'"` would
 *  swap the page for a fresh one these lines never ran in, with its peer connections back (Safari did, until this). */
export const PRELUDE = `<meta http-equiv="Content-Security-Policy" content="script-src-elem 'nonce-bw' data: blob: ${LIBS}">`
  + '<meta http-equiv="Content-Security-Policy" content="frame-src \'none\'; child-src \'none\'; worker-src blob:; webrtc \'block\'">'
  + "<script nonce=bw>(function(){var w=window,d=document,ap=Reflect.apply,def=Object.defineProperty;"
  + "function gone(o,k,v){try{delete o[k]}catch(e){}try{def(o,k,{value:v,writable:false,configurable:false})}catch(e){}}"
  + "['RTCPeerConnection','webkitRTCPeerConnection','mozRTCPeerConnection','RTCDataChannel','RTCSessionDescription','RTCIceCandidate'].forEach(function(k){gone(w,k,undefined)});"
  + "var E=Element.prototype,qd=Document.prototype.querySelectorAll,qf=DocumentFragment.prototype.querySelectorAll,rm=E.remove,len=Object.getOwnPropertyDescriptor(NodeList.prototype,'length').get,as=E.attachShadow,MO=w.MutationObserver,ob=MO.prototype.observe,roots=[],S='iframe,frame,fencedframe,portal';"
  + "function sweep(q,r){try{var l=ap(q,r,[S]),n=ap(len,l,[]);for(var i=0;i<n;i++)ap(rm,l[i],[])}catch(e){}}"
  + "function all(){sweep(qd,d);for(var i=0;i<roots.length;i++)sweep(qf,roots[i])}"
  + "function watch(r){try{ap(ob,new MO(all),[r,{childList:true,subtree:true}])}catch(e){}}"
  + "watch(d);"
  + "if(as)gone(E,'attachShadow',function(o){var r=ap(as,this,[{mode:o&&o.mode==='closed'?'closed':'open',delegatesFocus:!!(o&&o.delegatesFocus)}]);roots[roots.length]=r;watch(r);return r});"
  + "gone(E,'setHTMLUnsafe',undefined);if(w.ShadowRoot)gone(w.ShadowRoot.prototype,'setHTMLUnsafe',undefined);gone(w.Document,'parseHTMLUnsafe',undefined);"
  + "var no=function(){};gone(w.Document.prototype,'write',no);gone(w.Document.prototype,'writeln',no);gone(w.Document.prototype,'open',no);"
  // iPhone hands a framed page no touch at all when only its window listens; one listener on the document puts that right
  + "d.addEventListener('touchstart',no,{passive:true});"
  // the mark: on what the parser adds (told before it runs), and on what a script makes, copies, writes as a fragment or
  // takes out of a template (the parser's own there are in no page yet, and nobody is told of them)
  + "var SE=w.HTMLScriptElement,VE=w.SVGScriptElement,at=E.setAttribute;function mark(n){if(n instanceof SE||n instanceof VE)ap(at,n,['nonce','bw'])}"
  + "new MO(function(l){for(var i=0;i<l.length;i++){var a=l[i].addedNodes;for(var j=0;j<a.length;j++)mark(a[j])}}).observe(d,{childList:true,subtree:true});"
  + "['createElement','createElementNS'].forEach(function(k){var was=w.Document.prototype[k];w.Document.prototype[k]=function(){var n=ap(was,this,arguments);mark(n);return n}});"
  + "var cf=w.Range.prototype.createContextualFragment;w.Range.prototype.createContextualFragment=function(){var f=ap(cf,this,arguments);f.querySelectorAll('script').forEach(mark);return f};"
  + "var TE=w.HTMLTemplateElement.prototype,tc=Object.getOwnPropertyDescriptor(TE,'content').get;def(TE,'content',{configurable:true,enumerable:true,get:function(){var f=ap(tc,this,[]);ap(qf,f,['script']).forEach(mark);return f}});"
  + "})();</script>"
  // The page runs to the phone's bottom edge; what's in its flow ends above the home bar there (nothing on a computer).
  + "<style>html:root{box-sizing:border-box;padding-bottom:env(safe-area-inset-bottom,0px)}</style>";

/** The page's own small services: `localStorage` and `sessionStorage`, a tapped link handed over, what went wrong told,
 *  and the colour of its ground, again when it changes (so what shows round it matches). A change is told at once, then at most every 120 ms:
 *  a tap and then Back must not lose the tap. `%SAVED%` is what it saved before, `%MOST%` how much it
 *  may keep. Plain old script: it runs in the page, never here. */
const SERVICES = "(function(){var w=window,d=document,post=w.parent.postMessage.bind(w.parent),J=JSON,str=J.stringify,has=Object.prototype.hasOwnProperty,told=0,seen={};"
  + "function say(k,v){post('bw:'+k+v,'*')}"
  + "function wrong(m){m=String(m||'').slice(0,300);if(!m||told>=12||seen[m])return;seen[m]=1;told++;say('err',m)}"
  + "function shelf(start,keep){var all=Object.create(null),t=0,left=0,k;for(k in start)if(has.call(start,k))all[k]=start[k];"
  + "function tell(){left=0;say('save',str(all))}function changed(){if(!keep)return;left=1;if(t)return;t=setTimeout(function(){t=0;if(left)changed()},120);Promise.resolve().then(tell)}"
  + "if(keep)w.addEventListener('pagehide',function(){if(left)tell()});"
  + "var api={getItem:function(n){n=String(n);return n in all?all[n]:null},"
  + "setItem:function(n,v){n=String(n);v=String(v);var had=n in all,old=all[n];if(had&&old===v)return;all[n]=v;if(keep&&str(all).length>%MOST%){if(had)all[n]=old;else delete all[n];wrong('localStorage is full: a page can save about %MOST% characters');throw new DOMException('This page can save about %MOST% characters.','QuotaExceededError')}changed()},"
  + "removeItem:function(n){n=String(n);if(n in all){delete all[n];changed()}},clear:function(){all=Object.create(null);changed()},key:function(i){var l=Object.keys(all);return i<l.length?l[i]:null}};"
  + "return new Proxy({},{get:function(o,n){return n==='length'?Object.keys(all).length:typeof n!=='string'?undefined:has.call(api,n)?api[n]:n in all?all[n]:undefined},"
  + "set:function(o,n,v){if(typeof n==='string')api.setItem(n,v);return true},deleteProperty:function(o,n){if(typeof n==='string')api.removeItem(n);return true},"
  + "has:function(o,n){return n in all||has.call(api,n)},ownKeys:function(){return Object.keys(all)},"
  + "getOwnPropertyDescriptor:function(o,n){return typeof n==='string'&&n in all?{value:all[n],writable:true,enumerable:true,configurable:true}:undefined}})}"
  + "function put(n,v){try{Object.defineProperty(w,n,{configurable:true,enumerable:true,get:function(){return v}})}catch(e){}}"
  + "put('localStorage',shelf(J.parse(%SAVED%),true));put('sessionStorage',shelf({},false));"
  + "['alert','confirm','prompt'].forEach(function(n){w[n]=function(){wrong(n+'() shows nothing here: draw it in the page');return n==='confirm'?false:n==='prompt'?null:undefined}});"
  + "w.addEventListener('error',function(e){if(e.message)wrong(e.message+(e.lineno?' (line '+e.lineno+')':''));else if(e.target&&e.target.src)wrong('did not load: '+String(e.target.src).slice(0,200))},true);"
  + "w.addEventListener('unhandledrejection',function(e){var r=e.reason;wrong('a promise failed: '+(r&&r.message||r))});"
  + "w.addEventListener('securitypolicyviolation',function(e){wrong('not allowed here ('+String(e.effectiveDirective||e.violatedDirective)+'): '+String(e.blockedURI).slice(0,200))},true);"
  + "w.addEventListener('click',function(e){var t=e.target;if(!t||!t.closest)return;if(t.closest('input[type=file]')){e.preventDefault();return}var a=t.closest('a[href],area[href]');if(!a)return;var r=String(a.getAttribute('href')||'').trim();if(r.charAt(0)==='#'||/^(javascript|blob|data):/i.test(r))return;e.preventDefault();var h=typeof a.href==='string'?a.href:r;if(r.charAt(0)==='/'&&r.charAt(1)!=='/')say('go',r.slice(0,2000));else if(/^https?:\\/\\//i.test(h))say('link',h.slice(0,2000))},true);"
  // a link to a place in the page (`#two`) reads as one on the page round it, and going there would lose this one: it's gone
  // to as the page's own. A link that is a script (`javascript:go()`) may not be gone to, so its words are run as they
  // would have been. Both only when the page hasn't dealt with the tap itself
  + "function jump(h){try{w.location.hash=h||'#'}catch(x){}var f=h.slice(1),n=f;try{n=decodeURIComponent(f)}catch(x){}var t=f&&(d.getElementById(f)||d.getElementById(n)||d.getElementsByName(n)[0]);if(t)t.scrollIntoView();else if(!f||/^top$/i.test(f))w.scrollTo(0,0)}"
  + "w.addEventListener('click',function(e){if(e.defaultPrevented||!e.target||!e.target.closest)return;var a=e.target.closest('a[href],area[href]');if(!a)return;var h=String(a.getAttribute('href')||'').trim();if(h.charAt(0)==='#'){e.preventDefault();jump(h);return}var r=typeof a.href==='string'?a.href:'';if(!/^javascript:/i.test(r))return;e.preventDefault();var c=r.slice(11);try{c=decodeURIComponent(c)}catch(x){}(0,eval)(c)});"
  + "var ground;function look(){try{var c=getComputedStyle(d.body).backgroundColor;if(/,\\s*0\\)$/.test(c)||c==='transparent')c=getComputedStyle(d.documentElement).backgroundColor;if(c!==ground){ground=c;say('look',c)}}catch(e){}}"
  + "var soon=0;function again(){if(!soon)soon=setTimeout(function(){soon=0;look()},200)}"
  + "w.addEventListener('load',function(){look();setTimeout(look,900);var m=new MutationObserver(again),o={attributes:true,attributeFilter:['style','class','data-theme']};m.observe(d.documentElement,o);if(d.body)m.observe(d.body,o)});"
  + "try{w.matchMedia('(prefers-color-scheme: dark)').addEventListener('change',again)}catch(e){}"
  + "w.addEventListener('message',function(e){if(e.source!==w.parent)return;if(e.data==='bw:drawn'){var r=w.requestAnimationFrame;r(function(){r(function(){say('drawn','')})})}if(/^bw:low:\\d{1,3}$/.test(e.data))d.documentElement.style.setProperty('--bw-low',e.data.slice(7)+'px');if(e.data==='bw:size'){var h=d.documentElement;say('size',str([Math.max(h.scrollWidth,d.body?d.body.scrollWidth:0),w.innerWidth,Math.max(h.scrollHeight,d.body?d.body.scrollHeight:0),w.innerHeight]))}})"
  + "})();";

/** The outer page's own script: it hears its one frame and nothing else, and passes on only what it knows. In the app the
 *  words go out with this opening's key in front, which only this script knows; on the computer, to the screen that holds
 *  this page; with neither (the OS's own check of a new page), they wait in `bwSaid`. */
const OUTER = "(function(){var f=document.getElementById('f'),K=%KEY%;window.bwSaid=[];"
  + "function out(m){var r=window.ReactNativeWebView;if(r&&K)r.postMessage(K+m);else if(window.parent!==window)window.parent.postMessage(m,'*');else if(bwSaid.length<200)bwSaid.push(m)}"
  + "addEventListener('message',function(e){var m=e.data;if(e.source!==f.contentWindow||typeof m!=='string'||m.length>60000||!/^bw:(save|err|look|link|go|size|drawn)/.test(m))return;out(m)});"
  + "window.bwAsk=function(q){f.contentWindow.postMessage('bw:'+q,'*')};"
  + "var from=%FROM%;if(from)out('bw:from'+from);"
  + "f.addEventListener('load',function(){try{f.focus()}catch(e){}out('bw:up')});"
  + "if(f.hasAttribute('data-page')){if(typeof RTCPeerConnection!=='undefined')out('bw:old');else f.srcdoc=f.getAttribute('data-page')}})();";

/** A value as script inside a page: nothing in it can end the script or the line. */
const asScript = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
/** After the page's own first line, when that says what kind of page it is (so it keeps the layout rules it asked for),
 *  else at the very top: nothing of the agent's can run, or push the policy out of the page's head, before it. */
function withPrelude(html: string, first: string): string {
  // a shadow tree the parser makes from the page's own text is one the script above never sees: the word for it is spoiled
  const plain = html.replace(/shadowroot(?=mode|clonable|serializable|delegatesfocus|\s*=)/gi, "shadowroot-off-");
  const kind = /^[\t\n\f\r ]*<!doctype[^>]*>/i.exec(plain);
  return kind ? plain.slice(0, kind[0].length) + first + plain.slice(kind[0].length) : first + plain;
}

/** The whole page a screen opens: the outer page, with the agent's own inside its one frame. `saved`: what it saved before.
 *  `from`: the same with the OS's counts, told to the screen round it first of all (a page served whole, on the computer).
 *  `most`: how much it may save. `key`: the app's own, for this one opening. `wall`: the Android app's. Its web view has no
 *  rule of its own against peer connections, and a frame the page writes inside itself would have them again, so the app
 *  takes them off every frame in native code. The page is drawn only where that was done; else the screen hears `old`.
 *  `low`: the Android app's too, how tall the phone's bar at the bottom is. Its web view tells a page there is none, so the
 *  page's own words for it (`env(safe-area-inset-bottom)`) are made to read this; it may change while the page is open
 *  (`bwAsk("low:48")`). Only what the agent wrote is changed so, never what was saved. */
export function boxed(html: string, o: { saved: Record<string, string>; most: number; key?: string; from?: From; wall?: boolean; low?: number }): string {
  const services = SERVICES.replace(/%MOST%/g, String(o.most)).replace("%SAVED%", () => asScript(JSON.stringify(o.saved))); // (its own words last: they may hold anything; as words, since written out as script a thing named `__proto__` is lost)
  const told = o.low !== undefined, own = (words: string) => (told ? words.replace(/\benv\(\s*safe-area-inset-bottom/gi, "var(--bw-low") : words);
  const bar = told ? `<style>:root{--bw-low:${Math.min(200, Math.max(0, Math.round(o.low!)))}px}</style>` : "";
  const page = withPrelude(own(html.replace(/^\uFEFF/, "")), `${own(PRELUDE)}${bar}<script nonce=bw>${services}</script>`);
  const inner = page.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${POLICY}">`
    + '<meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">'
    + "<style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}iframe{display:block;border:0;width:100%;height:100%}</style></head>"
    + `<body><iframe id="f" sandbox="${SANDBOX}" allow="autoplay; fullscreen 'none'; camera 'none'; microphone 'none'; geolocation 'none'" ${o.wall ? "data-page" : "srcdoc"}="${inner}"></iframe><script>${OUTER.replace("%KEY%", () => asScript(o.key ?? "")).replace("%FROM%", () => (o.from ? asScript(JSON.stringify(o.from)) : "null"))}</script></body></html>`;
}

/** What the page inside said, read strictly; null for anything else. */
export type Said =
  | { what: "up" } | { what: "drawn" } | { what: "old" } | { what: "from"; from: From } | { what: "save"; saved: Record<string, string> } | { what: "wrong"; words: string } | { what: "ground"; colour: string }
  /** a tapped link: a whole web address, or (`go`) a place on this OS, written from its root */
  | { what: "link"; url: string } | { what: "go"; at: string } | { what: "size"; wide: number; room: number; tall: number; high: number };
const jsonOf = (v: string): unknown => { try { return JSON.parse(v); } catch { return null; } };
const wordsOf = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string") ? (v as Record<string, string>) : null);
export function heard(m: unknown): Said | null {
  if (typeof m !== "string" || m.length > 60_000) return null;
  if (m === "bw:up") return { what: "up" };
  if (m === "bw:drawn") return { what: "drawn" };
  if (m === "bw:old") return { what: "old" };
  const at = (k: string) => (m.startsWith(`bw:${k}`) ? m.slice(k.length + 3) : null);
  let v: string | null;
  if ((v = at("save")) !== null) { const saved = wordsOf(jsonOf(v)); return saved && { what: "save", saved }; }
  if ((v = at("from")) !== null) {
    const j = jsonOf(v) as Partial<From> | null, saved = wordsOf(j?.saved);
    return saved && Number.isSafeInteger(j?.start) && Number.isSafeInteger(j?.saves) ? { what: "from", from: { start: j!.start!, saves: j!.saves!, saved } } : null;
  }
  if ((v = at("err")) !== null) return { what: "wrong", words: v.slice(0, 300) };
  if ((v = at("look")) !== null) { const c = /^rgba?\((\d{1,3}), ?(\d{1,3}), ?(\d{1,3})(?:, ?1)?\)$/.exec(v); return c && [c[1], c[2], c[3]].every((x) => Number(x) < 256) ? { what: "ground", colour: `#${[c[1], c[2], c[3]].map((x) => Number(x).toString(16).padStart(2, "0")).join("")}` } : null; }
  if ((v = at("link")) !== null) return /^https?:\/\/[^\s\u0000-\u001f\u007f]+$/i.test(v) && v.length <= 2000 ? { what: "link", url: v } : null;
  if ((v = at("go")) !== null) return /^\/(?!\/)[^\s\u0000-\u001f\u007f\\]*$/.test(v) && v.length <= 2000 ? { what: "go", at: v } : null;
  if ((v = at("size")) !== null) {
    const j = jsonOf(v);
    return Array.isArray(j) && j.length === 4 && j.every((x) => typeof x === "number" && Number.isFinite(x)) ? { what: "size", wide: j[0], room: j[1], tall: j[2], high: j[3] } : null;
  }
  return null;
}
