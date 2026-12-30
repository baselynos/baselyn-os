import { isStandardName } from "../../src/lib/names.ts";

/** Turn a machine name into words, leaving ordinary titles alone. */
export function plainLabel(name: string): string {
  if (!/^[\p{L}\p{N}]+(?:\.[\p{N}]+)*(?:[-_][\p{L}\p{N}]+(?:\.[\p{N}]+)*)+$/u.test(name)) return name;
  const words = name.replace(/[-_]/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A title for a file card. The original file name is still used when saving or sharing the file. */
export function plainName(name: string): string {
  const stem = name.replace(/\.[A-Za-z0-9]{1,8}$/, "") || name;
  const filed = isStandardName(name);
  const title = filed ? stem.slice(11, stem.lastIndexOf("__")) : stem;
  const words = plainLabel(title).replace(/(?<=[\p{L}\p{N}])_+(?=[\p{L}\p{N}])/gu, " ");
  return filed ? words.charAt(0).toUpperCase() + words.slice(1) : words;
}

/** Folder names can start with a bracketed sort number. Keep it for ordering, and leave it off the title. */
export const projectTitle = (name: string) => name.replace(/^\s*\[\d+\]\s*/, "").trim() || name;

// Match whole emoji sequences, including flags, keycaps and joined figures.
const emoji = new RegExp("\\p{RGI_Emoji}|\\uFE0F", "gv");
export const withoutEmoji = (text: string) => text.replace(emoji, "");
