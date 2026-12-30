import { lstatSync } from "node:fs";
import { join } from "node:path";
import { yamlScalars } from "../crew-runtime.ts";
import { splitModel } from "../model-args.ts";
import { readProfileText, type ProfileText } from "../profile-text.ts";
import { redact } from "../redact.ts";
import { brainOf } from "./brain.ts";
import { homeOf, profileSkills } from "../skills.ts";
import type { LineFiles } from "./files.ts";
import type { AgentCard } from "./protocol/messages.ts";

const INLINE_BYTES = 8 * 1024;
const DOCUMENT_BYTES = 1024 * 1024;
const MODEL_CONFIG_BYTES = 64 * 1024;
const SKILLS_BYTES = 200_000;
const CONTINUED_ON_OS = "\n\nThe rest is on your OS.";
const empty: ProfileText = { text: "", updated: 0, truncated: false };
function isDirectory(path: string) {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

function displayText(value: string) {
  // Clean up controls first so an invisible character cannot break a match for a secret.
  return redact(value.replace(/\r\n?/g, "\n").replace(/(?![\t\n])[\p{Bidi_Control}\p{Cc}]/gu, ""));
}

const nameWords = (value: string) => value.replace(/[-_]+/g, " ").replace(/(^|\s)\p{Ll}/gu, (letter) => letter.toUpperCase());

function skillSentence(description: string) {
  const plain = description.replace(/[*\x60#[\]<>]|~~|(?<![\p{L}\p{N}_])_+|_+(?![\p{L}\p{N}_])/gu, "");
  const line = displayText(plain)
    .replace(/\s+/g, " ").trim();
  const sentence = line.split(/(?<=[.!?])\s+(?=\p{Lu})/u, 1)[0];
  if (!sentence) return "No description yet.";
  if (sentence.length > 240) return sentence.slice(0, 237).replace(/\s+\S*$/, "") + "…";
  return /[.!?]$/.test(sentence) ? sentence : sentence + ".";
}

/** A model id as a plain name: "sample/claude-opus-5-5" is "Claude Opus 5.5". Null for anything that isn't an id. */
export function modelOf(value: string) {
  const { id } = splitModel(redact(value));
  if (!/^(?:[\w.-]+\/)?[a-z\d][a-z\d. -]{0,119}$/i.test(id)) return null;
  const label = id.split("/").at(-1)!
    .replace(/-\d{8}$/, "")
    .replace(/^(claude-(?:fable|opus|sonnet|haiku)-\d+)-(\d+)$/i, "$1.$2");
  return { id, name: nameWords(label).replace(/\bGpt (?=\d)/g, "GPT-") };
}

function inlineStart(text: string, limit: number) {
  // Decode a byte prefix without emitting a broken character at the boundary.
  const bytes = Buffer.from(text);
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(0, limit), { stream: true });
}

const continuation = (doc: ProfileText) => doc.truncated ? CONTINUED_ON_OS : "";

export function agentCard({ id: agent, name }: { id: string; name: string }, files: LineFiles, device: string): AgentCard {
  const card: AgentCard = { agent, soul: "", skills: [], memory: "", model: null, updated: new Date(0).toISOString() };
  if (!/^[a-z0-9_-]{1,40}$/.test(agent)) return card;
  const home = homeOf(agent), memories = join(home, "memories");
  if (!isDirectory(home) || (agent !== "default" && !isDirectory(join(home, "..")))) return card;
  const soul = () => readProfileText(join(home, "SOUL.md"), DOCUMENT_BYTES) ?? empty;
  const memory = () => isDirectory(memories) ? readProfileText(join(memories, "MEMORY.md"), DOCUMENT_BYTES) ?? empty : empty;

  const soulDoc = soul(), memoryDoc = memory();
  const model = readProfileText(join(home, "config.yaml"), MODEL_CONFIG_BYTES) ?? empty;
  const { skills, updated } = profileSkills(agent);
  card.updated = new Date(Math.max(soulDoc.updated, memoryDoc.updated, model.updated, updated)).toISOString();
  const modelText = model.truncated ? model.text.slice(0, Math.max(0, model.text.lastIndexOf("\n"))) : model.text;
  const profile = yamlScalars(modelText);
  const picked = modelOf(profile["model.default"] || profile["model.model"] || profile.model || "");
  const rawProvider = (profile["model.provider"] || "").trim();
  const provider = /^[a-z0-9][a-z0-9._-]{0,40}$/.test(rawProvider) ? rawProvider : undefined;
  card.model = picked?.name ?? null;
  if (picked) card.brain = brainOf(picked, { text: modelText, whole: !model.truncated }, displayText(name), provider);
  // (as many skills as fit: the card is one answer on the line, with the agent's own words beside them)
  let room = SKILLS_BYTES;
  for (const [name, { description }] of skills) {
    const safe = redact(name).trim();
    if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,119}$/u.test(safe)) continue;
    const skill = { name: nameWords(safe), says: skillSentence(description) };
    if ((room -= Buffer.byteLength(JSON.stringify(skill)) + 1) < 0) break;
    card.skills.push(skill);
  }

  for (const [field, doc, read, title] of [
    ["soul", soulDoc, soul, "About this agent"], ["memory", memoryDoc, memory, "What this agent remembers"],
  ] as const) {
    const body = displayText(doc.text), end = continuation(doc), full = body + end;
    card[field] = inlineStart(body, INLINE_BYTES - Buffer.byteLength(end)) + end;
    if (doc.truncated || card[field] !== full) {
      const refField = `${field}File` as const;
      card[refField] = files.cardReference(agent, title, full, () => {
        const current = read();
        return displayText(current.text) + continuation(current);
      }, device);
    }
  }
  return card;
}
