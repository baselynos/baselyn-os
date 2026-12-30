// Renders one Field Manual slide at any size and aspect. Every style is inline (no classes) so the same DOM can be
// serialized into a PNG (src/lib/render-png.ts) and looks identical in the editor, present mode and the export.
// Sizes are the class deck's 1920×1080 pixel values times `u`; portrait/square panels use a larger unit so type stays
// readable on a phone (a 1080-wide panel uses u ≈ 0.96 instead of 0.56).
import type { CSSProperties, ReactNode } from "react";
import { ASPECTS, marks, themeOf, type Aspect, type Slide, type SlideImage } from "../lib/slides";
import { deckSlideHtml } from "../lib/deck-html";

export function unitFor(aspect: Aspect, width: number) {
  const a = ASPECTS[aspect];
  return a.w > a.h ? width / 1920 : width / 1130;
}

// `theme`: lib/slides THEMES. Left out, it's the Field Manual look (every Content deck); Office decks pass their own.
export function SlideView({ slide, n = 1, aspect = "16:9", width, style, theme }: { slide: Slide; n?: number; aspect?: Aspect; width: number; style?: CSSProperties; theme?: string }) {
  const T = themeOf(theme), C = T.c, F = T.f, field = T.id === "field";
  const up = T.upper ? "uppercase" as const : "none" as const; // headlines shout only in the Field Manual
  const A = ASPECTS[aspect];
  const W = width, H = (width * A.h) / A.w;
  const u = unitFor(aspect, width);
  const px = (v: number) => `${v * u}px`;
  const portrait = A.h > A.w;
  const tall = A.h / A.w >= 1.5; // 9:16
  const bone = slide.ground === "bone";
  const fg = bone ? C.night : C.bone;
  const muted = bone ? C.inkSoft : C.steel;
  const body = bone ? C.ink : C.mist;
  const pad = portrait ? 80 : 100;
  const hasHazard = slide.layout === "title" && field;
  const texture = (slide.layout === "title" || slide.layout === "statement") && !bone && field;

  // ==text== → the one signal element: yellow text on night, a yellow block with night text on bone (never yellow on bone)
  const hi = (text: string | undefined, block = false): ReactNode =>
    marks(text ?? "").map(([t, on], i) => !on ? <span key={i}>{t}</span>
      : block || bone ? <span key={i} style={{ background: C.signal, color: C.night, padding: `0 ${px(18)}` }}>{t}</span>
      : <span key={i} style={{ color: C.signal }}>{t}</span>);
  const lines = (t: string | undefined) => (t ?? "").split("\n").filter((x) => x.trim());

  const header = (
    <div style={{ display: "flex", alignItems: "baseline", gap: px(20), fontFamily: F.mono, fontSize: px(26), letterSpacing: px(4), textTransform: "uppercase" }}>
      <span style={{ fontWeight: 600, color: C.alert }}>{String(n).padStart(2, "0")}</span>
      <span style={{ color: muted }}>{slide.label}</span>
    </div>
  );
  const head = field || slide.label?.trim() ? header : null;
  const h2 = slide.title ? (
    <h2 style={{ margin: `${px(26)} 0 0`, fontFamily: F.display, fontWeight: T.weight, fontSize: px(portrait ? 92 : 96), lineHeight: field ? 0.98 : 1.08, letterSpacing: field ? px(2) : 0, color: fg, textTransform: up, whiteSpace: "pre-line" }}>{hi(slide.title)}</h2>
  ) : null;
  const sub = (text: string | undefined, mono = false) => text?.trim() ? (
    <div style={{ marginTop: px(40), fontFamily: mono ? F.mono : F.body, fontSize: px(mono ? 28 : 32), letterSpacing: mono ? px(2) : undefined, lineHeight: 1.4, color: mono ? (bone ? C.alert : C.signal) : body, textTransform: mono ? "uppercase" : undefined }}>{text}</div>
  ) : null;
  const photo = (img: SlideImage | null | undefined, w: number, h: number, tilt: number, extra?: CSSProperties) => img?.src ? (
    <div style={{ width: px(w), height: px(h), background: C.white, border: `${px(6)} solid ${C.signal}`, transform: `rotate(${field ? tilt : 0}deg)`, overflow: "hidden", flexShrink: 0, ...extra }}>
      <img src={img.src} alt="" crossOrigin="anonymous" style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: `${img.x ?? 50}% ${img.y ?? 20}%`, display: "block" }} />
    </div>
  ) : null;
  const screen = (img: SlideImage | null | undefined, extra?: CSSProperties) => (
    <div style={{ background: bone ? C.white : C.night2, border: `${px(2)} solid ${bone ? C.lineBone : C.olive}`, display: "flex", alignItems: "center", justifyContent: "center", position: "relative", overflow: "hidden", ...extra }}>
      {img?.src
        ? <img src={img.src} alt="" crossOrigin="anonymous" style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", display: "block" }} />
        : <div style={{ fontFamily: F.mono, fontSize: px(26), letterSpacing: px(2), color: C.steel }}>[ SCREEN PROOF ]</div>}
    </div>
  );

  // An imported class-deck slide: its own 1920×1080 design, scaled to fit (letterboxed on other aspects)
  if (slide.layout === "html") {
    const k = Math.min(W / 1920, H / 1080);
    return (
      <div style={{ position: "relative", width: W, height: H, overflow: "hidden", background: "#0d0f12", ...style }}>
        <div style={{ position: "absolute", left: (W - 1920 * k) / 2, top: (H - 1080 * k) / 2, width: 1920, height: 1080, transform: `scale(${k})`, transformOrigin: "0 0", fontFamily: F.body, lineHeight: "normal" }}
          dangerouslySetInnerHTML={{ __html: deckSlideHtml(slide.frame ?? "", slide.html ?? "") }} />
      </div>
    );
  }
  // One picture filling the slide (an exported slide, a photo) — letterboxed on the ground colour, nothing else
  if (slide.layout === "picture") {
    return (
      <div style={{ position: "relative", width: W, height: H, overflow: "hidden", background: bone ? C.bone : C.night, display: "flex", alignItems: "center", justifyContent: "center", ...style }}>
        {slide.image?.src
          ? <img src={slide.image.src} alt="" style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", display: "block" }} />
          : <div style={{ fontFamily: F.mono, fontSize: px(26), letterSpacing: px(2), color: C.steel }}>[ PICTURE ]</div>}
      </div>
    );
  }

  let content: ReactNode;
  const items = slide.items ?? [];
  switch (slide.layout) {
    case "title": {
      const title = (
        <h1 style={{ margin: 0, fontFamily: F.display, fontWeight: T.weight, fontSize: px(portrait ? 128 : field ? 150 : 124), lineHeight: field ? 0.94 : 1.05, letterSpacing: field ? px(2) : 0, color: fg, textTransform: up, whiteSpace: "pre-line" }}>{hi(slide.title)}</h1>
      );
      content = (
        <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
          <div style={{ display: "flex", gap: px(24), alignItems: "center" }}>
            {field ? <div style={{ width: px(72), height: px(72), background: C.signal, display: "flex", alignItems: "center", justifyContent: "center", fontFamily: F.display, fontWeight: 800, fontSize: px(46), color: C.night, flexShrink: 0 }}>B</div> : <div style={{ width: px(120), height: px(10), background: C.signal, flexShrink: 0 }} />}
            {slide.tag?.trim() ? <div style={{ fontFamily: F.mono, fontSize: px(24), letterSpacing: px(3), color: bone ? C.night : C.signal, border: `${px(2)} solid ${bone ? C.night : "rgba(254,176,25,.5)"}`, padding: `${px(10)} ${px(18)}`, textTransform: "uppercase" }}>{slide.tag}</div> : null}
          </div>
          {portrait ? (
            <>
              <div style={{ marginTop: px(70) }}>{title}</div>
              <div style={{ flex: 1, minHeight: 0, display: "flex", justifyContent: "flex-end", alignItems: "flex-end", paddingTop: px(40) }}>
                {photo(slide.image, tall ? 560 : 420, tall ? 760 : 520, 2.5)}
              </div>
            </>
          ) : (
            <div style={{ flex: 1, display: "flex", alignItems: "center", gap: px(60) }}>
              <div style={{ flex: 1, minWidth: 0 }}>{title}</div>
              {photo(slide.image, 480, 620, 2.5, { marginRight: px(20) })}
            </div>
          )}
          {slide.sub?.trim() ? <div style={{ marginTop: px(30), fontFamily: F.mono, fontSize: px(26), letterSpacing: px(2), color: muted, textTransform: "uppercase" }}>{slide.sub}</div> : null}
        </div>
      );
      break;
    }
    case "statement":
      content = (
        <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
          {head}
          <div style={{ flex: 1, display: "flex", alignItems: "center" }}>
            <div style={{ fontFamily: F.display, fontWeight: T.weight, fontSize: px(portrait ? 112 : 130), lineHeight: field ? 1.05 : 1.12, letterSpacing: field ? px(2) : 0, color: fg, textTransform: up, whiteSpace: "pre-line" }}>{hi(slide.title, true)}</div>
          </div>
          {slide.sub?.trim() ? <div style={{ fontFamily: F.body, fontSize: px(36), lineHeight: 1.4, color: body }}>{slide.sub}</div> : null}
        </div>
      );
      break;
    case "cards":
      content = (
        <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
          {head}{h2}
          <div style={{ display: "flex", flexDirection: portrait ? "column" : "row", gap: px(portrait ? 24 : 36), marginTop: px(portrait ? 50 : 80), alignItems: "stretch" }}>
            {items.map((it, i) => (
              <div key={i} style={{ flex: portrait ? undefined : 1, background: bone ? C.white : C.night2, border: `${px(2)} solid ${bone ? C.lineBone : C.olive}`, borderTop: `${px(8)} solid ${C.alert}`, padding: `${px(portrait ? 30 : 44)} ${px(44)} ${px(portrait ? 34 : 50)}` }}>
                <div style={{ fontFamily: F.display, fontWeight: T.weight, fontSize: px(portrait ? 54 : 60), letterSpacing: field ? px(2) : 0, color: fg, textTransform: up, lineHeight: 1 }}>{it.head}</div>
                {it.text ? <div style={{ fontFamily: F.body, fontSize: px(32), lineHeight: 1.45, color: body, marginTop: px(16), whiteSpace: "pre-line" }}>{it.text}</div> : null}
              </div>
            ))}
          </div>
          <div style={{ flex: 1 }} />
          {sub(slide.sub, true)}
        </div>
      );
      break;
    case "steps":
      content = (
        <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
          {head}{h2}
          <div style={{ display: "flex", flexDirection: "column", gap: px(portrait ? 22 : 30), marginTop: px(portrait ? 50 : 80) }}>
            {items.map((it, i) => (
              <div key={i} style={{ display: "flex", alignItems: portrait ? "flex-start" : "center", flexDirection: portrait ? "column" : "row", gap: px(portrait ? 8 : 28), background: bone ? C.white : C.night2, border: `${px(2)} solid ${bone ? C.lineBone : C.olive}`, padding: `${px(26)} ${px(36)}` }}>
                <span style={{ fontFamily: F.mono, fontSize: px(28), fontWeight: 600, color: C.alert, whiteSpace: "nowrap", textTransform: "uppercase" }}>{it.head || `STEP ${i + 1}`}</span>
                <span style={{ fontFamily: F.body, fontWeight: 500, fontSize: px(36), color: fg, lineHeight: 1.3 }}>{it.text}</span>
              </div>
            ))}
          </div>
          <div style={{ flex: 1 }} />
          {sub(slide.sub)}
        </div>
      );
      break;
    case "list":
      content = (
        <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
          {head}{h2}
          <div style={{ flex: 1, display: "flex", flexDirection: portrait ? "column" : "row", gap: px(60), marginTop: px(portrait ? 50 : 80), minHeight: 0 }}>
            <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: px(30) }}>
              {items.map((it, i) => (
                <div key={i} style={{ display: "flex", alignItems: "baseline", gap: px(28), flexDirection: portrait ? "column" : "row" }}>
                  <span style={{ fontFamily: F.mono, fontSize: px(28), color: bone ? C.alert : C.signal, width: portrait ? undefined : px(280), flexShrink: 0, textTransform: "uppercase" }}>{it.head}</span>
                  <span style={{ fontFamily: F.body, fontSize: px(38), color: fg, lineHeight: 1.3 }}>{it.text}</span>
                </div>
              ))}
            </div>
            {slide.image?.src && !portrait ? photo(slide.image, 420, 560, -2, { alignSelf: "center" }) : null}
            {slide.image?.src && portrait ? <div style={{ display: "flex", justifyContent: "flex-end" }}>{photo(slide.image, tall ? 460 : 340, tall ? 600 : 420, -2)}</div> : null}
          </div>
          {slide.sub?.trim() ? <div style={{ marginTop: px(30), fontFamily: F.body, fontSize: px(32), fontStyle: "italic", color: body }}>{slide.sub}</div> : null}
        </div>
      );
      break;
    case "compare": {
      const [a, b] = [items[0] ?? { head: "", text: "" }, items[1] ?? { head: "", text: "" }];
      const col = (it: typeof a, win: boolean) => (
        <div style={{ flex: 1, background: win ? (bone ? C.bone2 : C.night) : bone ? C.white : C.night2, border: win ? `${px(4)} solid ${bone ? C.night : C.signal}` : `${px(2)} solid ${bone ? C.lineBone : C.olive}`, padding: `${px(portrait ? 34 : 44)} ${px(48)}` }}>
          <div style={{ fontFamily: F.mono, fontSize: px(26), letterSpacing: px(3), color: win ? (bone ? C.alert : C.signal) : muted, marginBottom: px(portrait ? 20 : 28), textTransform: "uppercase" }}>{it.head}</div>
          <div style={{ display: "flex", flexDirection: "column", gap: px(portrait ? 14 : 22), fontFamily: F.body, fontWeight: win ? 500 : 400, fontSize: px(34), lineHeight: 1.35, color: win ? fg : body }}>
            {lines(it.text).map((l, i) => <div key={i}>{l}</div>)}
          </div>
        </div>
      );
      content = (
        <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
          {head}{h2}
          <div style={{ display: "flex", flexDirection: portrait ? "column" : "row", gap: px(portrait ? 24 : 40), marginTop: px(portrait ? 50 : 80) }}>{col(a, false)}{col(b, true)}</div>
          <div style={{ flex: 1 }} />
          {sub(slide.sub)}
        </div>
      );
      break;
    }
    case "proof":
      content = (
        <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
          {head}{h2}
          <div style={{ flex: 1, display: "flex", flexDirection: portrait ? "column" : "row", gap: px(portrait ? 40 : 80), marginTop: px(portrait ? 50 : 80), minHeight: 0 }}>
            <div style={{ flex: portrait ? undefined : "0 0 " + px(840), display: "grid", gridTemplateColumns: portrait ? "1fr" : `${px(240)} 1fr`, columnGap: px(32), rowGap: px(portrait ? 14 : 36), alignContent: "start", alignItems: "baseline" }}>
              {items.map((it, i) => [
                <span key={`h${i}`} style={{ fontFamily: F.mono, fontSize: px(25), fontWeight: 600, letterSpacing: px(1), color: C.alert, textTransform: "uppercase", marginTop: portrait && i ? px(18) : 0 }}>{it.head}</span>,
                <span key={`t${i}`} style={{ fontFamily: F.body, fontSize: px(32), lineHeight: 1.35, color: fg }}>{it.text}</span>,
              ])}
            </div>
            {screen(slide.image, { flex: 1, minHeight: px(portrait ? 360 : 440), maxHeight: px(portrait ? 900 : 560) })}
          </div>
          {sub(slide.sub)}
        </div>
      );
      break;
    case "bars": {
      const max = Math.max(1, ...items.map((i) => Math.abs(i.value ?? 0)));
      content = (
        <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
          {head}{h2}
          <div style={{ display: "flex", flexDirection: "column", gap: px(portrait ? 30 : 34), marginTop: px(portrait ? 60 : 90) }}>
            {items.map((it, i) => (
              <div key={i} style={{ display: "grid", gridTemplateColumns: portrait ? "1fr" : `${px(340)} 1fr`, alignItems: "center", columnGap: px(30), rowGap: px(10) }}>
                <span style={{ fontFamily: F.cond, fontWeight: 600, fontSize: px(36), color: fg }}>{it.head}</span>
                <div style={{ display: "flex", alignItems: "center", gap: px(20) }}>
                  <div style={{ height: px(44), width: `${(Math.abs(it.value ?? 0) / max) * (portrait ? 72 : 80)}%`, minWidth: px(6), background: it.hi ? C.signal : bone ? C.olive : C.olive }} />
                  <span style={{ fontFamily: F.mono, fontSize: px(28), color: it.hi ? (bone ? C.night : C.signal) : muted, whiteSpace: "nowrap" }}>{it.text || it.value}</span>
                </div>
              </div>
            ))}
            <div style={{ height: px(3), background: bone ? C.night : C.olive, marginLeft: portrait ? 0 : px(370) }} />
          </div>
          <div style={{ flex: 1 }} />
          {sub(slide.sub)}
        </div>
      );
      break;
    }
    // ── the plain layouts Office decks add ──
    case "bullets":
      content = (
        <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
          {head}{h2}
          <div style={{ display: "flex", flexDirection: "column", gap: px(items.length > 5 ? 20 : 30), marginTop: px(portrait ? 50 : 70) }}>
            {items.map((it, i) => (
              <div key={i} style={{ display: "flex", gap: px(28), alignItems: "flex-start" }}>
                <span style={{ width: px(16), height: px(16), background: bone ? C.alert : C.signal, flexShrink: 0, marginTop: px(items.length > 5 ? 17 : 20) }} />
                <span style={{ fontFamily: F.body, fontSize: px(items.length > 5 ? 36 : 42), lineHeight: 1.3, color: fg, whiteSpace: "pre-line" }}>{it.head ? <b>{it.head} </b> : null}{it.text}</span>
              </div>
            ))}
          </div>
          <div style={{ flex: 1 }} />
          {sub(slide.sub)}
        </div>
      );
      break;
    case "columns": {
      const col = (it: { head: string; text: string } | undefined) => (
        <div style={{ flex: 1, minWidth: 0, borderTop: `${px(6)} solid ${bone ? C.alert : C.signal}`, paddingTop: px(26) }}>
          {it?.head ? <div style={{ fontFamily: F.display, fontWeight: T.weight, fontSize: px(46), letterSpacing: field ? px(2) : 0, color: fg, textTransform: up, lineHeight: 1.1, marginBottom: px(22) }}>{it.head}</div> : null}
          <div style={{ display: "flex", flexDirection: "column", gap: px(16), fontFamily: F.body, fontSize: px(34), lineHeight: 1.32, color: body }}>
            {lines(it?.text).map((l, i) => <div key={i}>{l}</div>)}
          </div>
        </div>
      );
      content = (
        <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
          {head}{h2}
          <div style={{ display: "flex", flexDirection: portrait ? "column" : "row", gap: px(portrait ? 40 : 70), marginTop: px(portrait ? 50 : 70) }}>{col(items[0])}{col(items[1])}</div>
          <div style={{ flex: 1 }} />
          {sub(slide.sub)}
        </div>
      );
      break;
    }
    case "quote":
      content = (
        <div style={{ display: "flex", flexDirection: "column", height: "100%", justifyContent: "center" }}>
          <div style={{ fontFamily: F.display, fontWeight: T.weight, fontSize: px(200), lineHeight: 0.7, color: bone ? C.alert : C.signal, height: px(110) }}>“</div>
          <div style={{ fontFamily: F.display, fontWeight: field ? 800 : 500, fontSize: px(portrait ? 84 : 88), lineHeight: 1.14, letterSpacing: field ? px(1) : 0, color: fg, textTransform: up, whiteSpace: "pre-line" }}>{hi(slide.title, true)}</div>
          {slide.sub?.trim() ? <div style={{ marginTop: px(50), fontFamily: F.mono, fontSize: px(28), letterSpacing: px(2), color: muted, textTransform: "uppercase" }}>— {slide.sub}</div> : null}
        </div>
      );
      break;
    case "section":
      content = (
        <div style={{ display: "flex", flexDirection: "column", height: "100%", justifyContent: "center" }}>
          {slide.label?.trim() ? <div style={{ fontFamily: F.mono, fontSize: px(30), letterSpacing: px(5), color: bone ? C.alert : C.signal, textTransform: "uppercase", marginBottom: px(30) }}>{slide.label}</div> : null}
          <div style={{ fontFamily: F.display, fontWeight: T.weight, fontSize: px(portrait ? 130 : 150), lineHeight: field ? 0.96 : 1.05, letterSpacing: field ? px(2) : 0, color: fg, textTransform: up, whiteSpace: "pre-line" }}>{hi(slide.title)}</div>
          <div style={{ width: px(220), height: px(10), background: bone ? C.alert : C.signal, marginTop: px(44) }} />
          {slide.sub?.trim() ? <div style={{ marginTop: px(36), fontFamily: F.body, fontSize: px(36), lineHeight: 1.4, color: body }}>{slide.sub}</div> : null}
        </div>
      );
      break;
    case "image":
      content = (
        <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
          {head}{h2}
          {screen(slide.image, { flex: 1, marginTop: px(portrait ? 40 : 50), minHeight: 0 })}
          {sub(slide.sub)}
        </div>
      );
      break;
  }

  return (
    <div style={{ position: "relative", width: W, height: H, overflow: "hidden", background: bone ? C.bone : C.night, color: fg, fontFamily: F.body, boxSizing: "border-box", ...style }}>
      {texture ? <div style={{ position: "absolute", inset: 0, background: `repeating-linear-gradient(45deg, transparent 0 ${px(60)}, rgba(254,176,25,.04) ${px(60)} ${px(120)})` }} /> : null}
      <div style={{ position: "absolute", inset: 0, padding: `${px(portrait ? 90 : 100)} ${px(pad)} ${px(hasHazard ? 90 : portrait ? 90 : 110)}`, boxSizing: "border-box" }}>{content}</div>
      {hasHazard ? <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: px(26), background: `repeating-linear-gradient(45deg, ${C.signal} 0 ${px(32)}, ${C.night} ${px(32)} ${px(64)})` }} /> : null}
    </div>
  );
}
