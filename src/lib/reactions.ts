// Reactions on a message between two people (server/messages.ts, docs/MESSAGES.md): one emoji each, like iMessage's.
// The phone app keeps a copy of these rules and this list (app/src/line/reactions.ts). Pure: no DOM, no Node.

/** The six that are one tap away, in iMessage's own order of use. */
export const QUICK = ["❤️", "👍", "👎", "😂", "‼️", "❓"] as const;

/** Behind the plus. Words are what a screen reader says and what the search finds. */
export const MORE: readonly { name: string; emoji: readonly (readonly [string, string])[] }[] = [
  { name: "Faces", emoji: [["😀", "grinning"], ["😁", "beaming"], ["🤣", "rolling laughing"], ["😊", "smiling"], ["😉", "wink"], ["😍", "heart eyes"], ["🥰", "loved"], ["😘", "kiss"], ["😎", "cool"], ["🤩", "star eyes"], ["🥳", "party"], ["🤔", "thinking"], ["🥲", "smiling through tears"], ["😅", "sweat smile"], ["😬", "grimace"], ["🙄", "eye roll"], ["😏", "smirk"], ["😮", "surprised"], ["😱", "shocked"], ["🤯", "mind blown"], ["😢", "sad"], ["😭", "crying"], ["😤", "huffing"], ["😡", "angry"], ["🥶", "cold"], ["😴", "sleeping"], ["🤢", "sick"], ["💀", "skull, dead"], ["🤡", "clown"], ["👀", "eyes, looking"]] },
  { name: "Hands", emoji: [["👏", "clapping"], ["🙌", "raised hands"], ["🙏", "thank you, pray"], ["💪", "strong"], ["👊", "fist bump"], ["🤝", "handshake, deal"], ["🤙", "call me, shaka"], ["✌️", "peace"], ["🤞", "fingers crossed"], ["👌", "okay"], ["🤌", "chef's kiss"], ["👋", "wave"], ["🫶", "heart hands"], ["🤷", "shrug"], ["🤦", "facepalm"]] },
  { name: "Hearts", emoji: [["🧡", "orange heart"], ["💛", "yellow heart"], ["💚", "green heart"], ["💙", "blue heart"], ["💜", "purple heart"], ["🖤", "black heart"], ["🤍", "white heart"], ["💔", "broken heart"], ["💯", "one hundred"], ["✨", "sparkles"]] },
  { name: "Things", emoji: [["🔥", "fire"], ["🎉", "party popper"], ["🎂", "birthday cake"], ["🎁", "gift"], ["🏆", "trophy"], ["⭐", "star"], ["🚀", "rocket"], ["💡", "idea"], ["✅", "done, check"], ["❌", "no, cross"], ["⚠️", "warning"], ["⏰", "alarm clock"], ["📌", "pin"], ["💰", "money"], ["📞", "phone"], ["☕", "coffee"], ["🍕", "pizza"], ["🍻", "cheers"], ["🌮", "taco"], ["🎵", "music"], ["🏠", "home"], ["🚗", "car"], ["☀️", "sun"], ["🌙", "moon, good night"], ["🇺🇸", "flag, United States"]] },
];

const QUICK_WORDS: Record<string, string> = { "❤️": "heart", "👍": "thumbs up", "👎": "thumbs down", "😂": "laughing", "‼️": "emphasis", "❓": "question" };
/** What a reaction is called: for a screen reader, and for a button's title. */
export const emojiName = (emoji: string): string =>
  QUICK_WORDS[emoji] ?? MORE.flatMap((g) => g.emoji).find(([e]) => e === emoji)?.[1] ?? "emoji";

// One emoji and nothing else: a picture with its skin tone, a few joined into one (a family), a country's flag, or a
// keycap. Never letters, never two, never the invisible tags a flag can hide words in.
const PART = String.raw`\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?`;
const ONE = new RegExp(String.raw`^(?:${PART}(?:\u200D${PART}){0,5}|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3)$`, "u");
// Joined ones are checked against the standard's own list where there is one (this OS's server, a current browser): made
// up joins draw as several pictures.
const LISTED = (() => { try { return new RegExp(String.raw`^\p{RGI_Emoji}$`, "v"); } catch { return null; } })();
const PLAIN = /^(?!\p{Emoji_Presentation})\p{Extended_Pictographic}$/u;
/** The emoji in `v` when that's all it is, drawn in color (an old text sign like ❤ gets the mark that says so); null
 *  for anything else. */
export function emojiOf(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 40 || !ONE.test(v)) return null;
  const emoji = PLAIN.test(v) ? v + "\uFE0F" : v;
  return LISTED && !LISTED.test(emoji) ? null : emoji;
}
