// Presentations, without the editor: the deck file (.bwdeck) and what it refuses, the PowerPoint export read back from
// its XML (titles, text, real bullets, pictures, speaker notes, backgrounds), the picture-per-slide export, importing a
// .pptx the way PowerPoint writes one (best effort, with honest warnings), and the PDF.
import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { PDFDocument } from "@cantoo/pdf-lib";
import { exportPptx, imageSize } from "../src/office/deck/pptx-export.ts";
import { importPptx } from "../src/office/deck/pptx-import.ts";
import { picturesToPdf } from "../src/office/deck/pdf.ts";
import { newDeck, newSlide, parseDeck, serializeDeck } from "../src/office/deck/model.ts";
import { OFFICE_LAYOUTS, THEMES, cleanDeck, cleanSlides, themeOf, type DeckFile } from "../src/lib/slides.ts";
import { all, parseXml, textOf } from "../src/office/xml.ts";
import { DEFAULT_INSTANCE } from "../src/lib/instance-defs.ts";
// the OS's own name, which the editors write as the author: this test runs without a page, so the plain default
const OS_NAME = DEFAULT_INSTANCE.product;

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAHxcCAk+Uzr4AAAAASUVORK5CYII=";
const deck = (): DeckFile => cleanDeck({ title: "Why Checklists Work", theme: "plain", slides: [
  { layout: "title", ground: "bone", tag: "ENG 101", title: "Why ==Checklists== Work", sub: "A five-minute talk", notes: "Open with the surgery story." },
  { layout: "bullets", ground: "bone", label: "The evidence", title: "What the studies found", items: [{ head: "", text: "Fewer infections" }, { head: "Faster:", text: "shorter delays" }, { head: "", text: "Teams speak up" }], notes: "Three findings.\nSlow down on the second." },
  { layout: "columns", ground: "night", title: "Before and after", items: [{ head: "Before", text: "From memory\nSteps skipped" }, { head: "After", text: "Read aloud\nNothing skipped" }] },
  { layout: "image", ground: "bone", title: "The checklist itself", image: { src: PNG }, sub: "One page, nineteen items" },
  { layout: "quote", title: "The volume of what we know has exceeded our ability to deliver it.", sub: "Atul Gawande" },
  { layout: "section", label: "Part 2", title: "Try it" },
] });
const slideText = (xml: string) => all(parseXml(xml), "a:t").map(textOf);

