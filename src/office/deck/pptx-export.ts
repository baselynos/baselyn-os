// A deck → PowerPoint (.pptx), with pptxgenjs (MIT). Two ways:
//   • editable (the default): every slide is rebuilt from real PowerPoint text boxes, bullets, shapes and pictures in the
//     same places the OS draws them, with the theme's colours, the background and the speaker notes. Text stays text.
//     PowerPoint has no way to carry fonts, so it shows the theme's fonts only where they're installed.
//   • as pictures: each slide is one full-bleed PNG (made by the caller in the browser) plus its notes — looks exactly
//     the same everywhere, but can't be edited.
// No DOM: runs in Node too. Pictures must already be data URLs (the caller resolves the OS's own art first).
import PptxGenJS from "pptxgenjs";
import { marks, themeOf, type DeckFile, type Slide } from "../../lib/slides.ts";
import { OS_AUTHOR } from "../../lib/office.ts";

type Pptx = InstanceType<typeof PptxGenJS>;
type PSlide = ReturnType<Pptx["addSlide"]>;
const Ctor: typeof PptxGenJS = (PptxGenJS as any).default ?? PptxGenJS;
const W = 1920, H = 1080, PAD = 100;
const inch = (px: number) => Math.round((px / 144) * 1000) / 1000; // the 1920 × 1080 design on a 13.33 × 7.5 in slide
const pt = (px: number) => Math.round(px * 0.5 * 10) / 10;
const hex = (c: string) => c.replace("#", "").toUpperCase();
const box = (x: number, y: number, w: number, h: number) => ({ x: inch(x), y: inch(y), w: inch(w), h: inch(h) });

/** A picture's pixel size, read from its header (PNG, JPEG, GIF, WebP), so it can be fitted without a DOM. */
export function imageSize(src: string): { w: number; h: number; type: string } | null {
  const m = /^data:image\/(png|jpeg|gif|webp);base64,(.*)$/s.exec(src);
  if (!m) return null;
  const bin = atob(m[2].slice(0, 400_000));
  const b = (i: number) => bin.charCodeAt(i);
  if (m[1] === "png") return { w: (b(16) << 24) | (b(17) << 16) | (b(18) << 8) | b(19), h: (b(20) << 24) | (b(21) << 16) | (b(22) << 8) | b(23), type: "png" };
  if (m[1] === "gif") return { w: b(6) | (b(7) << 8), h: b(8) | (b(9) << 8), type: "gif" };
  if (m[1] === "webp") return bin.slice(12, 16) === "VP8X" ? { w: 1 + (b(24) | (b(25) << 8) | (b(26) << 16)), h: 1 + (b(27) | (b(28) << 8) | (b(29) << 16)), type: "webp" } : null;
  for (let i = 2; i < bin.length - 9;) { // JPEG: walk the segments to the frame header
    if (b(i) !== 0xff) { i++; continue; }
    const k = b(i + 1);
    if (k >= 0xc0 && k <= 0xcf && k !== 0xc4 && k !== 0xc8 && k !== 0xcc) return { w: (b(i + 7) << 8) | b(i + 8), h: (b(i + 5) << 8) | b(i + 6), type: "jpeg" };
    i += 2 + ((b(i + 2) << 8) | b(i + 3));
  }
  return null;
}

