// The share link's review pages (a site open for testing, a pinned live site): the one script any share page runs.
// Served as a static file under the link (/share/p/<token>/preview.js) with script-src 'self': no inline script, no eval,
// and nothing from the server is ever parsed as HTML (every word goes in with textContent). It only talks to its own
// link: GET <link>/pins?target=… and POST <link>/pins. Nothing runs inside the framed site: the notes sit on a clear
// layer over the frame, placed in percent of the frame's own box, one set per screen size. Each size is drawn at its true
// width and height and shrunk to fit, exactly as the OS draws it, so a note lands where it was left on either side.
// (Share Portal Phase 2, 2026-12-11; review round 1.)
(function () {
  "use strict";
  var root = document.getElementById("review");
  if (!root) return;
  var base = root.getAttribute("data-base") || "";
  var target = root.getAttribute("data-target") || "";
  var state = root.getAttribute("data-state");
  var seconds = Number(root.getAttribute("data-seconds")) || 90;
  var voiceOn = root.getAttribute("data-voice") !== "off";
  var MAX_BYTES = 10 * 1024 * 1024;
  var LABEL = { phone: "Phone", tablet: "Tablet", desktop: "Desktop" };
  // the true sizes (src/lib/project-sites.ts DEVICES): the OS draws each the same way
  var SIZE = { phone: [390, 844], tablet: [820, 1180], desktop: [1440, 900] };

  var stage = document.getElementById("rv-stage");
  var wrap = document.getElementById("rv-wrap");
  var layer = document.getElementById("rv-layer");
  var frame = wrap ? wrap.querySelector("iframe") : null;
  var tilt = document.getElementById("rv-tilt");
  var showBtn = document.getElementById("rv-showcase");
  var pinBtn = document.getElementById("rv-pin");
  var leaveBtn = document.getElementById("rv-leave");
  var form = document.getElementById("rv-compose");
  var list = document.getElementById("rv-list");
  var notes = document.getElementById("rv-notes");
  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var narrow = window.matchMedia ? window.matchMedia("(max-width: 700px)") : { matches: false };

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function radios() { return Array.prototype.slice.call(root.querySelectorAll("input[name=size]")); }
  function viewport() { var on = radios().filter(function (r) { return r.checked; })[0]; return on ? on.value : "desktop"; }
  function setViewport(v) { radios().forEach(function (r) { r.checked = r.value === v; }); fit(); render(); }
  // where a note sits in plain words ("Desktop · top left"), as the server words it (src/lib/project-collab.ts pinSpot)
  function spot(p) {
    if (p.x === null || p.y === null || p.x === undefined) return (LABEL[p.viewport] || "") + " · no spot";
    var third = function (n) { return n < 100 / 3 ? 0 : n < 200 / 3 ? 1 : 2; };
    var r = ["top", "middle", "bottom"][third(p.y)], c = ["left", "middle", "right"][third(p.x)];
    return (LABEL[p.viewport] || "") + " · " + (r === "middle" && c === "middle" ? "middle" : r + " " + c);
  }
  function when(iso) {
    var d = new Date(iso);
    return isNaN(d.getTime()) ? "" : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
  function clock(ms) { var s = Math.floor(ms / 1000); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); }

  // ── The frame at its true size, shrunk to fit (never zoomed) ──
  function fit() {
    if (!stage || !wrap || !frame) return;
    if (stage.classList.contains("is-3d") || narrow.matches) {
      frame.style.width = ""; frame.style.height = ""; frame.style.transform = ""; frame.style.transformOrigin = "";
      wrap.style.width = ""; wrap.style.height = ""; wrap.style.overflow = "";
      return;
    }
    var size = SIZE[viewport()] || SIZE.desktop;
    var room = stage.clientWidth - 24, tall = Math.max(420, window.innerHeight - 280);
    var scale = Math.min(1, room / size[0], tall / size[1]);
    if (!(scale > 0)) scale = 1;
    frame.style.width = size[0] + "px";
    frame.style.height = size[1] + "px";
    frame.style.maxWidth = "none";
    frame.style.transformOrigin = "0 0";
    frame.style.transform = "scale(" + scale.toFixed(4) + ")";
    wrap.style.width = Math.round(size[0] * scale) + "px";
    wrap.style.height = Math.round(size[1] * scale) + "px";
    wrap.style.overflow = "hidden";
  }
  window.addEventListener("resize", fit);
  radios().forEach(function (r) { r.addEventListener("change", function () { if (draft && draft.viewport !== viewport()) closeComposer(); fit(); render(); }); });
  fit();

  // ── 3D Showcase: the phone size in a device frame, tilted by drag, arrow keys or a preset; flat with reduced motion ──
  var rx = 0, ry = 0, showing = false, sizeBefore = "desktop";
  var clamp = function (n) { return Math.max(-22, Math.min(22, n)); };
  function setTilt(x, y) {
    if (!wrap) return;
    rx = reduced ? 0 : clamp(x); ry = reduced ? 0 : clamp(y);
    wrap.style.setProperty("--rx", rx.toFixed(1) + "deg");
    wrap.style.setProperty("--ry", ry.toFixed(1) + "deg");
  }
  function showcase(on) {
    if (on === showing || !stage) return;
    showing = on;
    if (on) {
      if (commenting) comment(false);
      sizeBefore = viewport();
      stage.classList.add("is-3d");
      setViewport("phone");
      stage.tabIndex = 0;
      stage.setAttribute("aria-label", "3D Showcase. Drag, or use the arrow keys, to tilt the phone.");
      setTilt(reduced ? 0 : 6, reduced ? 0 : -14);
    } else {
      stage.classList.remove("is-3d", "dragging");
      stage.removeAttribute("tabindex");
      stage.removeAttribute("aria-label");
      setTilt(0, 0);
      setViewport(sizeBefore);
    }
    if (tilt) tilt.hidden = !on || reduced;
    if (showBtn) showBtn.setAttribute("aria-pressed", on ? "true" : "false");
  }
  if (showBtn && stage) {
    showBtn.hidden = false;
    showBtn.addEventListener("click", function () { showcase(!showing); });
  }
  if (tilt) {
    tilt.addEventListener("click", function (e) {
      var b = e.target.closest ? e.target.closest("[data-tilt]") : null;
      if (!b) return;
      var which = b.getAttribute("data-tilt");
      if (which === "left") setTilt(6, -20);
      else if (which === "right") setTilt(6, 20);
      else setTilt(0, 0);
    });
  }
  var drag = null;
  if (stage) {
    stage.addEventListener("pointerdown", function (e) {
      if (!showing || reduced) return;
      drag = { x: e.clientX, y: e.clientY, rx: rx, ry: ry, id: e.pointerId };
      stage.classList.add("dragging");
      try { stage.setPointerCapture(e.pointerId); } catch (_) { /* fine */ }
    });
    stage.addEventListener("pointermove", function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      setTilt(drag.rx - (e.clientY - drag.y) * 0.2, drag.ry + (e.clientX - drag.x) * 0.2);
    });
    var endDrag = function () { drag = null; stage.classList.remove("dragging"); };
    stage.addEventListener("pointerup", endDrag);
    stage.addEventListener("pointercancel", endDrag);
    stage.addEventListener("keydown", function (e) {
      if (!showing || reduced) return;
      var step = { ArrowLeft: [0, -4], ArrowRight: [0, 4], ArrowUp: [4, 0], ArrowDown: [-4, 0] }[e.key];
      if (!step) return;
      e.preventDefault();
      setTilt(rx + step[0], ry + step[1]);
    });
  }

  // ── Pinned notes: only for a visitor signed in with the link's PIN ──
  var commenting = false, pins = [], draft = null, active = null, aim = null;
  function comment(on) {
    if (!layer) return;
    if (on && showing) showcase(false); // Comment mode is flat: notes are placed on the page as it reads
    commenting = on;
    aim = null;
    layer.classList.toggle("capturing", on);
    if (on) layer.tabIndex = 0; else layer.removeAttribute("tabindex");
    layer.setAttribute("aria-label", on ? "Click where the note goes, or move the target with the arrow keys and press Enter. Escape leaves Comment." : "Pinned notes on the page");
    if (pinBtn) pinBtn.setAttribute("aria-pressed", on ? "true" : "false");
    if (!on) closeComposer();
    render();
  }
  if (state !== "open") return;
  if (pinBtn && layer) {
    pinBtn.hidden = false;
    pinBtn.addEventListener("click", function () { comment(!commenting); });
  }
  // a phone: a note goes with the phone size, without a spot
  if (leaveBtn) {
    leaveBtn.hidden = false;
    leaveBtn.addEventListener("click", function () { openComposer({ x: null, y: null, viewport: "phone" }); });
  }

  // markers that would sit on one another are fanned out, so each number can be seen and clicked
  function fanned(shown) {
    var groups = [], out = {};
    shown.forEach(function (p) {
      var g = groups.filter(function (list) { return list.some(function (q) { return Math.abs(q.x - p.x) < 2.5 && Math.abs(q.y - p.y) < 2.5; }); })[0];
      if (g) g.push(p); else groups.push([p]);
    });
    groups.forEach(function (g) { g.forEach(function (p, i) { var mid = (g.length - 1) / 2; out[p.id] = g.length < 2 ? [0, 0] : [(i - mid) * 26, -Math.abs(i - mid) * 6]; }); });
    return out;
  }
  function render() {
    if (layer) {
      while (layer.firstChild) layer.removeChild(layer.firstChild);
      var v = viewport();
      var shown = pins.filter(function (p) { return p.viewport === v && p.x !== null && p.y !== null; });
      var fan = fanned(shown);
      shown.forEach(function (p) {
        var b = el("button", "pin-dot" + (active === p.id ? " on" : ""));
        var f = fan[p.id] || [0, 0];
        b.type = "button";
        b.style.left = "calc(" + p.x + "% + " + f[0] + "px)";
        b.style.top = "calc(" + p.y + "% + " + f[1] + "px)";
        b.setAttribute("aria-label", "Note " + p.n + ": " + (p.body || "Voice note"));
        b.appendChild(el("span", "", p.n));
        b.addEventListener("click", function (e) { e.stopPropagation(); select(p, true); });
        layer.appendChild(b);
      });
      if (commenting && aim && !draft) {
        var t = el("span", "pin-dot target");
        t.style.left = aim.x + "%";
        t.style.top = aim.y + "%";
        t.appendChild(el("span", "", "+"));
        layer.appendChild(t);
      }
      if (draft && draft.viewport === v && draft.x !== null) {
        var d = el("span", "pin-dot draft");
        d.style.left = draft.x + "%";
        d.style.top = draft.y + "%";
        d.appendChild(el("span", "", "+"));
        layer.appendChild(d);
      }
    }
    if (!list) return;
    while (list.firstChild) list.removeChild(list.firstChild);
    if (!pins.length) {
      list.appendChild(el("li", "pin-row", narrow.matches ? "No notes yet. Press Leave a Note to add one."
        : "No pinned notes yet. Turn on Comment, then click the page where something should change."));
    }
    pins.forEach(function (p) {
      var li = el("li", "pin-row" + (active === p.id ? " on" : ""));
      li.id = "pin-" + p.id;
      li.appendChild(el("span", "pin-num", p.n));
      var body = el("div", "pin-body");
      var meta = el("p", "pin-meta");
      if (p.x === null || p.y === null) meta.appendChild(el("span", "vp-chip", spot(p)));
      else {
        var chip = el("button", "vp-chip", p.spot || spot(p));
        chip.type = "button";
        chip.setAttribute("aria-label", "Show note " + p.n + " on the page (" + (p.spot || spot(p)) + ")");
        chip.addEventListener("click", function () { select(p, false); });
        meta.appendChild(chip);
      }
      // the name and the time (review round 1, L10)
      meta.appendChild(el("span", "", (p.by || "") + (p.at ? " · " + when(p.at) : "")));
      if (p.taskId) meta.appendChild(el("span", "", "· Added to Tasks"));
      body.appendChild(meta);
      if (p.body && p.body !== "Voice note") body.appendChild(el("p", "prose", p.body));
      if (p.audio) {
        body.appendChild(el("p", "voice-len", "Voice note" + (p.seconds ? " · " + clock(p.seconds * 1000) : "")));
        var a = el("audio");
        a.controls = true;
        a.preload = "metadata";
        a.src = base + "/pins/" + encodeURIComponent(p.id) + "/audio";
        body.appendChild(a);
        if (p.transcriptStatus === "done" && p.transcript) body.appendChild(el("p", "transcript", p.transcript));
        else body.appendChild(el("p", "meta", p.transcriptStatus === "pending" ? "Voice note saved. Its words are on the way."
          : p.transcriptStatus === "failed" ? "Voice note saved. Its words couldn’t be written out." : "Voice note saved."));
      }
      li.appendChild(body);
      list.appendChild(li);
    });
  }
  // selecting a note: out of the Showcase, and to its own screen size (review round 1)
  function select(p, scroll) {
    if (showing) showcase(false);
    if (p.x !== null && viewport() !== p.viewport) setViewport(p.viewport);
    active = p.id;
    render();
    var row = document.getElementById("pin-" + p.id);
    if (row && scroll && row.scrollIntoView) row.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "nearest" });
  }
  // a voice note's words on their way: looked for again every few seconds, stopping once none are or after ten minutes.
  // A look that fails is tried again with a growing wait (4 s, 8 s, … 60 s), for a few minutes (review round 2, T9).
  var poll = 0, watchedSince = 0, failedSince = 0, fails = 0;
  var WATCH_MS = 10 * 60000, RETRY_MS = 5 * 60000;
  function pending() { return pins.some(function (p) { return p.audio && p.transcriptStatus === "pending"; }); }
  function watch() {
    clearTimeout(poll);
    if (!pending()) { watchedSince = 0; return; }
    if (!watchedSince) watchedSince = Date.now();
    if (Date.now() - watchedSince > WATCH_MS) return;
    poll = setTimeout(function () { if (!document.hidden) load(); else watch(); }, 4000);
  }
  function retry() {
    clearTimeout(poll);
    if (!failedSince) failedSince = Date.now();
    if (Date.now() - failedSince > RETRY_MS) return;
    fails++;
    poll = setTimeout(load, Math.min(60000, 2000 * Math.pow(2, fails)));
  }
  function load() {
    fetch(base + "/pins?target=" + encodeURIComponent(target), { credentials: "same-origin", headers: { accept: "application/json" } })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, status: r.status, j: j }; }); })
      .then(function (x) {
        if (!x.ok) {
          say(x.j && x.j.error ? x.j.error : "Pinned notes couldn’t be loaded.", true);
          // (signed out or the link gone: no use asking again; anything else, try again in a while)
          if (x.status !== 401 && x.status !== 403 && x.status !== 404 && x.status !== 410) retry();
          return;
        }
        fails = 0; failedSince = 0;
        pins = Array.isArray(x.j.pins) ? x.j.pins : [];
        if (notes) notes.hidden = false;
        render();
        watch();
      })
      .catch(function () { if (notes) notes.hidden = false; render(); retry(); });
  }

  function pct(n) { return Math.round(Math.max(0, Math.min(100, n)) * 10) / 10; }
  if (layer) {
    layer.addEventListener("click", function (e) {
      if (!commenting || e.target !== layer) return;
      var box = layer.getBoundingClientRect();
      if (!box.width || !box.height) return;
      openComposer({ x: pct(((e.clientX - box.left) / box.width) * 100), y: pct(((e.clientY - box.top) / box.height) * 100), viewport: viewport() });
    });
    // with Comment on the layer takes the keyboard: the arrow keys move a target, Enter places the note, Escape leaves
    layer.addEventListener("keydown", function (e) {
      if (!commenting || e.target !== layer) return;
      var step = { ArrowLeft: [-2, 0], ArrowRight: [2, 0], ArrowUp: [0, -2], ArrowDown: [0, 2] }[e.key];
      if (step) {
        e.preventDefault();
        var k = e.shiftKey ? 5 : 1;
        aim = { x: pct((aim ? aim.x : 50) + step[0] * k), y: pct((aim ? aim.y : 50) + step[1] * k) };
        render();
      } else if (e.key === "Enter") {
        e.preventDefault();
        var at = aim || { x: 50, y: 50 };
        openComposer({ x: at.x, y: at.y, viewport: viewport() });
      } else if (e.key === "Escape") { e.preventDefault(); comment(false); }
    });
  }

  // ── The composer and its voice note ──
  var where = document.getElementById("rv-where");
  var status = document.getElementById("rv-say");
  var save = document.getElementById("rv-save");
  var recStart = document.getElementById("rv-rec-start"), recStop = document.getElementById("rv-rec-stop");
  var recAgain = document.getElementById("rv-rec-again"), recDrop = document.getElementById("rv-rec-drop");
  var recTime = document.getElementById("rv-rec-time"), recDot = document.getElementById("rv-rec-dot");
  var recAudio = document.getElementById("rv-rec-audio"), recNote = document.getElementById("rv-rec-note");
  // one start at a time: `turn` moves on with every start and every cancel, so a microphone the browser hands over after
  // the composer closed (or after another start) is stopped at once and never records (review round 1)
  var recorder = null, stream = null, chunks = [], clip = null, clipUrl = "", started = 0, ticker = 0, turn = 0, asking = false, clipMs = 0;
  var IDLE = "Voice note · up to " + seconds + " s";

  function say(text, error) {
    if (!status) return;
    status.textContent = text || "";
    status.classList.toggle("error", !!error);
  }
  function openComposer(at) {
    if (!form) return;
    draft = at;
    form.hidden = false;
    // opens on the side away from the spot, never over it
    form.classList.toggle("at-left", at.x !== null && at.x > 50);
    if (where) where.textContent = at.x === null ? (LABEL[at.viewport] || "Phone") + " · No spot" : "Pinned at " + spot(at);
    say("");
    render();
    var box = form.querySelector("textarea");
    if (box) box.focus();
    if (at.x === null && form.scrollIntoView) form.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "nearest" });
  }
  function closeComposer() {
    draft = null;
    stopRecording(true);
    dropClip();
    if (form) { form.hidden = true; form.reset(); }
    say("");
    render();
  }
  if (form) {
    document.getElementById("rv-cancel").addEventListener("click", closeComposer);
    form.addEventListener("keydown", function (e) { if (e.key === "Escape") closeComposer(); });
  }

  var MIMES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"];
  var canRecord = voiceOn && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  var mime = canRecord ? MIMES.filter(function (m) { try { return MediaRecorder.isTypeSupported(m); } catch (_) { return false; } })[0] || "" : "";
  if (!canRecord && recStart) {
    recStart.hidden = true;
    if (recNote) recNote.textContent = "This browser can’t record here. You can still type a note.";
  }
  // Save waits for Stop while a recording runs (review round 1, C2)
  function buttons(mode) {
    if (recStart) { recStart.hidden = (mode !== "idle" && mode !== "asking") || !canRecord; recStart.disabled = mode === "asking"; }
    if (recStop) recStop.hidden = mode !== "rec";
    if (recAgain) recAgain.hidden = mode !== "done";
    if (recDrop) recDrop.hidden = mode !== "done";
    if (recDot) recDot.hidden = mode !== "rec";
    if (recAudio) recAudio.hidden = mode !== "done";
    if (save) { save.disabled = mode === "rec" || mode === "asking"; save.title = save.disabled ? "Stop the recording to save" : ""; }
    if (mode === "asking" && recTime) recTime.textContent = "Waiting for the microphone…";
  }
  function dropClip() {
    clip = null;
    clipMs = 0;
    if (clipUrl) { URL.revokeObjectURL(clipUrl); clipUrl = ""; }
    if (recAudio) recAudio.removeAttribute("src");
    if (recTime) recTime.textContent = IDLE;
    buttons("idle");
  }
  function stopRecording(discard) {
    clearInterval(ticker);
    if (discard) { turn++; asking = false; }
    if (recorder && recorder.state !== "inactive") { recorder.discard = !!discard; recorder.stop(); }
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
    if (discard) recorder = null;
  }
  function startRecording() {
    if (asking || (recorder && recorder.state === "recording")) return;
    dropClip();
    if (recNote) recNote.textContent = "";
    var mine = ++turn;
    asking = true;
    buttons("asking");
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (s) {
      // cancelled, closed or started again while the browser asked: let this microphone go at once
      if (mine !== turn || !form || form.hidden) { s.getTracks().forEach(function (t) { t.stop(); }); return; }
      asking = false;
      stream = s;
      chunks = [];
      try { recorder = mime ? new MediaRecorder(s, { mimeType: mime }) : new MediaRecorder(s); }
      catch (_) { stopRecording(true); buttons("idle"); if (recNote) recNote.textContent = "This browser can’t record here. You can still type a note."; return; }
      var me = recorder;
      me.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
      me.onstop = function () {
        if (me.discard) return;
        var type = (me.mimeType || mime || "audio/webm").split(";")[0];
        var blob = new Blob(chunks, { type: type });
        if (!blob.size) { if (recNote) recNote.textContent = "Nothing was recorded. Try again."; buttons("idle"); return; }
        if (blob.size > MAX_BYTES) { if (recNote) recNote.textContent = "That recording is over 10 MB. Record a shorter one."; buttons("idle"); return; }
        clip = blob;
        clipMs = Math.min(seconds * 1000, Date.now() - started);
        clipUrl = URL.createObjectURL(blob);
        if (recAudio) recAudio.src = clipUrl;
        if (recTime) recTime.textContent = "Voice note · " + clock(clipMs);
        buttons("done");
      };
      // a recorder that won't start lets the microphone go at once (review round 2, T8)
      try { me.start(1000); } catch (_) {
        me.discard = true;
        stopRecording(true);
        buttons("idle");
        if (recTime) recTime.textContent = IDLE;
        if (recNote) recNote.textContent = "This browser can’t record here. You can still type a note.";
        return;
      }
      started = Date.now();
      buttons("rec");
      if (recTime) recTime.textContent = "Recording 0:00 / " + clock(seconds * 1000);
      ticker = setInterval(function () {
        var gone = Date.now() - started;
        if (recTime) recTime.textContent = "Recording " + clock(gone) + " / " + clock(seconds * 1000);
        if (gone >= seconds * 1000) stopRecording(false);
      }, 250);
    }).catch(function () {
      if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
      if (mine !== turn) return;
      asking = false;
      if (recNote) recNote.textContent = "The microphone isn’t available. You can still type a note.";
      buttons("idle");
      if (recTime) recTime.textContent = IDLE;
    });
  }
  if (recStart) recStart.addEventListener("click", startRecording);
  if (recStop) recStop.addEventListener("click", function () { stopRecording(false); });
  if (recAgain) recAgain.addEventListener("click", startRecording);
  if (recDrop) recDrop.addEventListener("click", dropClip);
  buttons("idle");

  function extOf(type) { return /mp4|m4a|aac/.test(type) ? "m4a" : /ogg/.test(type) ? "ogg" : /wav/.test(type) ? "wav" : "webm"; }
  if (form) form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (!draft) { say("Click the page where the note goes first.", true); return; }
    if (asking || (recorder && recorder.state === "recording")) { say("Stop the recording first.", true); return; }
    var text = (form.elements.body.value || "").trim();
    if (!text && !clip) { say("Type a note or record a voice note.", true); return; }
    var fields = { target: target, viewport: draft.viewport, x: draft.x === null ? "" : String(draft.x), y: draft.y === null ? "" : String(draft.y), body: text,
      task: form.elements.task && form.elements.task.checked ? "1" : "" };
    if (clip) fields.seconds = String(Math.round(clipMs / 1000));
    var body;
    if (clip) {
      body = new FormData();
      Object.keys(fields).forEach(function (k) { body.append(k, fields[k]); });
      body.append("file", clip, "voice." + extOf(clip.type));
    } else {
      body = new URLSearchParams();
      Object.keys(fields).forEach(function (k) { body.append(k, fields[k]); });
    }
    if (save) save.disabled = true;
    say(clip ? "Saving the note and its voice note…" : "Saving…");
    fetch(base + "/pins", { method: "POST", credentials: "same-origin", body: body, headers: { accept: "application/json" } })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, status: r.status, j: j }; }); })
      .then(function (x) {
        if (save) save.disabled = false;
        if (!x.ok || !x.j || !x.j.pin) {
          say(x.j && x.j.error ? x.j.error : x.status === 413 ? "That voice note is too big. Record a shorter one." : "That couldn’t be saved. Try again.", true);
          return;
        }
        pins.push(x.j.pin);
        var saved = x.j.pin;
        closeComposer();
        if (notes) notes.hidden = false;
        select(saved, true);
        var row = document.getElementById("pin-" + saved.id);
        if (row) row.appendChild(el("p", "rv-say", "Note saved."));
        watch();
      })
      .catch(function () { if (save) save.disabled = false; say("Couldn’t reach the project page. Check the connection and try again.", true); });
  });

  load();
})();
