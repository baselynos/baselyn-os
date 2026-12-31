// Help's click-through (test/help-browser.test.ts): find a button the way a person does, by the words on it, and say
// why when it isn't there. Runs inside the page (installed with page.init before the OS's own scripts).
//   __helpFind(words, "click" | "see" | "input") → the element, or null
//     click: a button, link, tab, menu item or row that shows these words (its text, its aria-label or its hint), or a
//            card whose own words they are (the click lands on the card, as a mouse would)
//     see:   anything on screen showing these words
//     input: a box whose aria-label or label is these words, or whose placeholder starts with them
//   __helpNear(words) → what's on screen that looks a bit like them (for the failure message)
// Help's own page never counts: its answers show every button's words.
export const WALK_SCRIPT = String.raw`
(() => {
  const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  // compared without case: the OS shows some words in capitals with CSS ("NEEDS YOU" is [Needs you])
  const low = (s) => norm(s).toLowerCase();
  const shown = (el) => {
    if (!el || !el.isConnected || el.closest(".help-view, .side .help-side, [inert]")) return false;
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.05;
  };
  const ACT = "button, a[href], [role=tab], [role=radio], [role=menuitem], [role=option], [role=button], summary, label, select, .row, .agent-card, .ctx-item";
  const startsWord = (text, w) => text === w || (text.startsWith(w) && !/[a-z0-9]/.test(text.charAt(w.length)));
  // the elements that could show these words: those with them as an aria-label, a hint or a placeholder, and the few
  // around a piece of text that contains them (reading every element's text would take seconds on a big page)
  function candidates(w) {
    const out = new Set();
    for (const el of document.querySelectorAll("[aria-label], [title], input[placeholder], textarea[placeholder]")) out.add(el);
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const head = w.split(" ")[0];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.nodeValue || !n.nodeValue.includes(head)) continue;
      let el = n.parentElement;
      for (let up = 0; el && up < 4; up++, el = el.parentElement) out.add(el);
    }
    return [...out].filter(shown);
  }
  function find(words, mode) {
    // with a menu open (More on a phone, a right-click menu), a person picks from it: the page behind is under its scrim
    const found = candidates(norm(words)), menu = [...document.querySelectorAll(".ctx-menu")].find(shown);
    const inMenu = menu && mode !== "see" ? found.filter((el) => menu.contains(el)) : [];
    const all = inMenu.length ? inMenu : found;
    const w = low(words);
    if (mode === "input") {
      const boxes = [...document.querySelectorAll("input, textarea")].filter(shown), name = (el) => [...(el.labels ?? [])].map((l) => low((l.querySelector(".label") ?? l).textContent));
      return boxes.find((el) => low(el.getAttribute("aria-label")) === w || low(el.getAttribute("placeholder")).startsWith(w)) ?? boxes.find((el) => name(el).includes(w)) ?? null;
    }
    const text = new Map();
    const own = (el) => { if (!text.has(el)) text.set(el, low(el.innerText)); return text.get(el); };
    const inside = (el, test) => [...el.children].some((c) => all.includes(c) && test(c));
    const tiers = [
      (el) => low(el.getAttribute("aria-label")) === w,
      (el) => own(el) === w && !inside(el, (c) => own(c) === w),
      // A counted tab has a separate chip. innerText joins the two as "FOUND13".
      (el) => {
        if (!el.matches('[role="tab"]')) return false;
        const label = el.querySelector(":scope > .ptabs-count")?.previousSibling;
        return label?.nodeType === Node.TEXT_NODE && low(label.textContent) === w;
      },
      (el) => startsWord(low(el.getAttribute("title")), w),
      (el) => startsWord(own(el), w) && !inside(el, (c) => startsWord(own(c), w)),
      (el) => /^(INPUT|TEXTAREA)$/.test(el.tagName) && low(el.getAttribute("placeholder")).startsWith(w),
    ];
    // in the order they are on the page
    all.sort((a, b) => (a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    for (const tier of tiers) {
      const hits = all.filter(tier);
      if (!hits.length) continue;
      if (mode === "see") return hits[0];
      const act = hits.map((el) => el.closest(ACT) ?? null).filter(Boolean);
      return act[0] ?? hits[0];
    }
    return null;
  }
  window.__helpFind = (words, mode) => { const el = find(words, mode); window.__helpTarget = el; return !!el; };
  window.__helpNear = (words) => {
    const first = norm(words).toLowerCase().split(" ")[0];
    const seen = new Set();
    for (const el of document.querySelectorAll("button, a, [role=tab], [aria-label], input, .label, .k, h1, h2, h3")) {
      if (!shown(el)) continue;
      const t = norm(el.getAttribute("aria-label") || el.innerText || el.getAttribute("placeholder")).slice(0, 40);
      if (t && t.toLowerCase().includes(first)) seen.add(t);
      if (seen.size > 12) break;
    }
    return [...seen];
  };
  // where a mouse would press it (a part of it nothing else is on top of), or what covers it
  window.__helpPoint = () => {
    const el = window.__helpTarget;
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const r = el.getBoundingClientRect();
    let top = null;
    for (const [fx, fy] of [[0.5, 0.5], [0.15, 0.5], [0.85, 0.5], [0.5, 0.2], [0.5, 0.8], [0.9, 0.9]]) {
      const x = r.left + r.width * fx, y = r.top + r.height * fy;
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
      top = document.elementFromPoint(x, y);
      if (top && (el.contains(top) || top.contains(el))) return { x, y, ok: true, top: null };
    }
    return { x: 0, y: 0, ok: false, top: top ? (top.getAttribute("aria-label") || norm(top.innerText).slice(0, 40) || [top.tagName, ...top.classList].join(".")) : null };
  };
})();
`;
