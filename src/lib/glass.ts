// Real refraction for a skin that asks for it (`--glass-refraction: 120px` on :root, docs/SKINS.md): the wallpaper bends at
// a pane's rim, the way thick glass does it. Browsers don't agree on bending what's *behind* an element (Safari can't), so
// a pane paints its own copy of the wallpaper, lined up with the real one, and the OS bends that copy. It's the same
// picture on an iPad, a phone and a computer, and nothing is blurred live while a page scrolls.
// The skin draws the copy (`::before`, placed with --pane-x and --pane-y) and puts `filter: var(--glass-lens, blur(14px))`
// on it. This file makes the filter: a map of how far to look sideways, steep at the rim and flat in the middle, where the
// copy is frosted (--glass-frost) and tinted (--glass-tint) so words on it stay easy to read.
const PANES = ".activity, .side, .search-trigger";
const NS = "http://www.w3.org/2000/svg";

/** How a pane bends at a point: sideways and down (-1..1, toward the middle) and how frosted it is there (0..1). */
export function bend(x: number, y: number, w: number, h: number, r: number, rim: number): [number, number, number] {
  const cx = x - w / 2, cy = y - h / 2, qx = Math.abs(cx) - (w / 2 - r), qy = Math.abs(cy) - (h / 2 - r);
  const ox = Math.max(qx, 0), oy = Math.max(qy, 0), far = Math.hypot(ox, oy), deep = r - far - Math.min(Math.max(qx, qy), 0);
  const nx = far ? ox / far : qx > qy ? 1 : 0, ny = far ? oy / far : qx > qy ? 0 : 1; // which way is out
  const t = Math.min(1, Math.max(0, deep / rim)), k = (1 - t) ** 2, clear = Math.min(1, Math.max(0, (deep - rim * 0.45) / (rim * 0.75)));
  return [-Math.sign(cx) * nx * k, -Math.sign(cy) * ny * k, clear * clear * (3 - 2 * clear)];
}

function lensMap(w: number, h: number, r: number, rim: number): string {
  const step = w * h > 60_000 ? 2 : 1, cw = Math.ceil(w / step), ch = Math.ceil(h / step), c = document.createElement("canvas");
  c.width = cw; c.height = ch;
  const g = c.getContext("2d");
  if (!g) return "";
  const img = g.createImageData(cw, ch), d = img.data;
  for (let j = 0, i = 0; j < ch; j++) for (let k = 0; k < cw; k++, i += 4) {
    const [x, y, m] = bend((k + 0.5) * step, (j + 0.5) * step, w, h, r, rim);
    d[i] = 127.5 + x * 127.5; d[i + 1] = 127.5 + y * 127.5; d[i + 2] = m * 255; d[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return c.toDataURL("image/png");
}

const keep = (row: string, n: number) => ["0 0 0 0 0", "0 0 0 0 0", "0 0 0 0 0"].map((z, i) => (i === n ? row : z)).join(" ") + " 0 0 0 1 0";

export function startGlass() {
  if (typeof ResizeObserver === "undefined" || matchMedia("(prefers-reduced-transparency: reduce)").matches) return;
  const root = document.documentElement, watched = new WeakSet<HTMLElement>(), seen = new WeakMap<HTMLElement, string>(), made = new Map<string, string>();
  const defs = document.createElementNS(NS, "svg");
  defs.setAttribute("aria-hidden", "true"); defs.style.cssText = "position:absolute;width:0;height:0;pointer-events:none";
  document.body.append(defs);
  let count = 0;
  const lens = (w: number, h: number, r: number, scale: number, frost: number) => {
    const key = [w, h, r, scale, frost].join("x"), had = made.get(key);
    if (had) return had;
    if (made.size >= 24) { const [old, id] = made.entries().next().value!; made.delete(old); defs.querySelector(`#${id}`)?.remove(); }
    const id = `bwos-lens-${++count}`, rim = Math.min(30, Math.round(Math.min(w, h) * 0.42)), s = Math.min(scale, Math.min(w, h) * 1.4);
    // (no x, y or size on the map: it fills the pane. Given them, Safari puts it in the wrong place.)
    // red, green and blue bend a little differently: the thin line of colour at the rim of real glass
    const pass = (n: number, k: number, row: string) => `<feDisplacementMap in="SourceGraphic" in2="map" scale="${(s * k).toFixed(1)}" xChannelSelector="R" yChannelSelector="G" result="d${n}"/><feColorMatrix in="d${n}" values="${keep(row, n)}" result="c${n}"/>`;
    defs.insertAdjacentHTML("beforeend", `<filter id="${id}" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">
<feImage href="${lensMap(w, h, r, rim)}" preserveAspectRatio="none" result="map"/>
${pass(0, 1, "1 0 0 0 0")}${pass(1, 0.93, "0 1 0 0 0")}${pass(2, 0.86, "0 0 1 0 0")}
<feBlend in="c0" in2="c1" mode="screen" result="rg"/><feBlend in="rg" in2="c2" mode="screen" result="bent"/>
<feColorMatrix in="map" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0 0" result="middle"/>
<feGaussianBlur in="SourceGraphic" stdDeviation="${frost}" result="soft"/><feFlood style="flood-color:var(--glass-tint, transparent)" result="tint"/>
<feMerge result="frosted"><feMergeNode in="bent"/><feMergeNode in="soft"/><feMergeNode in="tint"/></feMerge><feComposite in="frosted" in2="middle" operator="in" result="centre"/>
<feMerge><feMergeNode in="bent"/><feMergeNode in="centre"/></feMerge></filter>`);
    made.set(key, id);
    return id;
  };
  const set = (el: HTMLElement, name: string, v: string) => { if (el.style.getPropertyValue(name) !== v) el.style.setProperty(name, v); };
  const fit = (el: HTMLElement, scale: number, frost: number) => {
    const w = el.offsetWidth, h = el.offsetHeight;
    if (!scale || w < 24 || h < 24) { if (seen.delete(el)) { el.style.removeProperty("--glass-lens"); el.removeAttribute("data-lens"); } return; }
    const box = el.getBoundingClientRect(), id = lens(w, h, Math.min(Math.round(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0), w / 2, h / 2), scale, frost);
    set(el, "--pane-x", `${Math.round(box.left)}px`); set(el, "--pane-y", `${Math.round(box.top)}px`);
    if (seen.get(el) === id) return;
    seen.set(el, id); set(el, "--glass-lens", `url(#${id})`); el.setAttribute("data-lens", "");
  };
  let due = 0;
  const later = () => {
    due ||= requestAnimationFrame(() => {
      due = 0;
      const css = getComputedStyle(root), scale = parseFloat(css.getPropertyValue("--glass-refraction")) || 0, frost = parseFloat(css.getPropertyValue("--glass-frost")) || 12;
      document.querySelectorAll<HTMLElement>(PANES).forEach((el) => { if (!watched.has(el)) { watched.add(el); size.observe(el); } fit(el, scale, frost); });
    });
  };
  const size = new ResizeObserver(later);
  size.observe(document.body);
  // a pane comes and goes with its area, the skin's own sheet arrives after the page does
  new MutationObserver(later).observe(document.body, { childList: true, subtree: true });
  new MutationObserver(later).observe(document.head, { childList: true });
  document.addEventListener("load", later, true);
  later();
}