test("the deck file: what's kept, what's refused, and the six layouts in every theme", () => {
  const d = deck();
  assert.deepEqual(d.slides.map((s) => s.layout), ["title", "bullets", "columns", "image", "quote", "section"]);
  assert.deepEqual(OFFICE_LAYOUTS.map((l) => l.id), ["title", "bullets", "columns", "image", "quote", "section"]);
  const back = parseDeck(serializeDeck(d));
  assert.deepEqual(back, d, "save → open gives the same deck");
  assert.equal(back.slides[3].image?.src, PNG, "a picture travels inside the file");
  // only pictures that are really pictures, and only inside an Office deck
  assert.equal(cleanDeck({ slides: [{ layout: "image", image: { src: "https://evil.example/x.png" } }] }).slides[0].image, null, "no remote pictures");
  assert.equal(cleanDeck({ slides: [{ layout: "image", image: { src: "data:text/html;base64,PHNjcmlwdD4=" } }] }).slides[0].image, null);
  assert.equal(cleanDeck({ slides: [{ layout: "image", image: { src: "data:image/svg+xml;base64,PHN2Zz4=" } }] }).slides[0].image, null, "no SVG (it can carry script)");
  assert.equal(cleanSlides([{ layout: "image", image: { src: PNG } }])[0].image, null, "a Content deck still takes only the OS's own art");
  assert.equal(cleanDeck({ slides: [{ layout: "nope" }, { layout: "quote", title: "ok", bogus: 1 }] }).slides.length, 1);
  assert.equal(cleanDeck({ theme: "made-up", slides: [] }).theme, "field");
  assert.equal(cleanDeck({ slides: Array.from({ length: 300 }, () => ({ layout: "section", title: "x" })) }).slides.length, 200, "capped at 200 slides");
  assert.throws(() => parseDeck("not json"), /damaged/);
  assert.throws(() => parseDeck('{"a":1}'), /isn't a presentation/);
  assert.deepEqual(THEMES.map((t) => t.id), ["field", "plain", "classic", "slate"]);
  assert.equal(themeOf(undefined).id, "field", "no theme = the Field Manual look Content decks already have");
  const fresh = newDeck("My talk");
  assert.deepEqual([fresh.theme, fresh.slides.length, fresh.slides[0].layout, fresh.slides[0].title, fresh.slides[0].ground], ["plain", 1, "title", "My talk", "bone"]);
  assert.equal(newSlide("bullets", "slate", 1).ground, "night");
  assert.equal(newSlide("title", "field", 1).title?.includes("HEADLINE"), true, "the Field Manual keeps its own sample words");
});

test("PowerPoint export (editable): real slides, text, bullets, a picture, speaker notes and backgrounds in the XML", async () => {
  const bytes = await exportPptx(deck());
  const zip = unzipSync(bytes);
  const xml = (n: string) => strFromU8(zip[n]);
  const slides = Object.keys(zip).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
  assert.equal(slides.length, 6);
  assert.equal(all(parseXml(xml("ppt/presentation.xml")), "p:sldId").length, 6);
  assert.match(xml("ppt/presentation.xml"), /<p:sldSz cx="12192000" cy="6858000"/, "16:9");
  // slide 1: the headline with its highlighted word as its own run, the small top line, the line under it
  const s1 = slideText(xml("ppt/slides/slide1.xml"));
  assert.deepEqual(s1.filter((t) => t.trim()), ["ENG 101", "Why ", "Checklists", " Work", "A FIVE-MINUTE TALK"]);
  assert.match(xml("ppt/slides/slide1.xml"), /<a:highlight>/, "the ==word== is marked");
  assert.match(xml("ppt/slides/slide1.xml"), /<p:bg>.*?<a:srgbClr val="FFFFFF"\/>/s, "the light ground is the slide background");
  // slide 2: a heading and three real bullets
  const x2 = xml("ppt/slides/slide2.xml");
  assert.ok(slideText(x2).includes("What the studies found") && slideText(x2).includes("Fewer infections") && slideText(x2).includes("Faster: shorter delays"));
  assert.equal((x2.match(/<a:buChar /g) ?? []).length, 3, "bullets are PowerPoint bullets, not typed dots");
  assert.match(x2, /THE EVIDENCE/);
  // slide 3: dark ground, both columns
  assert.match(xml("ppt/slides/slide3.xml"), /<p:bg>.*?<a:srgbClr val="1F2329"\/>/s);
  for (const t of ["Before", "From memory", "After", "Nothing skipped"]) assert.ok(slideText(xml("ppt/slides/slide3.xml")).includes(t), t);
  // slide 4: the picture is in the package and placed on the slide
  assert.ok(Object.keys(zip).some((n) => /^ppt\/media\/.+\.png$/.test(n)));
  assert.match(xml("ppt/slides/slide4.xml"), /<p:pic>/);
  assert.match(xml("ppt/slides/_rels/slide4.xml.rels"), /media\//);
  assert.ok(slideText(xml("ppt/slides/slide5.xml")).some((t) => /ATUL GAWANDE/.test(t)));
  // speaker notes
  assert.ok(slideText(xml("ppt/notesSlides/notesSlide1.xml")).join(" ").includes("Open with the surgery story."));
  assert.ok(slideText(xml("ppt/notesSlides/notesSlide2.xml")).join(" ").includes("Slow down on the second."));
  assert.match(xml("docProps/core.xml"), new RegExp(OS_NAME));
  // the Field Manual theme exports its own colours and shouts its headlines
  const fm = unzipSync(await exportPptx(cleanDeck({ theme: "field", slides: [{ layout: "statement", ground: "night", label: "Thesis", title: "It's ==context==." }] })));
  const f1 = strFromU8(fm["ppt/slides/slide1.xml"]);
  assert.match(f1, /<a:srgbClr val="15181C"\/>/);
  assert.ok(slideText(f1).includes("CONTEXT"));
  assert.match(f1, /Big Shoulders Display/);
});

test("PowerPoint export (as pictures): one full-slide picture per slide, notes kept", async () => {
  const d = deck();
  const zip = unzipSync(await exportPptx(d, d.slides.map(() => PNG)));
  assert.equal(Object.keys(zip).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).length, 6);
  const s2 = strFromU8(zip["ppt/slides/slide2.xml"]);
  assert.match(s2, /<p:pic>/);
  assert.equal(slideText(s2).filter((t) => t.trim()).length, 0, "no text boxes: the slide is the picture");
  assert.match(s2, /<a:ext cx="12192000" cy="6858000"\/>/, "full bleed");
  assert.ok(slideText(strFromU8(zip["ppt/notesSlides/notesSlide2.xml"])).join(" ").includes("Three findings."));
});

test("importing PowerPoint: our own export comes back as slides, and a file written the way PowerPoint writes one is rebuilt honestly", async () => {
  const mine = importPptx(await exportPptx(deck()), "Why Checklists Work");
  assert.equal(mine.ours, true);
  assert.equal(mine.deck.slides[0].notes, "Open with the surgery story.");
  assert.ok(mine.deck.slides.some((s) => s.image?.src.startsWith("data:image/png;base64,")), "the picture came back");
  assert.ok(mine.deck.slides.some((s) => JSON.stringify(s).includes("Fewer infections")));

  const P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"';
  const sp = (type: string | null, paras: [string, number?][]) => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="x"/><p:cNvSpPr/><p:nvPr>${type === null ? "" : `<p:ph${type ? ` type="${type}"` : ' idx="1"'}/>`}</p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/>${paras.map(([t, lvl]) => `<a:p>${lvl ? `<a:pPr lvl="${lvl}"/>` : ""}<a:r><a:t>${t}</a:t></a:r></a:p>`).join("")}</p:txBody></p:sp>`;
  const slide = (inner: string, extra = "") => strToU8(`<?xml version="1.0"?><p:sld ${P}><p:cSld><p:spTree>${inner}</p:spTree></p:cSld>${extra}</p:sld>`);
  const rel = (id: string, type: string, target: string) => `<Relationship xmlns="http://schemas.openxmlformats.org/package/2006/relationships" Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
  const rels = (...r: string[]) => strToU8(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${r.join("")}</Relationships>`);
  const many = Array.from({ length: 11 }, (_, i) => [`Point ${i + 1}`] as [string]);
  const file = zipSync({
    "_rels/.rels": rels(rel("rId1", "officeDocument", "ppt/presentation.xml")),
    "ppt/presentation.xml": strToU8(`<?xml version="1.0"?><p:presentation ${P}><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/><p:sldId id="258" r:id="rId4"/><p:sldId id="259" r:id="rId5"/></p:sldIdLst></p:presentation>`),
    "ppt/_rels/presentation.xml.rels": rels(rel("rId2", "slide", "slides/slide1.xml"), rel("rId3", "slide", "slides/slide2.xml"), rel("rId4", "slide", "slides/slide3.xml"), rel("rId5", "slide", "slides/slide4.xml")),
    "ppt/slides/slide1.xml": slide(sp("ctrTitle", [["Quarterly Review"]]) + sp("subTitle", [["Operations &amp; Safety"]])),
    "ppt/slides/slide2.xml": slide(sp("title", [["Findings"]]) + sp("", [["Top level"], ["A detail", 1], ["Second point"]]) + sp(null, [["A loose text box"]]) + '<p:pic><p:nvPicPr><p:cNvPr id="4" name="p"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/></p:blipFill></p:pic><p:graphicFrame><a:graphic><a:graphicData><c:chart r:id="rId9"/></a:graphicData></a:graphic></p:graphicFrame>', "<p:timing/>"),
    "ppt/slides/_rels/slide2.xml.rels": rels(rel("rId1", "notesSlide", "../notesSlides/notesSlide2.xml"), rel("rId2", "image", "../media/image1.png")),
    "ppt/notesSlides/notesSlide2.xml": strToU8(`<?xml version="1.0"?><p:notes ${P}><p:cSld><p:spTree>${sp("sldImg", [])}${sp("body", [["Say this out loud."]])}${sp("sldNum", [["2"]])}</p:spTree></p:cSld></p:notes>`),
    "ppt/slides/slide3.xml": slide(sp("title", [["A long list"]]) + sp("", many)),
    "ppt/slides/slide4.xml": slide(sp("title", [["Costs"]]) + '<p:graphicFrame><a:graphic><a:graphicData><a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>Item</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>Cost</a:t></a:r></a:p></a:txBody></a:tc></a:tr><a:tr><a:tc><a:txBody><a:p><a:r><a:t>Wrench</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>$12</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>'),
    "ppt/media/image1.png": Uint8Array.from(atob(PNG.split(",")[1]), (c) => c.charCodeAt(0)),
  });
  const r = importPptx(file, "Quarterly");
  assert.equal(r.ours, false);
  const s = r.deck.slides;
  assert.deepEqual([s[0].layout, s[0].title, s[0].sub], ["title", "Quarterly Review", "Operations & Safety"]);
  assert.deepEqual([s[1].layout, s[1].title, s[1].notes], ["bullets", "Findings", "Say this out loud."]);
  assert.deepEqual(s[1].items!.map((i) => i.text), ["Top level\n– A detail", "Second point", "A loose text box"], "sub-points fold under their parent; loose text boxes aren't lost");
  assert.deepEqual([s[2].layout, s[2].title, s[2].image?.src], ["image", "Findings", PNG], "the picture got a slide of its own");
  assert.deepEqual([s[3].title, s[3].items!.length, s[4].title, s[4].items!.length], ["A long list", 8, "A long list (continued)", 3], "a long list continues on the next slide");
  assert.deepEqual(s[5].items!.map((i) => i.text), ["Item  |  Cost", "Wrench  |  $12"]);
  const w = r.warnings.join(" | ");
  for (const re of [/original design .* isn't shown/, /Animations and transitions don't come across/, /A table became lines of text/, /Left out: a chart/, /Crowded slides were split/]) assert.match(w, re);
  assert.throws(() => importPptx(new TextEncoder().encode("nope")), /doesn't look like a PowerPoint file/);
});

test("PDF export: one 16:9 page per slide picture", async () => {
  const png = Uint8Array.from(atob(PNG.split(",")[1]), (c) => c.charCodeAt(0));
  const pdf = await PDFDocument.load(await picturesToPdf([png, png, png], "Deck"), { updateMetadata: false });
  assert.equal(pdf.getPageCount(), 3);
  assert.deepEqual(pdf.getPage(0).getSize(), { width: 960, height: 540 });
  assert.equal(pdf.getProducer(), OS_NAME);
  assert.deepEqual(imageSize(PNG), { w: 2, h: 2, type: "png" });
  assert.equal(imageSize("data:image/svg+xml;base64,AAAA"), null);
});
