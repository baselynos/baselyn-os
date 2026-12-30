/** The head-and-shoulders closeup of each stock crew picture (public/bots/<id>.png: the whole figure on white).
 *  `zoom` and the point it zooms toward (`x`, `y`: per cent of the picture, as CSS transform-origin) are the one copy of
 *  these numbers. The OS draws the closeup in the browser (Portrait, src/components/ui.tsx) and the phone line sends the
 *  same closeup cut out of the file (server/app-line/appearance.ts), so a crew face looks the same on both. An owner's
 *  own upload or a skin's own portrait has no entry here: it is drawn as given. */
export type Closeup = { zoom: number; x: number; y: number };

export const CREW_CLOSEUPS: Readonly<Record<string, Closeup>> = {
  mira: { zoom: 1.1, x: 40, y: 30 },
  apollo: { zoom: 1.9, x: 53, y: 6 },
  jade: { zoom: 1.8, x: 50, y: 6 },
  otto: { zoom: 1.8, x: 50, y: 6 },
  vulcan: { zoom: 1.8, x: 54, y: 9 },
};

export const closeupOf = (id: string): Closeup | null => Object.hasOwn(CREW_CLOSEUPS, id) ? CREW_CLOSEUPS[id] : null;

/** The CSS that zooms a picture to its closeup inside `.portrait` (overflow hidden). */
export const closeupStyle = (c: Closeup) => ({ transform: `scale(${c.zoom})`, transformOrigin: `${c.x}% ${c.y}%` });

/** The part of a `width` x `height` picture that the browser shows in a square `.portrait`: the picture covers the
 *  square (centred across, 20% down: `.portrait img` in src/styles.css), then is zoomed by `zoom` toward (x%, y%) of
 *  the square. In whole pixels, inside the picture, for a cut that matches the OS's closeup. */
export function closeupBox(width: number, height: number, c: Closeup) {
  const side = Math.min(width, height);
  const shown = Math.max(1, Math.min(side, Math.round(side / c.zoom)));
  const left = (width - side) * 0.5 + (side - shown) * (c.x / 100);
  const top = (height - side) * 0.2 + (side - shown) * (c.y / 100);
  return {
    left: Math.min(width - shown, Math.max(0, Math.round(left))),
    top: Math.min(height - shown, Math.max(0, Math.round(top))),
    width: shown, height: shown,
  };
}
