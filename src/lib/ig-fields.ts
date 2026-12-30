// Instagram growth details and profile fields, shared by the server (server/instagram.ts validates and stores them)
// and the views (the post's Growth details box, the Feed grid's profile editor, demo mode).
export const IG_MAX_PANELS = 20;
export type Link = { label: string; url: string };
export type FieldKind = "text" | "links" | "list" | "handles";
export type Field<K extends string = string> = { key: K; label: string; kind: FieldKind; max: number; items?: number; hint: string };
export type Details = {
  cta?: string; links?: Link[]; firstComment?: string; altText?: string[]; location?: string; collaborators?: string[]; tags?: string[];
  topics?: string[]; keywords?: string[]; audio?: string; story?: string; bestTime?: string; notes?: string; by?: Record<string, string>;
};
export type Profile = { name?: string; handle?: string; category?: string; bio?: string; links?: Link[]; highlights?: string[]; highlightCovers?: string[]; picture?: string; notes?: string; by?: Record<string, string> };
export const DETAIL_FIELDS: Field<Exclude<keyof Details, "by">>[] = [
  { key: "cta", label: "Call to action", kind: "text", max: 80, hint: "the one thing this post asks people to do, e.g. Book the audit" },
  { key: "links", label: "Links", kind: "links", max: 300, items: 5, hint: "where the post sends people (the bio link, a story link sticker): [{\"label\":\"…\",\"url\":\"https://…\"}]" },
  { key: "firstComment", label: "First comment", kind: "text", max: 2200, hint: "a comment to post and pin right after posting" },
  { key: "altText", label: "Alt text", kind: "list", max: 300, items: IG_MAX_PANELS, hint: "one line per image in panel order (a Reel: its cover); Advanced settings → Accessibility" },
  { key: "location", label: "Location", kind: "text", max: 100, hint: "the location tag, e.g. San Diego, California" },
  { key: "collaborators", label: "Collaborators", kind: "handles", max: 31, items: 5, hint: "@handles to invite as collaborators" },
  { key: "tags", label: "Tag people", kind: "handles", max: 31, items: 20, hint: "@handles to tag in the post" },
  { key: "topics", label: "Topics", kind: "list", max: 40, items: 3, hint: "topics to pick when posting a Reel (3 at most)" },
  { key: "keywords", label: "Search keywords", kind: "list", max: 40, items: 10, hint: "words people search for; work them into the caption" },
  { key: "audio", label: "Audio", kind: "text", max: 100, hint: "the audio to use or rename (ours is original audio)" },
  { key: "story", label: "Story plan", kind: "text", max: 500, hint: "how to share it to Stories, e.g. link sticker to example.com/book" },
  { key: "bestTime", label: "Best time", kind: "text", max: 60, hint: "when to post it, and why" },
  { key: "notes", label: "Notes", kind: "text", max: 2000, hint: "anything else that helps it reach people" },
];
export const PROFILE_FIELDS: Field<Exclude<keyof Profile, "by">>[] = [
  { key: "name", label: "Name", kind: "text", max: 30, hint: "the bold name under the picture" },
  { key: "handle", label: "Username", kind: "text", max: 31, hint: "the @username people find you by, e.g. @samplebrand" },
  { key: "category", label: "Category", kind: "text", max: 40, hint: "the grey line under the name, e.g. Business service" },
  { key: "bio", label: "Bio", kind: "text", max: 150, hint: "150 characters, line breaks allowed" },
  { key: "links", label: "Links in bio", kind: "links", max: 300, items: 5, hint: "up to 5: [{\"label\":\"Book the audit\",\"url\":\"https://example.com/book/\"}]" },
  { key: "highlights", label: "Highlights", kind: "list", max: 15, items: 10, hint: "story highlight names, left to right" },
  { key: "highlightCovers", label: "Highlight covers", kind: "list", max: 120, items: 10, hint: "cover images for the highlights, left to right: _profile/… paths from ig.highlight" },
  { key: "picture", label: "Profile picture", kind: "text", max: 120, hint: "the round picture at the top: a _profile/… path from ig.highlight" },
  { key: "notes", label: "Notes", kind: "text", max: 2000, hint: "profile ideas that don't fit a field" },
];

