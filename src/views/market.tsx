// The Market, what you see: the front (one thing picked, big), a card for each thing on a shelf, and a thing's own
// page with its pictures. What each button does belongs to settings-catalog.tsx, which hands it in ready made (`act`).
// A picture comes from the catalog through this OS (server/catalog-shop.ts). A thing with none, or one that can't be had
// right now, is drawn from its own colours instead, so a shelf never has a hole in it.
import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Blocks, Check, Clock, Minus, Package, Sparkles, type LucideIcon } from "lucide-react";
import { api } from "../lib/api";
import { SkinTrial, type Trial } from "../lib/skin-trial";
import { Button, Sec } from "../components/ui";

export type WareKind = "skin" | "addon" | "setup";
export type Ware = {
  key: string; kind: WareKind; name: string; line: string; about: string; by: string;
  /** page, card, words, buttons */
  colors: string[];
  pictures: { src: string; label: string; tall: boolean }[];
  cover?: { small?: ShotInfo; big?: ShotInfo }; wide?: ShotInfo; price?: number; preview?: string;
  icon?: string;
  can: string[]; cant: string[]; checked: string[];
  /** a setup's pieces, by name */
  has: string[];
  /** in use (a skin) */
  active?: boolean;
  /** on this OS already: no price on its card */
  mine?: boolean;
  /** said on the card itself: why it can't be used, or what's odd about it */
  says?: string | null; bad?: boolean;
  /** what there is to do with it: small on its card, the main button on its page (`also`: Try It before the three dots) */
  act: (main: boolean, also?: ReactNode) => ReactNode;
  /** false: nothing more to see than its card */
  page?: boolean;
};

type ShotInfo = Ware["pictures"][number];
export const KIND: Record<WareKind, string> = { skin: "Skin", addon: "Add-on", setup: "Setup" };
const ICON: Record<string, LucideIcon> = { clock: Clock, hello: Sparkles, setup: Blocks };

/** What a skin looks like, small: its own colours as a page, a panel, words and an accent. */
function SkinCover({ colors }: { colors: string[] }) {
  const [ground, panel = ground, ink = panel, accent = ink] = colors;
  return (
    <div className="cat-cover" aria-hidden="true" style={{ background: ground }}>
      <div className="cat-cover-box" style={{ background: panel }}>
        <span className="cat-cover-dot" style={{ background: accent }} />
        <span className="cat-cover-line" style={{ background: ink }} />
        <span className="cat-cover-line short" style={{ background: ink }} />
      </div>
    </div>
  );
}

function WareIcon({ ware, big }: { ware: Ware; big?: boolean }) {
  const Icon = ICON[ware.icon ?? ""] ?? (ware.kind === "setup" ? Blocks : Package);
  return <span className={`mk-icon ${big ? "big" : ""}`} aria-hidden="true"><Icon size={big ? 36 : 26} /></span>;
}

/** One picture of it, or its colours when there's none to show. */
function Shot({ ware, picture, alt = "" }: { ware: Ware; picture?: ShotInfo; alt?: string }) {
  const [gone, setGone] = useState("");
  if (picture && gone !== picture.src) return <img className="mk-shot" src={picture.src} alt={alt} loading="lazy" decoding="async" onError={() => setGone(picture.src)} />;
  return ware.colors.length ? <SkinCover colors={ware.colors} /> : <span className="mk-blank"><WareIcon ware={ware} big /></span>;
}
const face = (w: Ware) => w.cover?.small ?? w.cover?.big ?? w.pictures[0];
const IN_USE = <span className="cat-on"><Check size={14} aria-hidden /> In Use</span>;
const cost = (w: Ware) => w.price ? `$${(w.price / 100).toFixed(2)}` : "Free";

/** Read the look along with the page. Pressing Try It only changes this window. */
function TryIt({ ware }: { ware: Ware }) {
  const { trial, wear } = useContext(SkinTrial);
  const [look, setLook] = useState<Trial | null>(null);
  const url = ware.active ? undefined : ware.preview;
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    api<Trial>(url, { signal: controller.signal, cache: "no-store" }).then((data) => {
      if (!controller.signal.aborted && data?.light && data.dark) setLook({ ...data, id: url, name: ware.name });
    }).catch(() => {});
    return () => controller.abort();
  }, [url, ware.name]);
  if (!url || !look || look.id !== url) return null;
  return <Button pressed={trial?.id === url} onClick={() => wear(trial?.id === url ? null : look)}>{trial?.id === url ? "Trying It" : "Try It"}</Button>;
}

