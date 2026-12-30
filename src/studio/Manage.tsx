// Skin Studio's More ("Manage & Share") and its Share in Messages dialog: the rarer things done with a skin. The words
// are the phone app's (app/src/studio/Manage.tsx); the pairing pair is the OS's own (it offers a skin to its phones).

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, MoreHorizontal } from 'lucide-react';
import { Button, EmptyLine, IconButton, Loading } from '../components/ui';
import { Dialog } from '../components/Dialog';
import { api, post } from '../lib/api';
import type { Overview, PersonView } from '../lib/messages';
import { envelope, type Skin } from './skin';

export type MoreItem = { id: string; label: string; sub: string; off?: boolean };

// replace with the shared Menu: the right-click menu's host draws under the open Studio (a modal dialog sits on top of
// the page), so this one is drawn inside it, in the same look (.ctx-menu, .ctx-item; a sheet from the bottom on a phone).
export function MoreMenu({ items, onPick }: { items: MoreItem[]; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<{ left: number; top: number; room: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const ids = useId();
  const shut = (focus = true) => {
    setOpen(false);
    setAt(null);
    if (focus) button.current?.focus();
  };
  // Under the button, right edges in line, inside the window; then the focus goes to the first item.
  useLayoutEffect(() => {
    if (!open || !button.current || !list.current) return;
    const b = button.current.getBoundingClientRect(), w = list.current.offsetWidth;
    const top = b.bottom + 4;
    // (the Studio's dialog can be the box a fixed menu is placed in, a glass one is: its corner is taken off)
    const at0 = list.current.getBoundingClientRect();
    setAt({ left: Math.max(8, Math.min(b.right - w, innerWidth - w - 8)) - at0.left, top: top - at0.top, room: innerHeight - top - 8 });
    list.current.querySelector<HTMLButtonElement>('.ctx-item:not(:disabled)')?.focus();
  }, [open]);
  // A press anywhere else closes it.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      // (the dim area on a phone closes it on its own click, so the tap goes no further)
      if (!list.current?.contains(t) && !button.current?.contains(t) && !(t as Element).classList?.contains('ctx-scrim')) shut(false);
    };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, [open]);
  const keys = (e: React.KeyboardEvent) => {
    const all = [...(list.current?.querySelectorAll<HTMLButtonElement>('.ctx-item:not(:disabled)') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') {
      e.preventDefault(); // (not the Studio's own Escape)
      e.stopPropagation();
      shut();
    } else if (e.key === 'Tab') shut(false);
    else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) && all.length) {
      e.preventDefault();
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (i + (e.key === 'ArrowUp' ? -1 : 1) + all.length) % all.length;
      all[next].focus();
    }
  };
  return (
    <>
      <IconButton ref={button} label="Manage and share" icon={<MoreHorizontal size={16} />} aria-haspopup="menu"
        aria-expanded={open} onClick={() => (open ? shut() : setOpen(true))} />
      {open && <>
        <div className="ctx-scrim" aria-hidden onClick={() => shut()} />
        <div ref={list} className="ctx-menu bs-more" role="menu" aria-label="Manage & Share" onKeyDown={keys}
          onPointerDown={(e) => e.stopPropagation() /* (not the Studio sheet's swipe) */}
          style={{ left: at?.left ?? 0, top: at?.top ?? 0, visibility: at ? 'visible' : 'hidden', ...(at ? { ['--ctx-room' as string]: at.room + 'px' } : {}) }}>
          <div className="ctx-title">Manage & Share</div>
          {items.map((it, i) => (
            <button key={it.id} type="button" role="menuitem" className="ctx-item" disabled={it.off}
              aria-label={it.label} aria-describedby={ids + i}
              onClick={() => {
                shut();
                onPick(it.id);
              }}>
              <span className="ctx-two">
                <span>{it.label}</span>
                <span className="ctx-note" id={ids + i}>{it.sub}</span>
              </span>
            </button>
          ))}
        </div>
      </>}
    </>
  );
}

/** Send a skin to someone in Messages. The editor can change while this is open: it sends the skin it was given. */
export function ShareDialog({ skin, close, done }: { skin: Skin; close: () => void; done: (to: string) => void }) {
  const [people, setPeople] = useState<PersonView[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [who, choose] = useState<PersonView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    api<Overview>('/os/api/messages')
      .then((data) => {
        if (current) setPeople(data.people.filter((p) => p.state === 'active' && !p.mismatch && !p.unconfirmed));
      })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, []);
  const whoName = who ? who.nickname || who.name : '';
  const send = async () => {
    if (!who || busy) return;
    setBusy(true);
    setError('');
    try {
      await post('/os/api/messages/people/' + encodeURIComponent(who.id) + '/text', { text: envelope(skin) });
      done(whoName);
    } catch {
      setError('Couldn’t send this skin. Try again.');
      setBusy(false);
    }
  };
  return (
    <Dialog title="Share in Messages" onClose={close} busy={busy}
      footer={<>
        <Button kind="ghost" onClick={close} disabled={busy}>Not now</Button>
        <Button kind="primary" onClick={() => void send()} disabled={!who || busy}>
          {busy ? 'Sending…' : who ? 'Send to ' + whoName : 'Send'}
        </Button>
      </>}>
      <p className="dlg-msg">Only the name and look of {skin.name} will be shared.</p>
      {failed ? <EmptyLine>Couldn’t load your chats in Messages. Try again later.</EmptyLine>
        : !people ? <Loading label="Loading Messages…" />
        : !people.length ? <EmptyLine>Connect to someone in Messages first.</EmptyLine>
        : (
          <div className="panel bs-people" role="group" aria-label="Send to">
            {people.map((p) => {
              const on = who?.id === p.id;
              const name = p.nickname || p.name;
              return (
                <button key={p.id} type="button" aria-pressed={on} className="list-row" disabled={busy}
                  onClick={() => choose(p)}>
                  <span className="list-row-main">
                    <span className="list-row-title">{name}</span>
                    {p.handle && <span className="list-row-meta">@{p.handle}</span>}
                  </span>
                  {on && <Check size={18} aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        )}
      {!!error && <div className="banner alert" role="alert">{error}</div>}
    </Dialog>
  );
}
