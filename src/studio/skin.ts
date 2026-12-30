// Baselyn Skin v1. Kept portable for the browser, paired app and owner API.
// Imported documents never supply selectors, markup, resources, routes or executable code.
export const choices = {
  type: ['Modern', 'Poster', 'Mono'],
  corners: ['Square', 'Soft', 'Round'],
  icons: ['Fine', 'Bold'],
  navigation: ['Quiet', 'Tinted', 'Solid'],
  bubbles: ['Outline', 'Filled', 'Accent'],
  portraits: ['Circle', 'Tile', 'Frame'],
  background: ['Paper', 'Mist', 'Ink'],
  icon: ['Standard', 'Tide', 'Ember', 'Iris'],
} as const;
export type Detail = keyof typeof choices;
export type Skin = { format: 'baselyn.skin'; version: 1; name: string; accent: string; ground: string } & {
  [K in Detail]: (typeof choices)[K][number];
};
export type Mode = 'dark' | 'light';
export const examples: Skin[] = [
  {
    format: 'baselyn.skin',
    version: 1,
    name: 'Sea Glass',
    accent: '#008579',
    ground: '#419B93',
    type: 'Modern',
    corners: 'Round',
    icons: 'Fine',
    navigation: 'Tinted',
    bubbles: 'Accent',
    portraits: 'Circle',
    background: 'Mist',
    icon: 'Tide',
  },
  {
    format: 'baselyn.skin',
    version: 1,
    name: 'Kiln',
    accent: '#BC4322',
    ground: '#C67B43',
    type: 'Poster',
    corners: 'Square',
    icons: 'Bold',
    navigation: 'Solid',
    bubbles: 'Outline',
    portraits: 'Frame',
    background: 'Paper',
    icon: 'Ember',
  },
  {
    format: 'baselyn.skin',
    version: 1,
    name: 'After Hours',
    accent: '#935AFF',
    ground: '#593797',
    type: 'Mono',
    corners: 'Soft',
    icons: 'Fine',
    navigation: 'Quiet',
    bubbles: 'Filled',
    portraits: 'Tile',
    background: 'Ink',
    icon: 'Iris',
  },
];
export const swatches = ['#073FF0', '#008579', '#789524', '#E69515', '#BC4322', '#C73974', '#935AFF', '#535965'];
export const details = Object.keys(choices) as Detail[];
export const isHex = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
export function validate(raw: unknown): Skin {
  const s = raw as Skin;
  if (!s || s.format !== 'baselyn.skin' || s.version !== 1) throw Error('Choose a Baselyn version 1 skin.');
  if (
    Object.keys(s).some((k) => !Object.prototype.hasOwnProperty.call(examples[0], k)) ||
    !isHex(s.accent) ||
    !isHex(s.ground) ||
    details.some((k) => !(choices[k] as readonly string[]).includes(s[k]))
  )
    throw Error('Unsupported settings. Only built-in styles and colors are allowed.');
  if (
    typeof s.name !== 'string' ||
    !s.name.trim() ||
    s.name.length > 36 ||
    /[<>\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(s.name)
  )
    throw Error('Use a short name with no line breaks or angle brackets.');
  return { ...s, name: s.name.trim() };
}
export function readSkin(text: string) {
  if (text.length > 4096) throw Error('This skin is too large.');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw Error('This file is not a Baselyn skin.');
  }
  return validate(raw);
}
const prefix = 'Baselyn skin · ';
export const envelope = (s: Skin) => prefix + JSON.stringify(validate(s));
export function received(text?: string | null) {
  if (text?.startsWith(prefix))
    try {
      return readSkin(text.slice(prefix.length));
    } catch {
      /* show plain text */
    }
  return null;
}
export function rgb(hex: string) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}
export function mix(a: string, b: string, t: number) {
  const end = rgb(b);
  return (
    '#' +
    rgb(a)
      .map((x, i) =>
        Math.round(x + (end[i] - x) * t)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}
function luminance(color: string) {
  return rgb(color).reduce((sum, n, i) => {
    const c = n / 255;
    return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0);
}
export function contrast(a: string, b: string) {
  const x = luminance(a) + 0.05,
    y = luminance(b) + 0.05;
  return Math.max(x, y) / Math.min(x, y);
}
export function palette(s: Skin, mode: Mode) {
  const dark = mode === 'dark',
    paper = dark ? '#101216' : '#ffffff',
    ink = dark ? '#ffffff' : '#000000';
  const tint = { Paper: 0.035, Mist: 0.12, Ink: 0.18 }[s.background];
  const bg = mix(paper, s.ground, tint),
    p1 = mix(bg, ink, 0.035),
    p2 = mix(bg, ink, 0.065),
    p3 = mix(bg, ink, 0.1);
  const bar =
    s.navigation === 'Solid'
      ? mix(bg, s.accent, 0.24)
      : s.navigation === 'Tinted'
        ? mix(bg, s.accent, 0.12)
        : paper;
  const surfaces = [bg, p1, p2, p3, bar];
  function readable(start: string, min = 4.6) {
    for (let i = 0; i <= 100; i++) {
      const color = mix(start, ink, i / 100);
      if (surfaces.every((x) => contrast(color, x) >= min)) return color;
    }
    return ink;
  }
  const sig = readable(s.accent),
    sigink = contrast(sig, '#ffffff') >= 4.5 ? '#ffffff' : '#000000';
  const tx = readable(mix(bg, ink, 0.94), 7),
    t2 = readable(mix(bg, ink, 0.8)),
    t3 = readable(mix(bg, ink, 0.66));
  const red = readable('#cc3328');
  return {
    bg,
    bar,
    p1,
    p2,
    p3,
    ln: mix(bg, ink, 0.23),
    tx,
    t2,
    t3,
    t4: t3,
    sig,
    sigtx: sig,
    sigink,
    ck: sig,
    red,
    redtx: red,
    onred: contrast(red, '#ffffff') >= 4.5 ? '#ffffff' : '#000000',
    camera: '#0b0c0e',
  };
}
export const radiusOf = (s: Skin) => ({ Square: 0, Soft: 9, Round: 19 })[s.corners];
export const fontsOf = (s: Skin) => ({
  text: s.type === 'Mono' ? 'IBM Plex Mono' : 'Barlow',
  display: s.type === 'Poster' ? 'Big Shoulders Display' : s.type === 'Mono' ? 'IBM Plex Mono' : 'Barlow',
  mono: 'IBM Plex Mono',
});
export function suggested(prompt: string): Skin {
  const p = prompt.toLowerCase();
  const base = /purple|violet|night|space|neon|tech|lavender/.test(p)
    ? examples[2]
    : /warm|paper|bold|sun|orange|red|desert|rust/.test(p)
      ? examples[1]
      : examples[0];
  const color =
    p.match(/#[a-f0-9]{6}\b/)?.[0] ??
    swatches[
      [
        'blue|ocean|sky',
        'teal|mint',
        'green|forest',
        'gold|yellow',
        'orange|red',
        'pink|rose',
        'purple|violet',
        'gray|grey',
      ].findIndex((x) => RegExp(x).test(p))
    ];
  const result = { ...base, ...(color ? { accent: color, ground: color } : {}), name: 'My design' };
  for (const k of details)
    for (const option of choices[k]) if (p.includes(option.toLowerCase())) Object.assign(result, { [k]: option });
  return result;
}
export type Library = { saved: Skin[]; active: Skin | null; previous?: Skin | null };
export const empty: Library = { saved: [], active: null };
export function library(raw: string | null): Library {
  if (!raw) return empty;
  const x = JSON.parse(raw);
  return {
    saved: x.saved.map(validate),
    active: x.active ? validate(x.active) : null,
    ...(x.previous !== undefined ? { previous: x.previous ? validate(x.previous) : null } : {}),
  };
}
export function save(l: Library, draft: Skin, index: number, apply: boolean) {
  const skin = validate(draft),
    saved = [...l.saved];
  if (index < 0) saved.push(skin);
  else saved[index] = skin;
  const changed = JSON.stringify(skin) !== JSON.stringify(l.active);
  return { ...l, saved, ...(apply && changed ? { active: skin, previous: l.active } : {}) };
}
