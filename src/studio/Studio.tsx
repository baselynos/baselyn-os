// Skin Studio: make a look for the OS and the phone app, see it live, keep it and share it. The same screen as the
// phone app's (app/src/studio/), built from the OS's parts: the shared Dialog (its title, the X, Escape, a sheet on a
// phone) with Undo, Redo and More beside the title, numbered sections, Save beside the one primary Save & apply at the
// foot. Closing it, and picking another look, asks first when edits would be lost.
//
// On a computer the preview has a column of its own and stays in view while the controls scroll beside it; at phone
// width (700) they stack as the phone app does: the preview over the list (in it, on a short screen), Save at the foot.
//
// skin.ts and useStudio.ts are mirrored with the phone app and are not changed here; editor.ts is the phone's too.

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, Palette, Redo2, Undo2 } from 'lucide-react';
import { Button, IconButton } from '../components/ui';
import { Dialog, useConfirm } from '../components/Dialog';
import { post } from '../lib/api';
import { isDemo } from '../lib/demo-mode';
import { has } from '../lib/instance';
import { isPhone } from '../lib/viewport';
import { loadBook, saveBook, useActiveSkinName } from './appearance';
import { Controls, type Pick } from './Controls';
import { hasEdits, NOTICE_MS, plainError, restoreChoice } from './editor';
import { MoreMenu, ShareDialog, type MoreItem } from './Manage';
import { Preview, type Device } from './Preview';
import { readSkin, received, validate, type Mode, type Skin } from './skin';
import { useStudio } from './useStudio';
import './studio.css';

/** Settings' Skin Studio row says which skin is in use, as the phone's row does. */
export function StudioHint() {
  const name = useActiveSkinName();
  return <>{name ? 'Using ' + name : 'Make, save and share your own look'}</>;
}

/** Opens the Studio (Settings), or a skin someone shared in Messages, to preview it before keeping it.
 *  `short`: the row it sits in already says Skin Studio, so the button only says Open. */
export function StudioButton({ text, short }: { text?: string; short?: boolean }) {
  const skin = received(text);
  const [open, set] = useState(false);
  if (text && !skin) return null;
  return (
    <>
      {short ? (
        <Button aria-label="Open Skin Studio" onClick={() => set(true)}>
          Open
        </Button>
      ) : (
        <Button icon={<Palette size={14} />} onClick={() => set(true)}>
          {skin ? 'Preview ' + skin.name : 'Skin Studio'}
          <ChevronRight size={14} />
        </Button>
      )}
      {open && createPortal(<Editor initial={skin ?? undefined} close={() => set(false)} />, document.body)}
    </>
  );
}

