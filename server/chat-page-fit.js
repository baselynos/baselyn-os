// Crew chat: the one script of ours inside a web page an agent linked and the chat shows live (server/preview.ts serves
// it as __bwos-fit.js next to the page, after the page's own content, for a "fit" ticket only). The page runs sandboxed
// with no origin and no network, exactly as in the file preview; this only tells the chat how tall the page's content
// is, so the frame can fit it. One message, plain data, page → chat only: {bwosFit: 1, height: <whole pixels>}. It
// listens to nothing, so nothing the chat or another page sends reaches the page through it.
(() => {
  "use strict";
  const up = window.top !== window ? window.top : null;
  if (!up) return;
  let last = -1, queued = false, sent = 0;
  const measure = () => {
    queued = false;
    const b = document.body;
    if (!b) return;
    const st = getComputedStyle(b);
    const h = Math.ceil(b.scrollHeight + (parseFloat(st.marginTop) || 0) + (parseFloat(st.marginBottom) || 0));
    if (!Number.isFinite(h) || Math.abs(h - last) < 2 || sent > 200) return; // (a page that keeps growing with its frame stops being followed)
    last = h; sent++;
    try { up.postMessage({ bwosFit: 1, height: h }, "*"); } catch (e) {}
  };
  const soon = () => { if (!queued) { queued = true; requestAnimationFrame(measure); } };
  addEventListener("load", soon);
  addEventListener("resize", soon);
  try { new ResizeObserver(soon).observe(document.body || document.documentElement); } catch (e) { setInterval(soon, 1000); }
  soon();
})();
