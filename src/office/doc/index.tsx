// The document editor: a real writing surface (TipTap / ProseMirror) on a page-like sheet, saved as the file it was
// opened as — Word (.docx), Markdown or plain text — and exported to Word and PDF. Opening a Word file reads its real
// formatting (docx-import.ts); anything the editor can't represent is listed, and the original is kept on the first save.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { Download, FileDiff, Info, MessageSquarePlus, MessagesSquare, Printer, Search, Settings2, TriangleAlert, X } from "lucide-react";
import { toast, useStore } from "../../lib/store";
import { usePhone } from "../../lib/viewport";
import { Empty, IconButton, Seg } from "../../components/ui";
import { openMenuFrom } from "../../components/ContextMenu";
import { stemOf } from "../../lib/office";
import type { EditorProps } from "../Tab";
import { OfficeBar, OfficeNotices, useSaveKey, useSaver } from "../file";
import { printPdf, toPicture, toPng, type Picture } from "../images";
import { docEditor } from "./extensions";
import { isRev, type TrackOptions } from "./track";
import { FindBar, PageSetup } from "./dialogs";
import { LibraryPicker } from "../LibraryPicker";
import { Toolbar } from "./toolbar";
import { HEADING, cssFont, lineFactor, newModel, pageSize, type DocModel, type DocSettings, type PNode } from "./model";
import { acceptedStats } from "./accepted";
import { importDocx } from "./docx-import";
import { exportDocx } from "./docx-export";
import { baseline } from "./docx-keep";
import { CommentMargin, startComment } from "./comments";
import { ReviewBar, type Markup, type Others } from "./review";
import { CROSS_REFUSAL, crossCheck } from "./crosscheck";
import { decided, decideNotes, decision, islandRevisions, keptStories, islandXml as islandXmlOf, noteChanges, xmlRevisions, type Decision } from "./stories";
import { NotesArea, insertNote } from "./notes-area";
import { NOTE_DEFAULTS, type DocNote } from "./notes";
import { SectionBars, SectionDialog, breaks, insertBreak, lastSect, refreshBars } from "./sections";
import { TocNode } from "./extensions";
import { buildToc, updateCrossRefs, withUndone } from "./doc-ops";
import { OWNER } from "../../lib/instance";
import { islandIds, stripForeign } from "./extensions";
import { clipboardProps } from "./clipboard";
import { BookmarkDialog, CrossRefDialog, TextBoxDialog } from "./boxes";
import { MicButton, MicsOn } from "./dictate";
import { HelperPanel } from "./helper";
import { AiCheckPanel } from "./aicheck";
import { useAiCheck } from "../../lib/aicheck";
import { AiMarks } from "./aicheck-text";
import { DocSide, sideWidth, useRoomForSide, useSide } from "./side";
import { useProjects } from "../../lib/projects";
import { dictate, TakePoint } from "./dictation";
import type { Transaction } from "@tiptap/pm/state";
import type { DocComment } from "./docx-comments";
import { fromMarkdown, fromText, toMarkdown, toText } from "./markdown";
import { ReadAloud, useDocumentReadingOn } from "../../preview/read-aloud";
import "./doc.css";

type Opened = { model: DocModel; warnings: string[]; kept: string[]; ours: boolean; format: "docx" | "md" | "txt" };
function open(bytes: Uint8Array, ext: string): Opened {
  if (ext === "docx") return { ...importDocx(bytes), format: "docx" };
  const text = new TextDecoder("utf-8").decode(bytes);
  const md = ext !== "txt";
  return { model: { ...newModel(md ? { spaceAfter: 8 } : { spaceAfter: 0, lineHeight: 1.15 }), doc: md ? fromMarkdown(text) : fromText(text) }, warnings: [], kept: [], ours: false, format: md ? "md" : "txt" };
}
const PLAIN = {
  md: "This is a Markdown file: it keeps your words, headings, lists, tables and links. Fonts, spacing, indents and page setup show here and in what you export, but aren't kept in the .md file itself. Export to Word to keep them.",
  txt: "This is a plain text file: it keeps the words only. Formatting shows here and in what you export, but isn't kept in the .txt file itself. Export to Word to keep it.",
};

export default function DocEditor({ file, readOnly }: EditorProps) {
  const opened = useMemo(() => { try { return open(file.bytes, file.meta.ext); } catch (e: any) { return { error: e?.message ?? String(e) }; } }, [file]);
  if ("error" in opened) return <Empty title="Couldn't read this document">{opened.error}</Empty>;
  return <Doc file={file} readOnly={readOnly} opened={opened} />;
}

