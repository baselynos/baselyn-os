// Mirrored from the phone app (app/src/studio/editor.ts), word for word: change both together.
// The Skin Studio screen's own rules, free of React Native so they run in Node tests: when a change would be lost,
// how the screen is laid out for its window, the names on screen, and the words that reach the screen when
// something goes wrong. The skin itself (its format, palette and contrast) is skin.ts, mirrored with the OS.

import { contrast, details, examples, type Library, type Skin } from './skin.ts';

// The same file can arrive with a different property order or hex case. Saving trims the name.
export function sameStyle(a: Skin, b: Skin) {
  return a.accent.toUpperCase() === b.accent.toUpperCase() &&
    a.ground.toUpperCase() === b.ground.toUpperCase() &&
    details.every(key => a[key] === b[key]);
}

export function sameSkin(a: Skin, b: Skin) {
  return a.name.trim() === b.name.trim() && sameStyle(a, b);
}

/** Whether the draft holds changes that would be lost by closing or by picking another look: it is none of the looks
 *  that can be opened again as they are (what the Studio opened on, the one in use, anything in My Skins, a starter
 *  look, the skin the OS offers). Picking one starter and then another loses nothing, so it asks nothing. */
export function hasEdits(skin: Skin, book: Library, initial?: Skin, offered?: Skin | null) {
  const kept = [initial ?? book.active ?? examples[0], ...(book.active ? [book.active] : []), ...book.saved, ...examples,
    ...(offered ? [offered] : [])];
  return !kept.some(x => sameSkin(skin, x));
}

export function studioLayout(width: number, height: number, scale: number, rail: boolean) {
  const wide = rail && width >= 680;
  const column = wide ? Math.min(480, Math.round(width * 0.52)) : width;
  const inside = column - 32;
  return {
    wide, column,
    compact: !wide && (height < 730 || scale > 1.22),
    // Keep the swatches at least 44 pt wide, including the space around the selection outline.
    accentColumns: inside >= 8 * 44 + 7 * 4 ? 8 : 4,
    tintColumns: inside >= 6 * 44 + 5 * 4 ? 6 : 3,
    // Standard is the longest of four names. In the narrow layout use two equal pairs.
    splitIcons: inside < 360 || scale > 1.1,
    stackedHex: inside < 300 || scale > 1.3,
    stackedTiles: inside < 275 || scale > 1.55,
  };
}

export type StudioLayout = ReturnType<typeof studioLayout>;

/** The accent swatches' spoken names, in the order of skin.ts `swatches`. */
export const ACCENT_NAMES = ['Blue', 'Teal', 'Green', 'Gold', 'Rust', 'Rose', 'Violet', 'Slate'] as const;
/** The background tints offered in Advanced, light enough to tint either scheme. */
export const TINTS = ['#D8EEE6', '#F5DFC8', '#DBE8F9', '#E7DEF2', '#EFE1E3', '#D6DBDF'] as const;
export const TINT_NAMES = ['Seafoam', 'Sand', 'Sky', 'Lilac', 'Blush', 'Stone'] as const;

/** Each style choice's name on screen: a row's name, in sentence case as Settings' rows are ("Haptic feedback"). */
export const DETAIL_TITLES = {
  type: 'Type', corners: 'Components', portraits: 'Agent portraits', icons: 'Icons',
  icon: 'App icon', navigation: 'Navigation', background: 'Background', bubbles: 'Chat bubbles',
} as const;
/** The choices under Style, in order. The app icon is not one of them: it has its own section, beside the picture
 *  of it and the buttons that put it on the Home Screen. */
export const STYLE_ORDER = details.filter(key => key !== 'icon');

/** The ink for a mark drawn on a swatch: white where it reads, else black. */
export function inkOn(hex: string): '#FFFFFF' | '#000000' {
  return contrast(hex, '#FFFFFF') >= 4.5 ? '#FFFFFF' : '#000000';
}

/** The line beside Light and Dark: the accent's contrast on the page, or that Mono replaces the accent. */
export function previewNote(mono: boolean, ratio: number): string {
  return mono ? 'Mono on' : ratio.toFixed(1) + '∶1 contrast';
}

/** How long a line about what just happened stays above the buttons before it goes by itself. */
export const NOTICE_MS = 4500;

/** The words of something that went wrong, when they are already plain (the skin's own checks: "This skin is too
 *  large."); anything else (a native error, a code) becomes one calm line. */
export function plainError(e: unknown, fallback = 'That didn’t work. Try again.'): string {
  const said = e instanceof Error ? e.message.trim() : '';
  if (!said || said.length > 90 || !/[.!?]$/.test(said) || /[{}[\]<>_\\/:=]|error|exception|null|undefined/i.test(said)) return fallback;
  return said;
}

/** Restore previous: what its line says, and whether it can be taken. */
export function restoreChoice(previous: boolean): { off: boolean; sub: string } {
  return previous ? { off: false, sub: 'Swap back to the look before' } : { off: true, sub: 'Nothing to go back to yet' };
}
