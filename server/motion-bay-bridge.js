// Studio → Edit Bay: the one script of ours inside a motion preview page (server/preview.ts serves it as __bwos-bay.js
// next to the page, after the page's own scripts). The page runs sandboxed with no origin and no network; this only
// moves its timeline when the Edit Bay asks, and tells the Edit Bay where it is. Messages are plain data both ways:
//   Edit Bay → page: {bwosBay:1, type:"seek", frame} · {type:"play"} · {type:"pause"} · {type:"loop", on}
//   page → Edit Bay: {bwosBay:1, type:"ready", fps, frames, width, height, scenes} · {type:"frame", frame, playing}
//                    {type:"settled", frame} (the frame is drawn, pictures and fonts in) · {type:"error", message}
// Remotion: the bundle's own page in composition mode, the way Remotion's renderer drives it (the server sets the
// renderer's start-up globals before the bundle loads). HyperFrames: its own runtime's player (window.__player).
(() => {
  "use strict";
  const cfg = window.__bwosBay || {};
  const up = window.top !== window ? window.top : null;
  const send = (m) => { try { up && up.postMessage(Object.assign({ bwosBay: 1 }, m), "*"); } catch (e) {} };
  const said = new Set();
  const oops = (m) => { const s = String(m || "error").slice(0, 2000); if (said.has(s)) return; said.add(s); send({ type: "error", message: s }); };
  window.addEventListener("error", (e) => oops(e.error && e.error.stack ? e.error.stack : e.message));
  window.addEventListener("unhandledrejection", (e) => oops(e.reason && (e.reason.stack || e.reason.message) || e.reason));
  // what Remotion's renderer would stop on: a render it gave up on
  const wait = (ok, ms = 30000) => new Promise((done, no) => {
    const t0 = Date.now();
    const look = () => { let v = null; try { v = ok(); } catch (e) {} if (v) return done(v); if (Date.now() - t0 > ms) return no(new Error("the preview didn't start in time")); setTimeout(look, 30); };
    look();
  });
  const raf2 = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

  let fps = Number(cfg.fps) || 30, frames = Number(cfg.frames) || 0, width = Number(cfg.width) || 0, height = Number(cfg.height) || 0;
  let draw = () => {}, drawn = () => true, scenes = [];
  let frame = 0, playing = false, loop = true, t0 = 0, f0 = 0, timer = 0, ticket = 0;

  async function remotion() {
    await wait(() => typeof window.remotion_setBundleMode === "function" && typeof window.remotion_calculateComposition === "function");
    // started like the renderer starts it, the page registers nothing until it's asked to evaluate the root (as the
    // renderer's getCompositions does), then it's switched to the one composition
    window.remotion_setBundleMode({ type: "evaluation" });
    const names = await wait(() => { const n = window.remotion_getCompositionNames(); return n && n.length ? n : null; });
    const id = names.indexOf("Main") >= 0 ? "Main" : names[0];
    const m = await window.remotion_calculateComposition(id);
    window.remotion_setBundleMode({
      type: "composition", compositionName: id, serializedResolvedPropsWithSchema: m.serializedResolvedPropsWithCustomSchema,
      compositionDurationInFrames: m.durationInFrames, compositionFps: m.fps, compositionHeight: m.height, compositionWidth: m.width,
      compositionDefaultCodec: m.defaultCodec, compositionDefaultOutName: m.defaultOutName, compositionDefaultVideoImageFormat: m.defaultVideoImageFormat,
      compositionDefaultPixelFormat: m.defaultPixelFormat, compositionDefaultProResProfile: m.defaultProResProfile, compositionDefaultSampleRate: m.defaultSampleRate,
    });
    await wait(() => typeof window.remotion_setFrame === "function");
    fps = m.fps; frames = m.durationInFrames; width = m.width; height = m.height;
    let attempt = 1;
    draw = (f) => window.remotion_setFrame(f, id, ++attempt);
    drawn = () => window.remotion_renderReady === true;
    if (window.remotion_cancelledError) oops(window.remotion_cancelledError);
  }

  async function hyperframes() {
    const p = await wait(() => window.__playerReady && window.__player);
    try { p.pause(); } catch (e) {}
    if (!frames) frames = Math.max(1, Math.round(Number(p.getDuration()) * fps));
    draw = (f) => p.seek(f / fps);
    scenes = [].slice.call(document.querySelectorAll("[data-composition-id] > [data-start][data-duration]")).slice(0, 200).map((el, i) => ({
      name: String(el.id || el.getAttribute("data-label") || "Scene " + (i + 1)).slice(0, 60),
      from: Math.round(Number(el.getAttribute("data-start")) * fps), to: Math.round((Number(el.getAttribute("data-start")) + Number(el.getAttribute("data-duration"))) * fps),
    })).filter((s) => Number.isFinite(s.from) && Number.isFinite(s.to) && s.to > s.from);
  }

  const clamp = (f) => Math.max(0, Math.min(frames - 1, Math.round(Number(f) || 0)));
  async function show(f, quiet) {
    frame = clamp(f);
    const mine = ++ticket;
    try { draw(frame); } catch (e) { oops(e && e.stack || e); }
    if (!quiet) send({ type: "frame", frame, playing });
    if (playing) return;
    await raf2();
    try { await wait(drawn, 20000); } catch (e) { return; }
    await raf2();
    if (mine === ticket) send({ type: "settled", frame });
  }
  function tick() {
    if (!playing) return;
    let f = f0 + Math.floor(((performance.now() - t0) / 1000) * fps);
    if (f >= frames) {
      if (!loop) { playing = false; show(frames - 1); return; }
      t0 = performance.now(); f0 = 0; f = 0;
    }
    if (f !== frame) show(f);
    timer = requestAnimationFrame(tick);
  }
  function play() {
    if (playing) return;
    if (frame >= frames - 1) frame = 0;
    playing = true; t0 = performance.now(); f0 = frame;
    send({ type: "frame", frame, playing });
    timer = requestAnimationFrame(tick);
  }
  function pause() { if (!playing) return; playing = false; cancelAnimationFrame(timer); show(frame); }

  window.addEventListener("message", (e) => {
    if (e.source !== up) return;
    const m = e.data;
    if (!m || m.bwosBay !== 1 || typeof m.type !== "string") return;
    if (m.type === "seek") { if (playing) { playing = false; cancelAnimationFrame(timer); } show(m.frame); }
    else if (m.type === "play") play();
    else if (m.type === "pause") pause();
    else if (m.type === "loop") loop = !!m.on;
  });

  (cfg.engine === "hyperframes" ? hyperframes() : remotion()).then(async () => {
    if (!width || !height) { width = Number(cfg.width) || document.documentElement.scrollWidth; height = Number(cfg.height) || document.documentElement.scrollHeight; }
    send({ type: "ready", fps, frames, width, height, scenes });
    await show(Number(cfg.start) || 0);
  }, (e) => oops(e && e.message || e));
})();