function Doc({ file, readOnly, opened }: EditorProps & { opened: Opened }) {
  const { d } = useStore();
  const phone = usePhone();
  const [settings, setSettings] = useState(opened.model.settings);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const readingOn = useDocumentReadingOn();
  const [find, setFind] = useState(false);
  const [setup, setSetup] = useState(false);
  const [picking, setPicking] = useState(false);
  const [warned, setWarned] = useState(true);
  const [keptNote, setKeptNote] = useState(true);
  const [comments, setComments] = useState<DocComment[]>(opened.model.comments ?? []);
  const commentsRef = useRef(comments);
  commentsRef.current = comments;
  const [activeComment, setActiveComment] = useState<string | null>(null);
  const [editingComment, setEditingComment] = useState<string | null>(null);
  // Track Changes: on as the file had it; the switch the editor's tracking plugin asks on every edit
  const [tracking, setTrackingState] = useState(!!opened.model.track);
  const trackRef = useRef(tracking);
  trackRef.current = tracking;
  const [markup, setMarkup] = useState<Markup>("all");
  // footnotes and endnotes: their words, by reference (notes.ts); numbered the way the file numbers them
  const [notes, setNotes] = useState<Record<string, DocNote>>(opened.model.notes ?? {});
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const [freshNote, setFreshNote] = useState<string | null>(null);
  const notePr = opened.model.notePr ?? NOTE_DEFAULTS;
  const [sectionAt, setSectionAt] = useState<number | null>(null);
  const [boxAt, setBoxAt] = useState<number | null>(null); // the text box whose words are being edited
  const [xref, setXref] = useState(false);
  const [marking, setMarking] = useState(false);
  const tocRef = useRef<(pos: number | null) => Promise<void>>(async () => {});
  const row = useRef<HTMLDivElement>(null);
  const [plainNote, setPlainNote] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [view, setView] = useState<"page" | "flow">(phone ? "flow" : "page");
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [count, setCount] = useState(() => acceptedStats(opened.model));
  const [ticks, setTicks] = useState<{ y: number; n: number }[]>([]);
  const [fit, setFit] = useState(1);
  const [pages, setPages] = useState(1);
  const scroll = useRef<HTMLDivElement>(null), paper = useRef<HTMLDivElement>(null);
  const [paperH, setPaperH] = useState(0);
  useEffect(() => { // the page's real height, for the box its shrunk picture sits in (a transform doesn't change the page's layout size)
    const el = paper.current;
    if (!el || !window.ResizeObserver) return;
    const ro = new ResizeObserver(() => setPaperH(el.offsetHeight));
    ro.observe(el);
    setPaperH(el.offsetHeight);
    return () => ro.disconnect();
  }, [view]);
  const stem = stemOf(file.meta.name);

  const imageRef = useRef<(f: File) => Promise<void>>(async () => {}); // a pasted or dropped picture goes in like an inserted one
  // the document's Track changes, for every editor of it (the text, each note): extensions.ts docEditor
  const islandsOf = useCallback(() => opened.model.source?.islands ?? {}, [opened]);
  const track: TrackOptions = useMemo(() => ({ author: () => OWNER, on: () => trackRef.current, refuse: (why: string) => toast(d, why, true), look: () => settingsRef.current }), []);
  // copy, cut, paste and drag inside the document keep what the clipboard's HTML can't carry (a note's number, a
  // comment, a tracked change, a kept piece), as Word does (clipboard.ts); a paste brings its notes and threads along
  const clipAdd = useRef<(n: DocNote[], c: DocComment[]) => void>(() => {});
  const clip = useMemo(() => clipboardProps({
    where: () => ({ tag: opened.model.source?.tag ?? "", source: "main", part: "main", notes: notesRef.current, comments: commentsRef.current, islands: islandsOf(), taken: Object.keys(opened.model.source?.comments ?? {}) }),
    add: (n, c) => clipAdd.current(n, c),
    refuse: (why) => toast(d, why, true),
  }), [opened]);
  const editor = useEditor({
    extensions: docEditor(track, { word: opened.format === "docx", notes: { pr: () => notePr }, islands: islandsOf, extra: [SectionBars.configure({ last: () => lastSect(settingsRef.current), onOpen: (pos) => setSectionAt(pos) }), TocNode.configure({ onUpdate: (pos) => void tocRef.current(pos) }), AiMarks] }), content: opened.model.doc, editable: !readOnly, shouldRerenderOnTransaction: !readOnly,
    editorProps: {
      attributes: { class: "doc-content", spellcheck: "true" },
      // a document carries its own pictures: one pasted from a web page by address would be fetched from the internet
      // every time the file is opened, so those are left out (paste the picture itself, or use Insert → Picture)
      handlePaste: (v, e) => { const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith("image/")); if (!f) return clip.handlePaste(v, e); e.preventDefault(); void imageRef.current(f); return true; },
      handleDrop: (v, e, slice, moved) => { const f = [...((e as DragEvent).dataTransfer?.files ?? [])].find((x) => x.type.startsWith("image/")); if (!f) return clip.handleDrop(v, e as DragEvent, slice, moved); e.preventDefault(); void imageRef.current(f); return true; },
      transformCopied: clip.transformCopied, clipboardSerializer: clip.clipboardSerializer,
      transformPastedHTML: (html) => html.replace(/<img\b[^>]*\bsrc\s*=\s*(["'])(?!data:image\/)[^"']*\1[^>]*>/gi, ""),
      // what one Word file keeps whole (a text box, a chart…) can't be written into another: a paste leaves those out
      transformPasted: (slice, view) => stripForeign(slice, opened.model.source?.tag ?? "", islandIds(view.state.doc)),
      // a text box from Word: double-click it to change its words (textbox.ts)
      handleDoubleClickOn: (_v, _pos, node, nodePos) => { if (readOnly || node.type.name !== "island" || node.attrs.kind !== "textbox") return false; setBoxAt(nodePos); return true; },
    },
    onUpdate: () => saver.dirty(),
  }, [file]);
  // what "unchanged" means for saving: the document as the editor holds it right after opening (the editor may tidy
  // what the importer made; only what the user changes after this is rewritten, docx-keep.ts)
  useEffect(() => { if (editor && opened.model.source) baseline(opened.model.source, editor.getJSON() as PNode, opened.model.comments, opened.model.notes); }, [editor]);
  const decisionsRef = useRef<Decision[]>(opened.model.decisions ?? []);
  const model = useCallback((): DocModel => ({ settings: settingsRef.current, doc: (editor?.getJSON() ?? opened.model.doc) as PNode, source: opened.model.source, comments: commentsRef.current, track: opened.format === "docx" ? trackRef.current : undefined, notes: notesRef.current, notePr, decisions: decisionsRef.current }), [editor]);
  // tracked changes outside the text (stories.ts): the notes, text boxes, headers and footers, which Accept all and
  // Reject all reach too, and the change count counts
  const [notesKey, setNotesKey] = useState(0);
  const keptXml = useMemo(() => (opened.model.source ? keptStories(opened.model.source) : []), [file]);
  const islands = opened.model.source?.islands ?? {};
  const islandXml = (n: { attrs: Record<string, any> }) => islandXmlOf(n.attrs, islands);
  const storyCache = useRef<{ notes?: object; n?: { author: string }[]; d?: number; h?: { author: string }[] }>({});
  const others: Others = {
    list: () => {
      if (!editor) return [];
      const c = storyCache.current; // (the notes and the headers only change when they do: counted again then)
      if (c.notes !== notesRef.current) { c.notes = notesRef.current; c.n = noteChanges(notesRef.current, editor.schema, islands).map((x) => ({ author: x.author })); }
      if (c.d !== decisionsRef.current.length || !c.h) { c.d = decisionsRef.current.length; c.h = keptXml.flatMap((x) => xmlRevisions(decided(x, decisionsRef.current))); }
      return [...(c.n ?? []), ...c.h, ...islandRevisions(editor.state.doc, islands)];
    },
    decide: (accept, author) => {
      if (!editor) return;
      const which = author === undefined ? {} : { author };
      const next = decideNotes(notesRef.current, editor.schema, accept, which, islands);
      if (next !== notesRef.current) { notesRef.current = next; setNotes(next); setNotesKey((k) => k + 1); }
      if (keptXml.some((x) => xmlRevisions(decided(x, decisionsRef.current)).some((r) => author === undefined || r.author === author))) decisionsRef.current = [...decisionsRef.current, { accept, ...(author === undefined ? {} : { author }) }];
      saver.dirty();
    },
    text: (state, accept, which) => decision(state, accept, which, islands),
    check: (accept, which) => {
      if (!editor || opened.format !== "docx") return null;
      const wrong = crossCheck(model(), editor.schema, accept, which);
      if (wrong.length) { console.warn("Documents: the editor's decision and the XML's differ", wrong); toast(d, CROSS_REFUSAL, true); return CROSS_REFUSAL; }
      return null;
    },
  };
  const serialize = useCallback(async () => (opened.format === "docx" ? exportDocx(model(), stem) : opened.format === "md" ? toMarkdown(model().doc, model()) : toText(model().doc, model())), [model]);
  const saver = useSaver(file, serialize, { imported: !opened.ours });
  useSaveKey(saver);
  const changeSettings = (s: DocSettings) => { setSettings(s); settingsRef.current = s; saver.dirty(); if (editor) refreshBars(editor); };
  const changeComments = (next: DocComment[]) => { setComments(next); commentsRef.current = next; saver.dirty(); };
  clipAdd.current = (n, c) => {
    if (n.length) { const next = { ...notesRef.current, ...Object.fromEntries(n.map((x) => [x.nid, x])) }; setNotes(next); notesRef.current = next; saver.dirty(); }
    if (c.length) changeComments([...commentsRef.current, ...c.filter((x) => !commentsRef.current.some((y) => y.id === x.id))]);
  };
  // a deleted thread, kept while Undo can bring its mark back: then it's back in the list (doc-ops.ts withUndone)
  const removedRef = useRef(new Map<string, DocComment[]>());
  useEffect(() => {
    if (!editor) return;
    const on = () => { const next = withUndone(editor.state.doc, commentsRef.current, removedRef.current); if (next !== commentsRef.current) changeComments(next); };
    editor.on("transaction", on);
    return () => { editor.off("transaction", on); };
  }, [editor]);
  const changeNote = (nid: string, content: PNode[] | null) => {
    const next = { ...notesRef.current };
    if (content) next[nid] = { ...next[nid], content }; else delete next[nid];
    setNotes(next); notesRef.current = next; saver.dirty();
  };
  // a table of contents rebuilt from the headings: each heading gets the _Toc bookmark Word links its entry to (the one
  // it already has from Word, else a new one), and its page number comes from laying the document out as the PDF does
  tocRef.current = async (pos) => {
    if (!editor) return;
    const pages: number[] = [];
    try { await (await import("./pdf-export")).exportPdf(model(), { headingPages: pages }); } catch { /* pages stay blank: Word fills them in when the field is updated there */ }
    buildToc(editor, pos, opened.model.source?.islands ?? {}, pages, opened.model.source?.tag ?? "");
  };
  // cross-references (REF / PAGEREF fields, Word's or made here): each one's result from where its heading or bookmark
  // is now, the page from the PDF layout (xref.ts refUpdates)
  const updateRefs = async () => {
    if (!editor) return;
    const headingPages: number[] = [], markPages: Record<string, number> = {};
    await (await import("./pdf-export")).exportPdf(model(), { headingPages, markPages });
    const n = updateCrossRefs(editor, opened.model.source?.islands ?? {}, headingPages, markPages);
    toast(d, n ? `Updated ${n} cross-reference${n === 1 ? "" : "s"}.` : "Every cross-reference already says what it points at.");
  };
  const addNote = (kind: "footnote" | "endnote") => {
    if (!editor) return;
    const n = insertNote(editor, kind);
    const next = { ...notesRef.current, [n.nid]: n };
    setNotes(next); notesRef.current = next; setFreshNote(n.nid); saver.dirty();
  };
  const canComment = opened.format === "docx";
  const setTracking = (on: boolean) => { setTrackingState(on); trackRef.current = on; saver.dirty(); };
  const [hasChanges, setHasChanges] = useState(false);
  useEffect(() => {
    if (!editor) return;
    const look = () => { let any = false; editor.state.doc.descendants((n) => { if (any) return false; if (n.attrs?.pIns || n.attrs?.pDel || n.attrs?.pChange || n.attrs?.pMark || n.attrs?.pSect || n.attrs?.rRev || (n.type.name === "toc" && n.attrs.ins) || n.marks.some(isRev)) any = true; return !any; }); setHasChanges(any || others.list().length > 0); }; // (notes, text boxes, headers and footers count too)
    look();
    editor.on("update", look);
    return () => { editor.off("update", look); };
  }, [editor]);
  const [reviewOpen, setReviewOpen] = useState(false);
  const review = canComment && !readOnly && (hasChanges || tracking || reviewOpen);
  // the column beside the page: Helper and Comments (side.tsx); the comment threads sit level with their text in Page view
  const side = useSide(comments.length > 0);
  // AI check (aicheck.tsx): a tab only on an OS with a Winston AI key
  const aiCheck = useAiCheck();
  // dictation: where a take goes is the cursor when the mic was pressed, followed through every edit since
  // (dictation.ts TakePoint), so a late piece never lands in whatever is selected by then
  const take = useRef<TakePoint | null>(null);
  useEffect(() => {
    if (!editor) return;
    const follow = ({ transaction, appendedTransactions }: { transaction: Transaction; appendedTransactions?: Transaction[] }) => { const p = take.current; if (p) for (const t of [transaction, ...(appendedTransactions ?? [])]) p.map(t); };
    editor.on("transaction", follow);
    return () => { editor.off("transaction", follow); };
  }, [editor]);
  const takeStart = () => { if (editor) take.current = new TakePoint(editor.state.selection.from, editor.state.selection.to); };
  const takeEnd = () => { take.current = null; };
  const room = useRoomForSide();
  const sideOn = !readOnly && room;
  const margin = canComment && sideOn && side.open && side.tab === "comments" && comments.length > 0 && view === "page";
  // a read-only preview keeps the plain comment margin, as before
  const bare = canComment && readOnly && comments.length > 0 && view === "page";
  // the project the file sits in, by name (a preview outside the OS's shell has no project list: the id then)
  let byId: (id: string) => { name: string; space?: string } | null = () => null;
  // oxlint-disable-next-line react/rules-of-hooks -- whether a ProjectsProvider is above is fixed for the editor's life, so the hook count never changes
  try { byId = useProjects().byId; } catch { /* no ProjectsProvider here */ }
  const projectId = /^f\/p:([a-z0-9][a-z0-9-]*)\//.exec(file.meta.loc ?? "")?.[1] ?? null;
  // schoolwork: a file in the School folder, or in a project in the School space. AI check gives it no Rework (the
  // student rewrites their own lines; aicheck.tsx)
  const schoolDoc = (aiCheck.schoolWs !== null && (file.meta.loc ?? "").startsWith(`f/${aiCheck.schoolWs}/`)) || (!!projectId && byId(projectId)?.space === "school");
  const addComment = () => {
    if (!editor) return;
    const c = startComment(editor, commentsRef.current, Object.keys(opened.model.source?.comments ?? {}));
    if (!c) { toast(d, "Select the words the comment is about first."); return; }
    changeComments([...commentsRef.current, c]);
    side.show("comments"); setActiveComment(c.id); setEditingComment(c.id);
  };
  // the comment under the cursor is the one the margin shows as current
  useEffect(() => {
    if (!editor) return;
    const on = () => { const ids = editor.state.selection.$from.marks().filter((m) => m.type.name === "comment").map((m) => String(m.attrs.id)); if (ids.length) setActiveComment(ids[ids.length - 1]); };
    editor.on("selectionUpdate", on);
    return () => { editor.off("selectionUpdate", on); };
  }, [editor]);

  // word count, and where the pages would fall (an estimate: the exported PDF is the real pagination)
  const page = pageSize(settings.page, settings.landscape);
  const pagePx = { w: (page.w * 96) / 72, h: (page.h * 96) / 72, top: settings.margins.top * 96, bottom: settings.margins.bottom * 96 };
  useEffect(() => {
    if (!editor) return;
    let t = 0;
    const measure = () => {
      setCount(acceptedStats({ doc: editor.getJSON() as PNode, source: opened.model.source }, editor.schema));
      const root = paper.current?.querySelector(".doc-content") as HTMLElement | null;
      if (!root || view !== "page") { setTicks([]); return; }
      const per = pagePx.h - pagePx.top - pagePx.bottom, out: { y: number; n: number }[] = [];
      let start = 0, n = 1;
      const end = root.offsetHeight;
      const breaks = [...root.querySelectorAll<HTMLElement>(":scope > .doc-pagebreak")].map((el) => ({ top: el.offsetTop, bottom: el.offsetTop + el.offsetHeight }));
      for (const seg of [...breaks, { top: end, bottom: end }]) {
        for (let y = start + per; y < seg.top - 4; y += per) out.push({ y, n: ++n });
        if (seg.top < end) n++;
        start = seg.bottom;
      }
      setTicks(out.slice(0, 400));
      setPages(n);
    };
    const later = () => { clearTimeout(t); t = window.setTimeout(measure, 250); };
    measure();
    editor.on("update", later);
    const ro = new ResizeObserver(later);
    if (paper.current) ro.observe(paper.current);
    return () => { clearTimeout(t); editor.off("update", later); ro.disconnect(); };
  }, [editor, view, settings]);
  useEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setFit(Math.min(1, Math.max(0.3, (el.clientWidth - (readOnly ? 16 : 40) - (sideOn ? sideWidth(side) + 32 : bare ? 292 : 0)) / pagePx.w))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [pagePx.w, readOnly, sideOn, sideWidth(side), bare]);

  // ⌘F finds in the document instead of the browser's own find
  useEffect(() => {
    if (readOnly) return;
    const on = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "f" && scroll.current?.closest(".doc")?.contains(document.activeElement ?? null)) { e.preventDefault(); setFind(true); } };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, [readOnly]);

  const addPicture = (p: Picture, name = "") => {
    const max = pagePx.w - (settings.margins.left + settings.margins.right) * 96;
    const w = Math.min(p.width, Math.round(max)), h = Math.round((p.height * w) / p.width);
    editor?.chain().focus().setImage({ src: p.src, alt: name.replace(/\.[a-z0-9]+$/i, "") || undefined, width: w, height: h }).run();
  };
  const onImage = async (f: File) => { try { addPicture(await toPicture(f), f.name); } catch (e: any) { toast(d, e?.message ?? String(e), true); } };
  imageRef.current = onImage;
  const titlePage = () => {
    const line = (text: string, bold = false): PNode => ({ type: "paragraph", attrs: { textAlign: "center", indentFirst: 0 }, content: [{ type: "text", text, ...(bold ? { marks: [{ type: "bold" }] } : {}) }] });
    const gap = (): PNode => ({ type: "paragraph", attrs: { indentFirst: 0 } });
    editor?.chain().focus().insertContentAt(0, [gap(), gap(), gap(), line("Title of the Paper", true), gap(), line("Your Name"), line("Course"), line("Instructor"), line(new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })), { type: "pageBreak" }]).run();
  };

  const pdf = async () => {
    const r = await (await import("./pdf-export")).exportPdf(model(), { title: stem, rasterize: toPng }); // the PDF engine loads the first time it's needed
    const notes = [r.missing ? `${r.missing} character${r.missing === 1 ? "" : "s"} outside the PDF's fonts print${r.missing === 1 ? "s" : ""} as “?”` : "", r.skippedImages ? `${r.skippedImages} picture${r.skippedImages === 1 ? "" : "s"} couldn't be placed` : ""].filter(Boolean);
    return { ...r, note: notes.length ? `${notes.join("; ")}. Export to Word for the full document.` : "" };
  };
  const run = async (what: string, fn: () => Promise<void>) => { setBusy(what); try { await fn(); } catch (e: any) { toast(d, e?.message ?? String(e), true); } finally { setBusy(null); } };
  const exportMenu = (e: React.MouseEvent) => {
    openMenuFrom(e.currentTarget as HTMLElement, [
      { label: "PDF (.pdf)", hint: `${pages} page${pages === 1 ? "" : "s"}`, onClick: () => run("Making the PDF…", async () => { const out = await pdf(); await saver.exportFile(`${stem}.pdf`, out.bytes); if (out.note) toast(d, out.note, true); }) },
      { label: "Word (.docx)", hint: opened.format === "docx" ? "a copy" : "keeps formatting", onClick: () => run("Making the Word file…", async () => { await saver.exportFile(`${stem}.docx`, await exportDocx(model(), stem)); }) },
      { label: "Markdown (.md)", onClick: () => run("Exporting…", async () => { await saver.exportFile(`${stem}.md`, toMarkdown(model().doc, model())); }) },
      { label: "Plain text (.txt)", onClick: () => run("Exporting…", async () => { await saver.exportFile(`${stem}.txt`, toText(model().doc, model())); }) },
      "sep",
      { label: "Download to this device", hint: file.meta.ext, onClick: () => run("Preparing…", async () => saver.download(file.meta.name, await serialize())) },
    ], "Export");
  };

  const scale = view === "flow" ? 1 : zoom === "fit" ? fit : zoom;
  const fitBox = view === "page" ? { width: pagePx.w * scale, height: paperH * scale } : undefined;
  const vars = {
    ["--doc-font" as any]: cssFont(settings.font), ["--doc-size" as any]: `${settings.size}pt`, ["--doc-lf" as any]: String(lineFactor(settings.font)), ["--doc-lh" as any]: String(Math.round(settings.lineHeight * lineFactor(settings.font) * 1000) / 1000),
    ["--doc-sb" as any]: `${settings.spaceBefore}pt`, ["--doc-sa" as any]: `${settings.spaceAfter}pt`, ["--doc-if" as any]: `${settings.indentFirst}pt`,
    // headings: a Word file's own Heading 1–4 (size, weight, slant, colour), else the OS's
    ...Object.fromEntries([1, 2, 3, 4].flatMap((lv) => {
      const h = settings.headings?.[lv];
      return [[`--doc-h${lv}`, `${h ? Math.round((h.size / settings.size) * 1000) / 1000 : HEADING[lv]}em`], ...(h ? [[`--doc-h${lv}-w`, h.bold ? "700" : "400"], [`--doc-h${lv}-i`, h.italic ? "italic" : "normal"], ...(h.color ? [[`--doc-h${lv}-c`, h.color]] : [])] : [])];
    })),
    ...(view === "page" ? { width: pagePx.w, minHeight: pagePx.h, padding: `${settings.margins.top}in ${settings.margins.right}in ${settings.margins.bottom}in ${settings.margins.left}in`,
      // Shrunk whole, like a picture. Not CSS zoom: iPad Safari's zoom leaves the text big, so lines break where the printed page doesn't
      ...(scale === 1 ? {} : { transform: `scale(${scale})`, transformOrigin: "0 0" }) } : {}),
  } as React.CSSProperties;
  const band = (where: "header" | "footer") => {
    const spot = settings.pageNumber.startsWith(where) ? settings.pageNumber.split("-")[1] : null;
    const text = settings[where].trim();
    if (!spot && !text) return null;
    const slots: Record<string, string> = {};
    if (spot) slots[spot] = `${settings.pageNumberPrefix}1`;
    if (text) slots[spot === "left" ? "right" : "left"] = text;
    return (
      <div className={`doc-band ${where}`} style={{ left: `${settings.margins.left}in`, right: `${settings.margins.right}in` }} onClick={() => !readOnly && setSetup(true)} title={readOnly ? undefined : `The ${where}: set it in Page setup`}>
        <span>{slots.left}</span><span>{slots.center}</span><span>{slots.right}</span>
      </div>
    );
  };

  if (!editor) return null;
  // resolved threads lose their highlight; the current one is stronger
  const highlight = comments.filter((c) => !c.parent && c.done).map((c) => `.doc-content span[data-comment="${c.id.replace(/"/g, "")}"]{background:none}`).join("")
    + (activeComment ? `.doc-content span[data-comment="${activeComment.replace(/"/g, "")}"]{background:rgba(255,184,0,.55)}` : "");
  const sheet = (
    <div className={`doc-scroll ${view}`} ref={scroll}>
      {highlight && <style>{highlight}</style>}
      <div className={`doc-sheetrow ${sideOn || bare ? "with-comments" : ""}`} ref={row}>
        <div className={view === "page" ? "doc-paperfit" : "doc-paperflow"} style={fitBox}>
        <div className={`doc-paper ${view === "flow" ? "flow" : ""} markup-${hasChanges ? markup : "all"}`} ref={paper} style={vars}>
          {view === "page" && !settings.titlePage && band("header")}
          <EditorContent editor={editor} />
          {opened.format === "docx" && <NotesArea key={notesKey} editor={editor} tag={opened.model.source?.tag ?? ""} notes={notes} pr={notePr} track={track} islands={islandsOf} onChange={changeNote} readOnly={readOnly || file.readOnly} fresh={freshNote} />}
          {view === "page" && ticks.map((t) => <div key={t.n} className="doc-tick" style={{ top: `calc(${settings.margins.top}in + ${t.y}px)` }}><span>page {t.n}</span></div>)}
          {view === "page" && !settings.titlePage && band("footer")}
        </div>
        </div>
        {bare && <CommentMargin editor={editor} comments={comments} onChange={changeComments} readOnly row={row} active={activeComment} setActive={setActiveComment} editing={editingComment} setEditing={setEditingComment} taken={Object.keys(opened.model.source?.comments ?? {})} />}
        {sideOn && (
          <DocSide side={side} scroll={scroll} count={comments.filter((c) => !c.parent && !c.done).length}
            comments={!canComment ? null : margin
              ? <CommentMargin editor={editor} comments={comments} onChange={changeComments} removed={removedRef.current} readOnly={readOnly || file.readOnly} row={row} active={activeComment} setActive={setActiveComment} editing={editingComment} setEditing={setEditingComment} taken={Object.keys(opened.model.source?.comments ?? {})} />
              : <p className="dim doc-side-none">{view !== "page" ? "Comments show beside the page in Page view." : "No comments yet. Select some words and press Comment."}</p>}
            helper={(height, shown) => (
              <HelperPanel editor={editor} name={file.meta.name} loc={file.meta.loc} pages={pages} height={height} shown={shown}
                inProject={projectId ? byId(projectId)?.name ?? projectId : null}
                docText={() => toText(model().doc, model())} onError={(m) => toast(d, m, true)} />
            )}
            aicheck={aiCheck.on ? (height) => (
              <AiCheckPanel editor={editor} name={file.meta.name} loc={file.meta.loc ?? ""} status={aiCheck} height={height} onError={(m) => toast(d, m, true)}
                onRework={schoolDoc ? null : () => side.show("helper")} onShow={() => side.show("aicheck")} />
            ) : null} />
        )}
      </div>
    </div>
  );
  const readButton = readingOn && !file.demo ? (
    <div className="dra-row">
      <ReadAloud
        source={function* () {
          const snapshot = model();
          yield { text: toText(snapshot.doc, snapshot) };
        }}
        noText="This document has no text to read."
      />
    </div>
  ) : null;
  if (readOnly) return <div className="doc doc-preview">{readButton}{(opened.warnings.length > 0 || opened.kept.length > 0) && <div className="banner doc-preview-note"><TriangleAlert size={13} /> Shown the way the OS reads it: {[...opened.warnings, ...opened.kept].join(" ")}</div>}{sheet}</div>;
  return (
    <div className="doc">
      <OfficeBar file={file} saver={saver}>
        {busy && <span className="mono dim" style={{ fontSize: 12 }}>{busy}</span>}
        {canComment && !review && <button className="btn sm" onClick={() => setReviewOpen(true)} title="Track changes, and accept or reject them"><FileDiff size={12} /> Review</button>}
        {canComment && <button className="btn sm" onClick={addComment} title="Comment on the words you've selected"><MessageSquarePlus size={12} /> Comment</button>}
        {canComment && comments.length > 0 && <button className={`btn sm ${side.open && side.tab === "comments" ? "on" : ""}`} onClick={() => side.show("comments")} title="Show the comments beside the page"><MessagesSquare size={12} /> {comments.filter((c) => !c.parent && !c.done).length} open</button>}
        <button className={`btn sm ${find ? "on" : ""}`} onClick={() => setFind(!find)} title="Find and replace (⌘F)"><Search size={12} /> Find</button>
        <button className="btn sm" onClick={() => setSetup(true)} title="Paper, margins, font, line spacing, page numbers"><Settings2 size={12} /> Page setup</button>
        <button className="btn sm" disabled={!!busy} onClick={() => run("Preparing to print…", async () => { const out = await pdf(); printPdf(out.bytes); })} title="Print (through a PDF, so it prints the way it exports)"><Printer size={12} /> Print</button>
        <button className="btn sm" aria-haspopup="menu" disabled={!!busy} onClick={exportMenu} title="PDF, Word, Markdown or text: a new file next to this one"><Download size={12} /> Export</button>
      </OfficeBar>
      {readButton}
      <OfficeNotices file={file} saver={saver}>
        {opened.warnings.length > 0 && warned && (
          <div className="banner of-notice doc-warn">
            <TriangleAlert size={14} />
            <div className="grow"><b>This Word file has things the editor can't show.</b> {opened.warnings.join(" ")} {file.readOnly ? "" : `Your first save here keeps the untouched file next to it as “${stem} (original).docx”.`}</div>
            <IconButton label="Dismiss" onClick={() => setWarned(false)} icon={<X size={13} />} />
          </div>
        )}
        {opened.kept.length > 0 && keptNote && (
          <div className="banner of-notice doc-kept">
            <Info size={14} />
            <div className="grow"><b>Everything in this Word file is kept when you save.</b> {opened.kept.join(" ")}</div>
            <IconButton label="Dismiss" onClick={() => setKeptNote(false)} icon={<X size={13} />} />
          </div>
        )}
        {opened.format !== "docx" && plainNote && (
          <div className="banner of-notice">
            <span className="grow">{PLAIN[opened.format]}</span>
            <button className="btn sm" disabled={!!busy} onClick={() => run("Making the Word file…", async () => { await saver.exportFile(`${stem}.docx`, await exportDocx(model(), stem), { open: true }); })}>Save as Word</button>
            <IconButton label="Dismiss" onClick={() => setPlainNote(false)} icon={<X size={13} />} />
          </div>
        )}
      </OfficeNotices>
      <Toolbar editor={editor} settings={settings} onImage={onImage} onLibrary={() => setPicking(true)} onTitlePage={titlePage}
        extraInsert={canComment ? [
          { label: "Footnote", hint: "at the foot of the page", onClick: () => addNote("footnote") }, { label: "Endnote", hint: "at the end", onClick: () => addNote("endnote") },
          { label: "Table of contents", hint: "from the headings", onClick: () => void tocRef.current(null) },
          { label: "Bookmark", hint: "name a place", onClick: () => setMarking(true) },
          { label: "Cross-reference", hint: "to a heading or bookmark", onClick: () => setXref(true) },
          { label: "Update cross-references", hint: "words and pages, as Word's F9", onClick: () => void run("Updating cross-references…", updateRefs) },
          { label: "Section break (next page)", hint: "after this paragraph", onClick: () => editor && insertBreak(editor, "nextPage", settingsRef.current, (p) => changeSettings({ ...settingsRef.current, ...p })) },
          { label: "Section break (continuous)", hint: "same page", onClick: () => editor && insertBreak(editor, "continuous", settingsRef.current, (p) => changeSettings({ ...settingsRef.current, ...p })) },
        ] : []}>
        <MicButton onStart={takeStart} onEnd={takeEnd} onText={(t) => { const p = take.current; if (p) try { dictate(() => editor.state, p, t, (tr) => editor.view.dispatch(tr)); } catch (e: any) { toast(d, e?.message ?? String(e), true); } }} onError={(m) => toast(d, m, true)} />
        <MicsOn />
      </Toolbar>
      {review && <ReviewBar editor={editor} tracking={tracking} setTracking={setTracking} markup={markup} setMarkup={setMarkup} others={others} />}
      {find && <FindBar editor={editor} onClose={() => setFind(false)} canReplace />}
      {sheet}
      <div className="doc-status">
        <span title={`${count.chars.toLocaleString()} characters with spaces, ${count.charsNoSpaces.toLocaleString()} without`}>{count.words.toLocaleString()} word{count.words === 1 ? "" : "s"} · {count.chars.toLocaleString()} characters</span>
        {view === "page" && <span title="An estimate. The exported PDF is the real page count.">≈ {pages} page{pages === 1 ? "" : "s"}</span>}
        <span className="grow" />
        <Seg label="View" value={view} onChange={setView} options={[{ id: "page", label: "Page", title: "The sheet at its real size and margins" }, { id: "flow", label: "Flow", title: "Text fills the screen: easier on a phone" }]} />
        {view === "page" && (
          <select className="select sm" value={String(zoom)} onChange={(e) => setZoom(e.target.value === "fit" ? "fit" : Number(e.target.value))} aria-label="Zoom" title="Zoom">
            <option value="fit">Fit</option>{[0.5, 0.75, 1, 1.25, 1.5, 2].map((z) => <option key={z} value={z}>{z * 100}%</option>)}
          </select>
        )}
      </div>
      {setup && <PageSetup settings={settings} onChange={changeSettings} onClose={() => setSetup(false)} plain={opened.format === "docx" ? null : PLAIN[opened.format]} sections={breaks(editor.state.doc, lastSect(settings)).length + 1} />}
      {picking && <LibraryPicker onPick={addPicture} onClose={() => setPicking(false)} />}
      {boxAt !== null && editor && <TextBoxDialog editor={editor} pos={boxAt} xml={islandXml(editor.state.doc.nodeAt(boxAt) ?? { attrs: {} })} tracked={tracking} onClose={() => setBoxAt(null)} />}
      {marking && editor && <BookmarkDialog editor={editor} islands={opened.model.source?.islands ?? {}} tag={opened.model.source?.tag ?? ""} onClose={() => setMarking(false)} />}
      {xref && editor && <CrossRefDialog editor={editor} islands={opened.model.source?.islands ?? {}} tag={opened.model.source?.tag ?? ""} pages={async (o) => (await import("./pdf-export")).exportPdf(model(), o)} onClose={() => setXref(false)} />}
      {sectionAt !== null && <SectionDialog editor={editor} pos={sectionAt} settings={settings} onSettings={(p) => changeSettings({ ...settingsRef.current, ...p })} onClose={() => setSectionAt(null)} />}
    </div>
  );
}
