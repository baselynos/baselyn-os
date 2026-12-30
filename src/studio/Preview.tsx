// Skin Studio's preview: a made-up screen of the app (its name and icon, the nav, a picture, a chat bubble) painted in
// the skin being made, with Phone / Tablet / Desktop and Light / Dark under it and the accent's contrast. The draft's
// colours are set as custom properties on the sample alone (vars()), so they paint the sample and nothing around it.
// Built as the phone app's Preview.tsx is (same parts, same words); the OS scales it to fit the column it sits in.

import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { CalendarDays, MessageSquare, Sparkles, Users } from 'lucide-react';
import { Seg } from '../components/ui';
import { isPhone } from '../lib/viewport';
import { vars } from './appearance';
import { previewNote } from './editor';
import { contrast, mix, palette, type Mode, type Skin } from './skin';

export const devices = ['Phone', 'Tablet', 'Desktop'] as const;
export type Device = (typeof devices)[number];

/** An app icon as a picture, rounded as a Home Screen rounds it (the corner is --radius-app-icon in studio.css). */
export function AppMark({ icon, size }: { icon: Skin['icon']; size: 'sm' | 'md' | 'lg' }) {
  return <img className={'bs-mark ' + size} alt="" src={'/icons/' + icon + '.png'} />;
}

// A made-up picture in Nova's chat. Its inks come entirely from the draft.
function Cover({ skin, mode }: { skin: Skin; mode: Mode }) {
  const c = palette(skin, mode);
  const dark = mode === 'dark';
  const paper = dark ? c.tx : c.bg;
  const ink = dark ? c.bg : c.tx;
  const sky = mix(c.sig, paper, dark ? 0.18 : 0.72);
  const far = mix(c.sig, ink, 0.18);
  const near = mix(c.sig, ink, 0.52);
  return (
    <svg className="bs-cover" viewBox="0 0 120 120" aria-hidden="true">
      <rect width="120" height="120" fill={sky} />
      <circle cx="80" cy="41" r="22" fill={paper} />
      <path fill={far} d="M0 34L15 40L21 39L39 51L46 50L65 61L79 63L87 60L98 58L120 44V77H0Z" />
      <path fill={near} d="M120 49L104 57L99 57L80 65L70 66L54 69L120 72ZM0 42L18 51L28 54L34 61L51 66L57 70H0Z" />
      <path fill={ink} d="M0 50L10 52L15 60L26 64L30 69L37 71H0Z" />
      <path fill={c.sig} d="M0 70H120V120H0Z" />
      <path fill={paper} d="M66 70H95L86 72H75ZM71 74H89L84 75H70ZM76 77H82V78H76ZM16 78H27V79H16ZM94 83H114V84H94Z" />
      <path fill={near} d="M0 91Q21 87 47 93T120 84V120H0Z" />
      <path fill={ink} d="M0 98Q21 93 53 103T120 99V120H0Z" />
      <path fill={paper} d="M41 85L54 61V85ZM56 68L64 85H56Z" />
      <path fill={ink} d="M38 87H67L61 91H44Z" />
      <path fill="none" stroke={ink} strokeWidth="1.6" d="M17 24Q22 23 25 28Q26 23 32 22M33 17Q36 16 39 20Q40 16 44 15" />
    </svg>
  );
}

const NAV = [
  ['Today', CalendarDays],
  ['Messages', MessageSquare],
  ['Crew', Users],
] as const;

function Sample({ skin, mode, device, large }: { skin: Skin; mode: Mode; device: Device; large: boolean }) {
  const nav = (
    <span className="bs-nav">
      {NAV.map(([name, I], i) => (
        <span key={name} className={i === 1 ? 'on' : undefined}>
          <I size={18} />
          <b>{name}</b>
        </span>
      ))}
    </span>
  );
  const name = skin.name.trim() || 'My skin';
  return (
    <div
      className={'bs-device ' + device + (large ? ' large' : '')}
      style={vars(skin, mode) as CSSProperties}
      role="img"
      aria-label={`${device} preview. ${name}, ${mode} mode. ${skin.type} type, ${skin.navigation} navigation, ${skin.bubbles} chat bubbles.`}
    >
      {device !== 'Phone' && <div className="bs-rail">{nav}</div>}
      <div className="bs-screen">
        <div className="bs-bar">
          <AppMark icon={skin.icon} size="sm" />
          <span className="bs-name">{name}</span>
          {device === 'Phone' && nav}
        </div>
        <div className="bs-chat">
          <Cover skin={skin} mode={mode} />
          <div className="bs-talk">
            <div className="bs-who">
              <span className="bs-face">
                <Sparkles size={20} />
              </span>
              <span>
                <strong>Nova</strong>
                <span>Your cover is ready.</span>
              </span>
            </div>
            <div className="bs-out">Love the colors.</div>
          </div>
          {large && <div className="bs-compose">Message Nova</div>}
        </div>
      </div>
    </div>
  );
}

/** The sample, scaled down (never up) to the room its holder has, and the switches under it. */
export function Preview({ skin, mode, device, setDevice, setMode }: {
  skin: Skin; mode: Mode; device: Device; setDevice: (d: Device) => void; setMode: (m: Mode) => void;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ scale: 1, large: false });
  useLayoutEffect(() => {
    const box = holder.current;
    const sample = box?.firstElementChild as HTMLElement | null;
    if (!box || !sample) return;
    const measure = () => {
      // Beside the controls the holder has a height of its own; stacked (a phone) it takes the sample's, and the
      // scale stays 1. The big sample (bigger picture, a message box) only where there is room for it.
      const large = !isPhone() && box.clientWidth >= 520 && box.clientHeight >= 460;
      const scale = Math.min(1, box.clientHeight / Math.max(1, sample.offsetHeight));
      setFit((f) => (f.large === large && Math.abs(f.scale - scale) < 0.01 ? f : { scale, large }));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    watch.observe(sample);
    return () => watch.disconnect();
  }, [device]);
  const c = palette(skin, mode);
  return (
    <section className="bs-stage" aria-label="Preview">
      <div className="bs-holder" ref={holder} style={{ '--bs-fit': fit.scale } as CSSProperties}>
        <Sample skin={skin} mode={mode} device={device} large={fit.large} />
      </div>
      {/* (every look the Studio makes clears 4.5:1, palette(); how far is the tooltip) */}
      <div className="bs-modes" title={previewNote(false, contrast(c.sig, c.bg))}>
        <Seg label="Preview size" className="bs-wide" value={device} onChange={setDevice}
          options={devices.map((id) => ({ id, label: id }))} />
        <Seg label="Preview mode" className="bs-wide" value={mode} onChange={setMode}
          options={[{ id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }]} />
      </div>
    </section>
  );
}
