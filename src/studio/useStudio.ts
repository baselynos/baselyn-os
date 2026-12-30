import { useRef, useState } from 'react';
import { examples, save, suggested, validate, type Library, type Skin } from './skin.ts';

type Draft = { base: Skin; skin: Skin; index: number };
export function useStudio(book: Library, write: (value: Library) => void, initial?: Skin) {
  const start = initial ?? book.active ?? examples[0];
  const [draft, set] = useState<Draft>({
    base: start,
    skin: start,
    index: initial ? -1 : book.saved.findIndex((x) => JSON.stringify(x) === JSON.stringify(start)),
  });
  const revision = useRef(0);
  const [past, back] = useState<Draft[]>([]),
    [future, ahead] = useState<Draft[]>([]);
  const [advanced, more] = useState(false),
    [prompt, describe] = useState(''),
    [busy, wait] = useState(false);
  const [notice, say] = useState(initial ? 'Preview only. Apply when ready.' : '');
  const { skin, index } = draft;
  function choose(value: Skin, i = -1, base = value) {
    revision.current++;
    back([...past.slice(-49), draft]);
    ahead([]);
    set({ base, skin: value, index: i });
    say('');
  }
  function move(undo: boolean) {
    const list = undo ? past : future;
    if (!list.length) return;
    revision.current++;
    (undo ? back : ahead)(list.slice(0, -1));
    (undo ? ahead : back)([...(undo ? future : past), draft]);
    set(list[list.length - 1]);
    say('');
  }
  function persist(apply: boolean) {
    try {
      const next = save(book, skin, index, apply);
      write(next);
      revision.current++;
      const saved = validate(skin);
      set({ base: saved, skin: saved, index: index < 0 ? next.saved.length - 1 : index });
      say(apply ? 'Applied. Your last look is available under Restore.' : 'Saved to My skins.');
    } catch (e) {
      say(e instanceof Error ? e.message : 'Could not save this skin.');
    }
  }
  function restore(previous: boolean) {
    const active = previous ? (book.previous ?? null) : null;
    try {
      write({ ...book, active, previous: book.active });
      const index = active ? book.saved.findIndex((x) => JSON.stringify(x) === JSON.stringify(active)) : -1;
      choose(active ?? examples[0], index);
      say(active ? 'Previous skin restored.' : 'Regular appearance restored. The sample is a preview.');
    } catch {
      say('Could not restore this skin.');
    }
  }
  async function generate(ask: (text: string) => Promise<unknown>) {
    if (!prompt.trim() || busy) return;
    const at = revision.current;
    const stale = () => {
      if (at === revision.current) return false;
      say('Kept your latest edits. Try again for a fresh suggestion.');
      return true;
    };
    wait(true);
    say('Making a preview…');
    try {
      const result = validate(await ask(prompt.trim()));
      if (stale()) return;
      choose(result);
      say('AI suggestion. Adjust anything you like.');
    } catch {
      if (stale()) return;
      choose(suggested(prompt));
      say('AI unavailable. Here’s a local color and style match.');
    } finally {
      wait(false);
    }
  }
  return {
    skin,
    index,
    advanced,
    more,
    choose,
    edit: (delta: Partial<Skin>) => choose({ ...skin, ...delta }, index, draft.base),
    duplicate: () => {
      choose({ ...skin, name: skin.name.slice(0, 30) + ' copy' });
      say('Editing a copy. Give it a name and save.');
    },
    undo: () => move(true),
    redo: () => move(false),
    canUndo: past.length > 0,
    canRedo: future.length > 0,
    reset: () => choose(index >= 0 ? book.saved[index] : draft.base, index),
    notice,
    say,
    persist,
    restore,
    prompt,
    describe: (text: string) => {
      revision.current++;
      describe(text);
    },
    busy,
    generate,
  };
}