/** The front of the shop: one thing at a time, and the others to press. */
export function Stage({ picks, onOpen, at, choose }: { picks: Ware[]; onOpen: (key: string) => void; at: string; choose: (key: string) => void }) {
  const ware = picks.find((w) => w.key === at) ?? picks[0];
  if (!ware) return null;
  return (
    <section className="mk-stage" aria-label="Picked for you">
      <div className="mk-wide"><Shot ware={ware} picture={ware.wide ?? ware.pictures[0] ?? face(ware)} /></div>
      <div className="mk-say">
        <span className="mk-kind">{KIND[ware.kind]}</span>
        <div className="mk-title" role="heading" aria-level={2}>{ware.name}</div>
        <p className="mk-about">{ware.about}</p>
        <div className="mk-do"><Button kind="primary" onClick={() => onOpen(ware.key)}>See It</Button><TryIt ware={ware} />{ware.active ? IN_USE : <b>{cost(ware)}</b>}</div>
        {!!ware.price && <span>Selling isn't open yet</span>}
      </div>
      {picks.length > 1 && <div className="mk-tray" role="group" aria-label="Picks">
        {picks.map((w) => <button key={w.key} type="button" className="mk-pick" aria-label={w.name} aria-pressed={w.key === ware.key} onClick={() => choose(w.key)}><Shot ware={w} picture={face(w)} /></button>)}
      </div>}
    </section>
  );
}

/** An older catalog still has drawn covers and the shortcuts on its cards. */
export function WareCard({ ware, onOpen }: { ware: Ware; onOpen: (key: string) => void }) {
  const art = <><Shot ware={ware} picture={face(ware)} /><span className="mk-badge">{KIND[ware.kind]}</span></>;
  const quick = !ware.cover && !ware.price, more = ware.page !== false, inline = ware.mine && !more;
  return (
    <div className={`cat-card mk-${ware.kind} ${ware.active ? "active" : ""}`} data-ware={ware.key}>
      <div className="mk-square">{more ? <button type="button" className="mk-open" aria-label={`See ${ware.name}`} onClick={() => onOpen(ware.key)}>{art}</button> : <div className="mk-open">{art}</div>}</div>
      <div className="cat-card-foot">
        <div className={`cat-text ${more ? "go" : ""}`} onClick={more ? () => onOpen(ware.key) : undefined}>
          <div className="cat-name">{ware.name}</div>
          <div className="cat-sub">{ware.by}</div>
          <div className="mk-cost">{ware.active ? IN_USE : inline ? ware.act(false) : ware.mine ? <span /> : cost(ware)}
            {ware.kind === "skin" && <span className="mk-dots">{ware.colors.slice(0, 4).map((c, i) => <i key={i} style={{ background: c }} />)}</span>}
          </div>
          {!!ware.price && <span className="cat-sub">Selling isn't open yet</span>}
        </div>
        {quick && !inline && ware.act(false)}
      </div>
      {quick && ware.has.length > 0 && <ul className="mk-has" aria-label="What's in it">{ware.has.map((h) => <li key={h}>{h}</li>)}</ul>}
      {(quick || ware.bad) && ware.says && <div className={ware.bad ? "cat-problem" : "cat-note"}>{ware.says}</div>}
    </div>
  );
}

const Facts = ({ title, yes, no = [] }: { title: string; yes: string[]; no?: string[] }) => (
  <section className="mk-facts">
    <Sec label={title} level={3} />
    <ul>{yes.map((t) => <li key={t}><Check size={16} aria-hidden />{t}</li>)}{no.map((t) => <li key={t} className="no"><Minus size={16} aria-hidden /><span><span className="mk-never">It can't </span>{t}</span></li>)}</ul>
  </section>
);

/** One thing's own page. */
export function WarePage({ ware, shelf, onBack }: { ware: Ware; shelf: string; onBack: () => void }) {
  const [n, setN] = useState(0);
  const top = useRef<HTMLDivElement>(null), name = useRef<HTMLDivElement>(null);
  useEffect(() => { top.current?.scrollIntoView({ block: "start" }); name.current?.focus({ preventScroll: true }); }, [ware.key]);
  const shown = ware.pictures[n] ? n : 0;
  return (
    <div className="mk-page" ref={top}>
      <div className="mk-back"><Button kind="ghost" icon={<ArrowLeft size={16} />} onClick={onBack}>{shelf}</Button></div>
      <header className="mk-top">
        <div className="mk-art"><Shot ware={ware} picture={ware.cover?.big ?? face(ware)} alt={`${ware.name} cover`} /></div>
        <div className="mk-top-words">
          <span className="mk-kind">{KIND[ware.kind]}</span>
          <div className="mk-title" role="heading" aria-level={1} tabIndex={-1} ref={name}>{ware.name}</div>
          <p className="mk-about">{ware.about}</p>
          {ware.has.length > 0 && <ul className="mk-has" aria-label="What's in it">{ware.has.map((h) => <li key={h}>{h}</li>)}</ul>}
          <span className="cat-sub">{ware.by}</span>
          <div className="mk-do">{ware.active ? IN_USE : <b>{cost(ware)}</b>}{ware.act(true, <TryIt ware={ware} />)}</div>
          {!!ware.price && <span>Selling isn't open yet</span>}
          {ware.preview && !ware.active && <span className="cat-sub">Try It changes only this window. Nothing is installed.</span>}
          {ware.says && <div className={ware.bad ? "cat-problem" : "cat-note"}>{ware.says}</div>}
        </div>
      </header>
      {ware.pictures.length > 0 && <div className={`mk-big ${ware.pictures[shown]?.tall ? "tall" : ""}`}><Shot ware={ware} picture={ware.pictures[shown]} alt={`${ware.name}: ${ware.pictures[shown]?.label || "Screen"}`} /></div>}
      {ware.pictures.length > 1 && <div className="mk-row" role="group" aria-label="Pictures">
        {ware.pictures.map((p, i) => <button key={p.src} type="button" className={`mk-pick ${p.tall ? "tall" : ""}`} aria-pressed={i === shown} aria-label={p.label || `Picture ${i + 1}`} title={p.label} onClick={() => setN(i)}><Shot ware={ware} picture={p} /></button>)}
      </div>}
      <div className="mk-two">
        <Facts title="What It Can Do" yes={ware.can} no={ware.cant} />
        <Facts title="How It Was Checked" yes={ware.checked} />
      </div>
    </div>
  );
}