function Editor({ initial, close }: { initial?: Skin; close: () => void }) {
  const confirm = useConfirm();
  const [book, update] = useState(loadBook);
  const draft = useStudio(
    book,
    (b) => {
      try {
        saveBook(b);
      } catch {
        throw Error('Couldn’t save this skin. Check your storage and try again.');
      }
      update(b);
    },
    initial,
  );
  const { skin, notice, say } = draft;
  const [mode, setMode] = useState<Mode>(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  const [device, setDevice] = useState<Device>(isPhone() ? 'Phone' : innerWidth < 1100 ? 'Tablet' : 'Desktop');
  const [sharing, share] = useState<Skin | null>(null);
  const [working, setWorking] = useState(false);
  const host = useRef<HTMLSpanElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const dirty = hasEdits(skin, book, initial, null);
  const words = 'Your edits to ' + (skin.name.trim() || 'this skin') + ' aren’t saved. Save keeps them in My Skins.';

  // A browser can close a modal on its own (Chrome: a second Escape). Kept, it comes back.
  const reopen = () => {
    const box = host.current?.querySelector('dialog');
    if (box && !box.open && box.isConnected) box.showModal();
  };
  // One question before edits would be lost: closing, or switching to another look.
  const leave = () => {
    if (!dirty) return close();
    void confirm({ title: 'Leave without saving?', body: words, yes: 'Leave', no: 'Keep it', danger: true })
      .then((yes) => (yes ? close() : reopen()));
  };
  const guard = (go: () => void) => {
    if (!dirty) return go();
    void confirm({ title: 'Switch without saving?', body: words, yes: 'Switch', no: 'Keep it', danger: true })
      .then((yes) => { if (yes) go(); });
  };
  const pick: Pick = (next, index = -1, said) => guard(() => {
    draft.choose(next, index);
    if (said) say(said);
  });

  // Leaving the page (a reload, closing the tab) with edits: the browser's own question.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [dirty]);

  // A line about what just happened goes by itself after a few seconds; a screen reader hears it as it comes.
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => say(''), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice, say]);

  async function act(job: () => Promise<void>, fallback = 'That didn’t work. Try again.') {
    if (working) return;
    setWorking(true);
    try {
      await job();
    } catch (e) {
      say(plainError(e, fallback));
    } finally {
      setWorking(false);
    }
  }
  function kept(): Skin | null {
    try {
      return validate(skin);
    } catch {
      say('Give your skin a short name before sharing.');
      return null;
    }
  }
  async function exportFile(s: Skin) {
    const name = s.name.replace(/[^a-zA-Z0-9_-]/g, '_') + '.baselyn.json';
    const blob = new Blob([JSON.stringify(s, null, 2)], { type: 'application/json' });
    // A phone or a tablet shares it (Save to Files, AirDrop, Mail); a computer downloads it.
    const doc = new File([blob], name, { type: 'application/json' });
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [doc] })) {
      try {
        await navigator.share({ files: [doc] });
      } catch (e) {
        if ((e as Error)?.name !== 'AbortError') throw e;
      }
      return;
    }
    const a = document.createElement('a');
    a.download = name;
    a.href = URL.createObjectURL(blob);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    say('Skin exported.');
  }

  const online = !isDemo();
  const restore = restoreChoice(book.previous !== undefined);
  const items: MoreItem[] = [
    { id: 'copy', label: 'Duplicate', sub: 'Start a new skin from this one' },
    { id: 'reset', label: 'Reset edits', sub: 'Back to how it was last kept' },
    { id: 'import', label: 'Import skin', sub: 'Open a Baselyn skin file' },
    { id: 'export', label: 'Export or share file', sub: 'Save or send it as a file' },
    ...(online && has('messages') ? [{ id: 'messages', label: 'Share in Messages', sub: 'Send it to someone you message' }] : []),
    ...(online ? [
      { id: 'offer', label: 'Offer to paired devices', sub: 'Paired phones start with this skin' },
      { id: 'clear', label: 'Clear device default', sub: 'Paired phones keep their own look' },
    ] : []),
    { id: 'regular', label: 'Use OS style', sub: 'The OS’s own look, no skin' },
    { id: 'previous', label: 'Restore previous', ...restore },
  ];
  const run = (id: string) => {
    if (id === 'copy') return draft.duplicate();
    if (id === 'reset') return draft.reset();
    if (id === 'import') return file.current?.click();
    // Both put another look in the editor: ask first when that would lose edits.
    if (id === 'regular') return guard(() => draft.restore(false));
    if (id === 'previous') return restore.off ? undefined : guard(() => draft.restore(true));
    const s = kept();
    if (!s) return;
    if (id === 'messages') return share(s);
    if (id === 'export') return void act(() => exportFile(s), 'Couldn’t share this file. Try again.');
    if (id === 'offer' || id === 'clear')
      return void act(async () => {
        await post('/os/api/catalog/studio/default', { skin: id === 'offer' ? s : null });
        say('Paired devices will see the change on reconnect.');
      });
  };

  return (
    // (Clicks and keys stay in here: the Studio can open from a message bubble, which has its own.)
    <span ref={host} className="bs-host" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <Dialog title="Skin Studio" size="wide" className="bs" bodyClassName="bs-body" onClose={leave} keepOnOutside={dirty}
        icon={
          <span className="bs-acts">
            <IconButton label="Undo" icon={<Undo2 size={16} />} disabled={!draft.canUndo} onClick={draft.undo} />
            <IconButton label="Redo" icon={<Redo2 size={16} />} disabled={!draft.canRedo} onClick={draft.redo} />
            <MoreMenu items={items} onPick={run} />
          </span>
        }
        footer={<>
          <Button onClick={() => draft.persist(false)}>Save</Button>
          <Button kind="primary" className="bs-apply" onClick={() => draft.persist(true)}>Save & apply</Button>
        </>}>
        <Preview skin={skin} mode={mode} device={device} setDevice={setDevice} setMode={setMode} />
        <div className="bs-side">
          <section className="bs-tools" aria-label="Skin">
            <Controls draft={draft} mode={mode} book={book} pick={pick}
              generate={() => guard(() => void draft.generate((prompt) => post('/os/api/catalog/studio/design', { prompt })))} />
          </section>
          {/* What just happened, over the foot of the list: it never moves the page, and goes by itself. */}
          <div className="bs-notice" role="status" aria-live="polite">{notice || null}</div>
        </div>
        <input ref={file} type="file" hidden accept=".json,application/json"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            if (f.size > 4096) return say('This skin is too large.');
            void act(async () => {
              const next = readSkin(await f.text());
              pick(next, -1, 'Imported for preview. Save to keep it.');
            }, 'Couldn’t open this file. Choose a Baselyn skin.');
          }} />
      </Dialog>
      {sharing && <ShareDialog skin={sharing} close={() => share(null)} done={(to) => {
        share(null);
        say('Shared in Messages with ' + to + '.');
      }} />}
    </span>
  );
}
