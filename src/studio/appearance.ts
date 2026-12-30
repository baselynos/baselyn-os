import { useSyncExternalStore } from 'react';
import { fontsOf, library, palette, radiusOf, rgb, type Library, type Mode, type Skin } from './skin.ts';
import { ME } from '../lib/instance.ts';
import { isDemo, onDemoChange } from '../lib/demo-mode.ts';

const key = () => (isDemo() ? 'baselyn.studio.practice.v1' : 'baselyn.studio.v1');
export function loadBook() {
  try {
    return library(localStorage.getItem(key()));
  } catch {
    return library(null);
  }
}
export function vars(s: Skin, mode: Mode) {
  const c = palette(s, mode),
    f = fontsOf(s),
    r = radiusOf(s),
    caps = s.type === 'Poster' ? 'uppercase' : 'none';
  return {
    '--bg-0': c.bar,
    '--bg-1': c.bg,
    '--bg-2': c.p1,
    '--bg-3': c.p2,
    '--bg-4': c.p3,
    '--text': c.tx,
    '--text-2': c.t2,
    '--text-3': c.t3,
    '--text-4': c.t4,
    '--line': c.ln,
    '--line-2': c.ln,
    '--signal': c.sig,
    '--signal-ink': c.sigink,
    '--signal-text': c.sigtx,
    '--signal-soft': c.p3,
    '--signal-rgb': rgb(c.sig).join(','),
    '--alert': c.red,
    '--display': f.display,
    '--ui': f.text,
    '--cond': f.text,
    '--label-case': caps,
    '--display-case': caps,
    '--radius-sm': Math.min(r, 10) + 'px',
    '--radius-md': r + 'px',
    '--radius-lg': r + 'px',
    '--radius-pill': r * 2 + 'px',
    '--studio-line': s.icons === 'Bold' ? '2.7' : '1.6',
    '--radius-portrait': s.portraits === 'Circle' ? '50%' : s.portraits === 'Tile' ? '8px' : '0',
    '--studio-frame': s.portraits === 'Frame' ? '2px solid ' + c.sig : 'none',
    '--studio-bubble': s.bubbles === 'Accent' ? c.sig : s.bubbles === 'Outline' ? c.bg : c.p3,
    '--studio-ink': s.bubbles === 'Accent' ? c.sigink : c.tx,
    '--studio-outline': s.bubbles === 'Outline' ? '1px solid ' + c.sig : 'none',
  };
}
// Who is told when the skin in use changes (Settings' Skin Studio row says which one it is).
const watchers = new Set<() => void>();
let shown = loadBook().active?.name ?? '';
/** The name of the skin in use, or '' for the OS's own style. */
export function useActiveSkinName() {
  return useSyncExternalStore(
    (f) => {
      watchers.add(f);
      return () => watchers.delete(f);
    },
    () => shown,
  );
}
function paint() {
  const root = document.documentElement;
  shown = loadBook().active?.name ?? '';
  watchers.forEach((f) => f());
  const skin = loadBook().active;
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')) {
    if (!link.dataset.original) link.dataset.original = link.href;
    link.href = skin ? '/icons/' + skin.icon + '.png' : link.dataset.original;
  }

  document.getElementById('baselyn-palette')?.remove();
  root.toggleAttribute('data-studio', !!skin);
  if (!skin) return;
  const sheet = document.createElement('style');
  sheet.id = 'baselyn-palette';
  sheet.textContent = (['dark', 'light'] as const)
    .map(
      (mode) =>
        ':root[data-studio]' +
        (mode === 'light' ? '[data-theme="light"]' : ':not([data-theme="light"])') +
        '{' +
        Object.entries(vars(skin, mode))
          .map(([k, v]) => k + ':' + v + '!important')
          .join(';') +
        '}',
    )
    .join('\n');
  document.head.append(sheet);
}
export function saveBook(book: Library) {
  localStorage.setItem(key(), JSON.stringify(book));
  paint();
}
if (ME.role === 'owner') {
  paint();
  onDemoChange(paint);
  addEventListener('storage', (e) => {
    if (e.key === key()) paint();
  });
}
