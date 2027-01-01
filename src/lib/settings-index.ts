// Settings → "Find a setting": what each page holds, by the words on screen, plus other words people look for. The page
// it opens is a PageId (views/settings.tsx); a name here that no Settings page shows any more fails
// test/settings-index.test.ts. Features' own switches are added from the registry, so they aren't listed.
export type SettingHit = { label: string; page: string; also?: string; owner?: true; near?: string }; // near: the words to point at when the setting itself is inside something you open
export const SETTINGS_INDEX: SettingHit[] = [
  { label: "Skin Studio", page: "appearance", also: "colors look brand logo font", owner: true },
  { label: "Profile Picture", page: "appearance", also: "avatar portrait photo agent", owner: true },
  { label: "Theme", page: "appearance", also: "dark light mode night" },
  { label: "Density", page: "appearance", also: "compact comfortable spacing smaller" },
  { label: "Motion", page: "appearance", also: "animation reduce" },
  { label: "Clock", page: "appearance", also: "24-hour 12-hour time" },
  { label: "Group areas", page: "sidebar", also: "left bar icons consolidate full" },
  { label: "Order", page: "sidebar", also: "left bar sort alphabetical move hide icons" },
  { label: "Starting order", page: "sidebar", also: "reset left bar" },
  { label: "Tabs in Each Space", page: "spaces", also: "work family school" },
  { label: "File Names", page: "spaces", also: "upload naming" },
  { label: "Enter while an agent is working", page: "crew", also: "steer interrupt queue chat send" },
  { label: "Enhance with", page: "crew", also: "studio prompt rewrite images" },
  { label: "Voice mode", page: "voice", also: "read aloud speak" },
  { label: "How much to read", page: "voice", also: "read aloud short long summary main point everything" },
  { label: "Speed", page: "voice", also: "voice faster slower" },
  { label: "Offline voices", page: "voice", also: "download local" },
  { label: "Name pronunciations", page: "voice", also: "say how names sound" },
  { label: "Names to Spell Right", page: "voice", also: "voice typing dictation dictionary words spelling people places", owner: true },
  { label: "Talk mode", page: "voice", also: "live voice call hold", owner: true },
  { label: "Allow interruptions", page: "voice", also: "live voice call", owner: true },
  { label: "Limits", page: "voice", also: "estimated spend live voice call cost budget", owner: true },
  { label: "Recording summaries", page: "phones", also: "transcript notes", owner: true },
  { label: "Who writes the transcript", page: "phones", also: "recording", owner: true },
  { label: "Who writes the notes", page: "phones", also: "recording", owner: true },
  { label: "Suggested replies", page: "phones", owner: true },
  { label: "Connected Phones", page: "phones", also: "pair add remove iphone android app", owner: true },
  { label: "This Device", page: "notifications", also: "push turn on banner" },
  { label: "Banners at the top", page: "notifications", also: "alerts" },
  { label: "Quiet hours", page: "notifications", near: "Devices", also: "do not disturb night sleep" },
  { label: "Project alerts", page: "notifications", also: "updates" },
  { label: "Scheduled jobs", page: "notifications", also: "schedules cron runs" },
  { label: "Sync every", page: "school", also: "canvas assignments" },
  { label: "Term", page: "school", also: "semester classes" },
  { label: "Pair a Mac", page: "signing", also: "cac card pdf signature" },
  { label: "Add an address", page: "sharing", also: "domain link portal", owner: true },
  { label: "Open on", page: "startup", also: "start page first screen" },
  { label: "Demo Mode", page: "startup", also: "sample data recording" },
  { label: "Setup walkthrough", page: "startup", also: "onboarding tour", owner: true },
  { label: "Update track", page: "updates", also: "version stable nightly beta which track", owner: true },
  { label: "This OS", page: "advanced", also: "name server" },
  { label: "Server config", page: "advanced", also: "file workspaces" },
  { label: "Reset layout", page: "advanced", also: "close tabs panels broken" },
];

export type Found = { label: string; page: string; where: string; row: boolean; near?: string }; // row: one setting on that page (false: the page itself)
/** What matches, best first: a name that starts with the words, a name that has them, then the other words. */
export function findSettings(q: string, pages: readonly { id: string; label: string; where: string }[], extra: readonly SettingHit[] = [], owner = true): Found[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const at = new Map(pages.map((p) => [p.id, p]));
  const all = [
    ...pages.map((p) => ({ label: p.label, page: p.id, where: p.where, also: "", row: false, near: undefined as string | undefined })),
    ...[...SETTINGS_INDEX, ...extra].filter((x) => at.has(x.page) && (owner || !x.owner)).map((x) => { const p = at.get(x.page)!; return { label: x.label, page: x.page, where: p.where === p.label ? p.where : `${p.where} → ${p.label}`, also: x.also ?? "", row: true, near: x.near }; }),
  ];
  const score = (x: (typeof all)[number]) => {
    const name = x.label.toLowerCase();
    if (!words.every((w) => `${name} ${x.also} ${x.row ? "" : x.where.toLowerCase()}`.toLowerCase().includes(w))) return 9;
    return name.startsWith(words.join(" ")) ? 0 : words.every((w) => name.includes(w)) ? 1 : 2;
  };
  return all.map((x) => ({ x, s: score(x) })).filter((y) => y.s < 9).sort((a, b) => a.s - b.s).slice(0, 8).map(({ x }) => ({ label: x.label, page: x.page, where: x.where, row: x.row, ...(x.near ? { near: x.near } : {}) }));
}
