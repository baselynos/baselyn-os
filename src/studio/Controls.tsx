// Skin Studio's controls, top to bottom, as the phone app has them: Simple or Advanced, a starter look, the colour,
// the name, then the style and the app icon (Advanced) or a described look (Simple), and My Skins. Built from the
// OS's parts (Sec, Seg, Button, the .list-row and .input classes); the swatches and the "Aa" tiles show their own
// colours (that's what they are) through custom properties, and everything else is the OS's tokens.

import { useState, type CSSProperties } from 'react';
import { Check, ChevronRight, Sparkles } from 'lucide-react';
import { Button, EmptyLine, Sec, Seg } from '../components/ui';
import { isDemo } from '../lib/demo-mode';
import { vars } from './appearance';
import { ACCENT_NAMES, DETAIL_TITLES, inkOn, sameSkin, sameStyle, STYLE_ORDER, TINT_NAMES, TINTS } from './editor';
import { AppMark } from './Preview';
import { choices, examples, isHex, suggested, swatches, type Library, type Mode, type Skin } from './skin';
import type { useStudio } from './useStudio';

export type Draft = ReturnType<typeof useStudio>;
/** Open another look in the editor (`index`: its place in My Skins; `said`: a line to show once it is open). The
 *  screen asks first when that would lose edits. */
export type Pick = (skin: Skin, index?: number, said?: string) => void;