function draw(pptx: Pptx, s: PSlide, deck: DeckFile, slide: Slide, n: number) {
  const T = themeOf(deck.theme), C = T.c, field = T.id === "field";
  const bone = slide.ground === "bone";
  const fg = hex(bone ? C.night : C.bone), muted = hex(bone ? C.inkSoft : C.steel), body = hex(bone ? C.ink : C.mist), accent = hex(bone ? C.alert : C.signal);
  const panel = hex(bone ? C.white : C.night2), line = hex(bone ? C.lineBone : C.olive);
  const up = (t: string | undefined) => (T.upper ? (t ?? "").toUpperCase() : t ?? "");
  const items = slide.items ?? [];
  s.background = { color: hex(bone ? C.bone : C.night) };
  // ==word== → the one highlight: accent text on a dark ground, a marked block on a light one
  const runs = (text: string | undefined, o: Record<string, unknown>, block = false) => marks(up(text)).map(([t, on]) => ({ text: t, options: { ...o, ...(on ? (block || bone ? { highlight: hex(C.signal), color: hex(C.night) } : { color: hex(C.signal) }) : {}) } }));
  const text = (t: string | any[], x: number, y: number, w: number, h: number, o: Record<string, unknown> = {}) => { if (typeof t === "string" ? t.trim() : t.length) s.addText(t as any, { ...box(x, y, w, h), margin: 0, valign: "top", fontFace: T.ppt.body, color: fg, ...o } as any); };
  const rect = (x: number, y: number, w: number, h: number, fill: string | null, border?: { color: string; px: number }) => s.addShape(pptx.ShapeType.rect, { ...box(x, y, w, h), fill: fill ? { color: fill } : { type: "none" }, line: border ? { color: border.color, width: Math.max(0.5, border.px * 0.5) } : { type: "none" } } as any);
  const picture = (src: string | undefined, x: number, y: number, w: number, h: number) => {
    const size = src ? imageSize(src) : null;
    if (!src || !size || size.type === "webp") return false; // PowerPoint doesn't read WebP
    const k = Math.min(w / size.w, h / size.h), iw = size.w * k, ih = size.h * k;
    s.addImage({ data: src.replace(/^data:/, ""), ...box(x + (w - iw) / 2, y + (h - ih) / 2, iw, ih) } as any);
    return true;
  };
  const lines = (t: string | undefined) => (t ?? "").split("\n").filter((x) => x.trim());
  const mono = { fontFace: T.ppt.mono }, display = { fontFace: T.ppt.display, bold: true };

  // the section line ("02  BLK 1 · THE PROBLEM") and the headline most layouts share
  let y = PAD;
  const head = () => {
    if (!(field || slide.label?.trim())) return;
    text([{ text: `${String(n).padStart(2, "0")}  `, options: { ...mono, fontSize: pt(26), color: hex(C.alert), bold: true } }, { text: (slide.label ?? "").toUpperCase(), options: { ...mono, fontSize: pt(26), color: muted } }], PAD, y, W - PAD * 2, 40);
    y += 52;
  };
  const title = (size = 96) => {
    if (!slide.title?.trim()) return;
    const rows = Math.max(1, lines(slide.title).length), h = rows * size * 1.08 + 10;
    text(runs(slide.title, { ...display, fontSize: pt(size), color: fg }), PAD, y, W - PAD * 2, h, { lineSpacingMultiple: field ? 0.9 : 1 });
    y += h;
  };
  const bottom = (t: string | undefined, monoLine = false) => { if (t?.trim()) text(monoLine ? t.toUpperCase() : t, PAD, H - 110 - 56, W - PAD * 2, 56, monoLine ? { ...mono, fontSize: pt(28), color: accent, valign: "bottom" } : { fontSize: pt(32), color: body, valign: "bottom" }); };

  switch (slide.layout) {
    case "title": {
      const has = !!slide.image?.src && !!imageSize(slide.image.src);
      if (field) { rect(PAD, PAD, 72, 72, hex(C.signal)); text("B", PAD, PAD, 72, 72, { ...display, fontSize: pt(46), color: hex(C.night), align: "center", valign: "middle" }); }
      else rect(PAD, PAD + 30, 120, 10, hex(C.signal));
      if (slide.tag?.trim()) text(slide.tag.toUpperCase(), PAD + (field ? 96 : 150), PAD + 12, 1200, 48, { ...mono, fontSize: pt(24), color: bone ? hex(C.night) : hex(C.signal), valign: "middle" });
      text(runs(slide.title, { ...display, fontSize: pt(field ? 150 : 124), color: fg }), PAD, 230, has ? 1080 : W - PAD * 2, 640, { valign: "middle", lineSpacingMultiple: field ? 0.88 : 1, fit: "shrink" });
      if (has) { rect(1300, 215, 500, 640, hex(C.white), { color: hex(C.signal), px: 6 }); picture(slide.image!.src, 1310, 225, 480, 620); }
      if (slide.sub?.trim()) text(slide.sub.toUpperCase(), PAD, H - (field ? 150 : 130), W - PAD * 2, 40, { ...mono, fontSize: pt(26), color: muted });
      if (field) for (let x = 0; x < W; x += 64) rect(x, H - 26, 32, 26, hex(C.signal));
      break;
    }
    case "statement":
      head();
      text(runs(slide.title, { ...display, fontSize: pt(130), color: fg }, true), PAD, y + 20, W - PAD * 2, H - y - 260, { valign: "middle", lineSpacingMultiple: 0.95, fit: "shrink" });
      if (slide.sub?.trim()) text(slide.sub, PAD, H - 110 - 110, W - PAD * 2, 110, { fontSize: pt(36), color: body, valign: "bottom" });
      break;
    case "cards": {
      head(); title();
      const k = Math.max(1, items.length), gap = 36, w = (W - PAD * 2 - gap * (k - 1)) / k, top = y + 70, h = 360;
      items.forEach((it, i) => {
        const x = PAD + i * (w + gap);
        rect(x, top, w, h, panel, { color: line, px: 2 });
        rect(x, top, w, 8, hex(C.alert));
        text(up(it.head), x + 44, top + 48, w - 88, 70, { ...display, fontSize: pt(60), color: fg });
        text(it.text, x + 44, top + 130, w - 88, h - 160, { fontSize: pt(32), color: body, fit: "shrink" });
      });
      bottom(slide.sub, true);
      break;
    }
    case "steps": {
      head(); title();
      const top = y + 70, rowH = Math.min(110, (H - top - 170) / Math.max(1, items.length) - 24);
      items.forEach((it, i) => {
        const ry = top + i * (rowH + 24);
        rect(PAD, ry, W - PAD * 2, rowH, panel, { color: line, px: 2 });
        text((it.head || `STEP ${i + 1}`).toUpperCase(), PAD + 36, ry, 260, rowH, { ...mono, fontSize: pt(28), color: hex(C.alert), bold: true, valign: "middle" });
        text(it.text, PAD + 320, ry, W - PAD * 2 - 360, rowH, { fontSize: pt(36), color: fg, valign: "middle", fit: "shrink" });
      });
      bottom(slide.sub);
      break;
    }
    case "list": {
      head(); title();
      const has = !!slide.image?.src && !!imageSize(slide.image.src), top = y + 70, w = has ? 1120 : W - PAD * 2;
      items.forEach((it, i) => {
        text(it.head.toUpperCase(), PAD, top + i * 86, 280, 70, { ...mono, fontSize: pt(28), color: accent });
        text(it.text, PAD + 308, top + i * 86 - 6, w - 308, 80, { fontSize: pt(38), color: fg, fit: "shrink" });
      });
      if (has) { rect(1340, top, 440, 580, hex(C.white), { color: hex(C.signal), px: 6 }); picture(slide.image!.src, 1350, top + 10, 420, 560); }
      bottom(slide.sub);
      break;
    }
    case "compare": case "columns": {
      head(); title();
      const top = y + 70, gap = slide.layout === "compare" ? 40 : 70, w = (W - PAD * 2 - gap) / 2, h = H - top - 190;
      [items[0], items[1]].forEach((it, i) => {
        const x = PAD + i * (w + gap), win = slide.layout === "compare" && i === 1;
        if (slide.layout === "compare") rect(x, top, w, h, win ? hex(bone ? C.bone2 : C.night) : panel, win ? { color: hex(bone ? C.night : C.signal), px: 4 } : { color: line, px: 2 });
        else rect(x, top, w, 6, accent);
        const px0 = slide.layout === "compare" ? 48 : 0, headH = it?.head ? 60 : 0;
        if (it?.head) text(slide.layout === "compare" ? it.head.toUpperCase() : up(it.head), x + px0, top + 40, w - px0 * 2, 56, slide.layout === "compare" ? { ...mono, fontSize: pt(26), color: win ? accent : muted } : { ...display, fontSize: pt(46), color: fg });
        text(lines(it?.text).map((l) => ({ text: l, options: { breakLine: true, paraSpaceAfter: 8 } })), x + px0, top + 50 + headH, w - px0 * 2, h - 70 - headH, { fontSize: pt(34), color: win ? fg : body, bold: win, fit: "shrink" });
      });
      bottom(slide.sub);
      break;
    }
    case "proof": {
      head(); title();
      const top = y + 70;
      items.forEach((it, i) => {
        text(it.head.toUpperCase(), PAD, top + i * 130, 240, 120, { ...mono, fontSize: pt(25), color: hex(C.alert), bold: true });
        text(it.text, PAD + 272, top + i * 130 - 4, 560, 124, { fontSize: pt(32), color: fg, fit: "shrink" });
      });
      rect(1020, top, W - PAD - 1020, 500, panel, { color: line, px: 2 });
      if (!picture(slide.image?.src, 1030, top + 10, W - PAD - 1040, 480)) text("[ SCREEN PROOF ]", 1020, top, W - PAD - 1020, 500, { ...mono, fontSize: pt(26), color: hex(C.steel), align: "center", valign: "middle" });
      bottom(slide.sub);
      break;
    }
    case "bars": {
      head(); title();
      const top = y + 90, max = Math.max(1, ...items.map((i) => Math.abs(i.value ?? 0))), full = (W - PAD * 2 - 370) * 0.8;
      items.forEach((it, i) => {
        const ry = top + i * 78, bw = Math.max(6, (Math.abs(it.value ?? 0) / max) * full);
        text(it.head, PAD, ry, 340, 44, { fontSize: pt(36), color: fg, bold: true, valign: "middle" });
        rect(PAD + 370, ry, bw, 44, it.hi ? hex(C.signal) : hex(C.olive));
        text(it.text || String(it.value ?? ""), PAD + 370 + bw + 20, ry, 360, 44, { ...mono, fontSize: pt(28), color: it.hi ? accent : muted, valign: "middle" });
      });
      rect(PAD + 370, top + items.length * 78, W - PAD * 2 - 370, 3, hex(bone ? C.night : C.olive));
      bottom(slide.sub);
      break;
    }
    case "image": {
      head(); title();
      const top = y + 50, h = H - top - (slide.sub?.trim() ? 200 : 110);
      rect(PAD, top, W - PAD * 2, h, panel, { color: line, px: 2 });
      if (!picture(slide.image?.src, PAD + 10, top + 10, W - PAD * 2 - 20, h - 20)) text("[ PICTURE ]", PAD, top, W - PAD * 2, h, { ...mono, fontSize: pt(26), color: hex(C.steel), align: "center", valign: "middle" });
      bottom(slide.sub);
      break;
    }
    case "picture": picture(slide.image?.src, 0, 0, W, H); break;
    case "bullets": {
      head(); title();
      const small = items.length > 5, top = y + 60;
      text(items.map((it) => ({ text: `${it.head ? `${it.head} ` : ""}${it.text}`, options: { bullet: { code: "25A0", color: accent } as any, breakLine: true, paraSpaceAfter: small ? 10 : 16 } })), PAD, top, W - PAD * 2, H - top - 190, { fontSize: pt(small ? 36 : 42), color: fg, fit: "shrink" });
      bottom(slide.sub);
      break;
    }
    case "quote":
      text("“", PAD, 210, 300, 190, { ...display, fontSize: pt(200), color: accent });
      text(runs(slide.title, { fontFace: T.ppt.display, bold: field, fontSize: pt(88), color: fg }, true), PAD, 380, W - PAD * 2, 360, { valign: "top", fit: "shrink" });
      if (slide.sub?.trim()) text(`— ${slide.sub.toUpperCase()}`, PAD, 790, W - PAD * 2, 50, { ...mono, fontSize: pt(28), color: muted });
      break;
    case "section":
      if (slide.label?.trim()) text(slide.label.toUpperCase(), PAD, 330, W - PAD * 2, 50, { ...mono, fontSize: pt(30), color: accent });
      text(runs(slide.title, { ...display, fontSize: pt(150), color: fg }), PAD, 390, W - PAD * 2, 330, { valign: "middle", fit: "shrink", lineSpacingMultiple: field ? 0.9 : 1 });
      rect(PAD, 750, 220, 10, accent);
      if (slide.sub?.trim()) text(slide.sub, PAD, 790, W - PAD * 2, 110, { fontSize: pt(36), color: body });
      break;
    case "html":
      text(slide.title ?? "Imported slide", PAD, 400, W - PAD * 2, 120, { ...display, fontSize: pt(80), color: fg });
      text("This slide was imported from an HTML deck as a fixed design. Export “as pictures” to include it as it looks.", PAD, 560, W - PAD * 2, 120, { fontSize: pt(30), color: body });
      break;
  }
}

/** `pictures`: one PNG data URL per slide → every slide is that picture (exact, not editable). Without it: editable. */
export async function exportPptx(deck: DeckFile, pictures?: string[]): Promise<Uint8Array> {
  const pptx = new Ctor();
  pptx.layout = "LAYOUT_WIDE"; // 13.33 × 7.5 in, 16:9
  pptx.title = deck.title;
  pptx.author = OS_AUTHOR;
  pptx.company = OS_AUTHOR;
  deck.slides.forEach((slide, i) => {
    const s = pptx.addSlide();
    if (pictures?.[i]) { s.background = { color: "000000" }; s.addImage({ data: pictures[i].replace(/^data:/, ""), x: 0, y: 0, w: "100%", h: "100%" } as any); }
    else draw(pptx, s, deck, slide, i + 1);
    if (slide.notes?.trim()) s.addNotes(slide.notes);
  });
  if (!deck.slides.length) pptx.addSlide();
  return (await pptx.write({ outputType: "uint8array" })) as Uint8Array;
}