function Starters({ draft, mode, pick }: { draft: Draft; mode: Mode; pick: Pick }) {
  return (
    <div className="bs-examples" role="group" aria-label="Start with a look">
      {examples.map((skin) => {
        const on = sameStyle(draft.skin, skin);
        return (
          <button key={skin.name} type="button" aria-pressed={on} className={'bs-look' + (on ? ' on' : '')}
            onClick={() => { if (!on) pick(skin); }}>
            {/* the look's own ground, type and accent; the ring round the chosen one is the OS's text colour */}
            <span className="bs-look-face" style={vars(skin, mode) as CSSProperties}>
              <span className="bs-aa" aria-hidden="true">Aa</span>
              <span className="bs-look-name">{skin.name}</span>
              {on && <Check className="bs-look-tick" size={17} aria-hidden="true" />}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function Swatches({ colors, names, value, label, wide, pick }: {
  colors: readonly string[]; names: readonly string[]; value: string; label: string; wide: 6 | 8; pick: (color: string) => void;
}) {
  return (
    <div className={'bs-swatches of' + wide} role="group" aria-label={label}>
      {colors.map((color, i) => {
        const on = value.toUpperCase() === color.toUpperCase();
        return (
          <button key={color} type="button" aria-pressed={on} aria-label={names[i]} title={names[i]}
            className={'bs-swatch' + (on ? ' on' : '')}
            style={{ '--swatch': color, '--swatch-ink': inkOn(color) } as CSSProperties}
            onClick={() => { if (!on) pick(color); }}>
            {on && <Check size={20} aria-hidden="true" />}
          </button>
        );
      })}
    </div>
  );
}

function HexField({ label, value, set }: { label: string; value: string; set: (v: string) => void }) {
  // Only what's half typed lives here. A whole colour always follows the draft, undo and redo included.
  const [partial, edit] = useState<string | null>(null);
  const id = 'bs-hex-' + label.split(' ')[0].toLowerCase();
  return (
    <label className="field bs-hex">
      <span className="label">{label}</span>
      <input className="input" value={partial ?? value} maxLength={7} spellCheck={false} autoCapitalize="characters"
        aria-invalid={partial !== null} aria-describedby={partial !== null ? id : undefined}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          const input = e.target.value;
          if (!isHex(input)) return edit(input);
          edit(null);
          set(input.toUpperCase());
        }}
        onBlur={() => edit(null)} />
      {partial !== null && <span id={id} className="field-hint bs-bad" role="alert">Use # and six hex digits.</span>}
    </label>
  );
}

function StyleRows({ draft }: { draft: Draft }) {
  return (
    <div className="panel bs-group">
      {STYLE_ORDER.map((key) => {
        const options: readonly string[] = choices[key];
        return (
          <div key={key} className="list-row bs-choice">
            <span className="list-row-title">{DETAIL_TITLES[key]}</span>
            <Seg label={DETAIL_TITLES[key]} className="bs-wide" value={draft.skin[key] as string}
              onChange={(value) => draft.edit({ [key]: value })} options={options.map((id) => ({ id, label: id }))} />
          </div>
        );
      })}
    </div>
  );
}

/** Which app icon the skin carries: its picture and the picker. (The phone also puts it on its Home Screen; the OS
 *  shows it on the browser tab once the skin is applied.) */
function HomeIcon({ draft }: { draft: Draft }) {
  const { skin } = draft;
  const standard = skin.icon === 'Standard';
  return (
    <div className="panel bs-group">
      <div className="list-row bs-choice">
        <div className="bs-icon-head">
          <AppMark icon={skin.icon} size="lg" />
          <span className="list-row-main">
            <span className="list-row-title">{standard ? 'Standard' : skin.icon + ' Relay'}</span>
            <span className="list-row-meta">{standard ? 'The regular Baselyn icon' : 'Save & apply puts it on the browser tab'}</span>
          </span>
        </div>
        <Seg label="App icon" className="bs-wide" value={skin.icon} onChange={(icon) => draft.edit({ icon })}
          options={choices.icon.map((id) => ({ id, label: id }))} />
      </div>
    </div>
  );
}

function Describe({ draft, pick, generate }: { draft: Draft; pick: Pick; generate: () => void }) {
  const demo = isDemo();
  return (
    <form className="bs-describe" onSubmit={(e) => {
      e.preventDefault();
      if (!draft.prompt.trim() || draft.busy) return;
      if (demo) pick(suggested(draft.prompt), -1, 'Local preview. Adjust the colors and style to make it yours.');
      else generate();
    }}>
      <input className="input" aria-label="Describe a look" placeholder="Warm paper, rust accents" maxLength={480}
        value={draft.prompt} onChange={(e) => draft.describe(e.target.value)} />
      <Button type="submit" icon={<Sparkles size={14} />} disabled={!draft.prompt.trim() || draft.busy}>
        {demo ? 'Try a look' : draft.busy ? 'Designing…' : 'Try with AI'}
      </Button>
      <span className="field-hint">
        {demo ? 'Demo mode uses color and style keywords. Turn it off for AI.' : 'Your OS helper receives only this description.'}
      </span>
    </form>
  );
}

export function Controls({ draft, mode, book, pick, generate }: {
  draft: Draft; mode: Mode; book: Library; pick: Pick;
  /** Ask the OS's helper for a look (the screen asks first when that would lose edits). */
  generate: () => void;
}) {
  const { skin, advanced } = draft;
  const active = book.active;
  const inUse = active ? book.saved.findIndex((saved) => sameSkin(saved, active)) : -1;
  return (
    <>
      <Seg label="Simple or Advanced" className="bs-wide" value={advanced ? 'advanced' : 'simple'}
        onChange={(value) => draft.more(value === 'advanced')}
        options={[{ id: 'simple', label: 'Simple' }, { id: 'advanced', label: 'Advanced' }]} />
      <Sec label="Start with a Look" />
      <Starters draft={draft} mode={mode} pick={pick} />
      <Sec label="Color" />
      <Swatches label="Accent" colors={swatches} names={ACCENT_NAMES} wide={8} value={skin.accent}
        pick={(accent) => draft.edit({ accent })} />
      {advanced && <>
        <div className="bs-hexes">
          <HexField label="Accent hex" value={skin.accent} set={(accent) => draft.edit({ accent })} />
          <HexField label="Tint hex" value={skin.ground} set={(ground) => draft.edit({ ground })} />
        </div>
        <span className="muted bs-sub">Background tint</span>
        <Swatches label="Background tint" colors={TINTS} names={TINT_NAMES} wide={6} value={skin.ground}
          pick={(ground) => draft.edit({ ground })} />
      </>}
      <Sec label="Name" />
      <input className="input bs-name-input" aria-label="Skin name" placeholder="Skin name" maxLength={36} value={skin.name}
        onChange={(e) => draft.edit({ name: e.target.value })} />
      {advanced ? <>
        <Sec label="Style" />
        <StyleRows draft={draft} />
        <Sec label="App Icon" />
        <HomeIcon draft={draft} />
      </> : <>
        <Sec label="Describe a Look" />
        <Describe draft={draft} pick={pick} generate={generate} />
      </>}
      <Sec label="My Skins" />
      {!book.saved.length ? <EmptyLine>Nothing saved yet. Save keeps a copy here.</EmptyLine> : (
        <div className="panel">
          {book.saved.map((saved, index) => {
            const editing = draft.index === index && sameSkin(saved, skin);
            const sub = [index === inUse ? 'In use' : '', editing ? 'Editing' : ''].filter(Boolean).join(' · ');
            return (
              <button key={index} type="button" className="list-row bs-row" aria-current={editing ? 'true' : undefined}
                onClick={() => { if (!editing) pick(saved, index); }}>
                <AppMark icon={saved.icon} size="md" />
                <span className="list-row-main">
                  <span className="list-row-title">{saved.name}</span>
                  {sub && <span className="list-row-meta">{sub}</span>}
                </span>
                {index === inUse ? <Check size={18} aria-hidden="true" /> : <ChevronRight size={18} aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}
