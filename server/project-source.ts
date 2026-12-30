import { visibleText } from "../src/lib/outside-material.ts";

export type ProjectSource = {
  kind: "owner" | "crew" | "collaborator" | "client" | "unknown";
  name: string | null;
  role: "Owner" | "Owner’s agent" | "Collaborator" | "Client through the share portal" | "Unknown";
  via?: "project-key" | "share-portal" | "shared-inbox";
  agent?: string;
  at?: string;
  outside?: true;
};

export const unknownSource: ProjectSource = { kind: "unknown", name: null, role: "Unknown" };
type Actor = { person: string; via: string; agent?: string | null; at?: string };

export function projectSource(author?: Actor | null, client = false): ProjectSource {
  if (!author || typeof author.person !== "string") return unknownSource;
  const details = { name: visibleText(author.person).replace(/\s+/g, " ").trim() || null, ...(author.at && { at: author.at }) };
  switch (author.via) {
    case "owner": return { ...details, kind: "owner", role: "Owner" };
    case "crew": return { ...details, kind: "crew", role: "Owner’s agent", ...(author.agent && { agent: visibleText(author.agent) }) };
    // Only collaborator keys can write. A portal name is what the person typed after entering the shared PIN.
    case "bridge": return { ...details, kind: "collaborator", role: "Collaborator", via: "project-key", outside: true };
    case "link": return { ...details, kind: client ? "client" : "collaborator", role: client ? "Client through the share portal" : "Collaborator", via: "share-portal", outside: true };
    default: return unknownSource;
  }
}

/** These are JSON response records. Clean their text at the edge, never mutate the store or use a display name for access. */
export function agentData<T>(value: T): T {
  if (typeof value === "string") return visibleText(value) as T;
  if (Array.isArray(value)) return value.map(agentData) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, agentData(part)])) as T;
  return value;
}

/** Preserve only a known file record's address. Its name, attribution and notes are display text. */
export function agentFile<T extends { path: string }>(file: T): T {
  return { ...agentData(file), path: file.path };
}

export function agentItem<T extends { author?: Actor; changed?: Actor; fromSignoff?: string }>(item: T) {
  return agentData({ ...item, source: projectSource(item.author, !!item.fromSignoff), lastEditor: projectSource(item.changed) });
}

const trust = { owner: 0, crew: 1, collaborator: 2, client: 2, unknown: 3 };
export function leastTrusted(first: ProjectSource, ...others: (ProjectSource | undefined)[]): ProjectSource {
  return others.reduce<ProjectSource>((least, source) => source && trust[source.kind] >= trust[least.kind] ? source : least, first);
}

/** Check revisions can keep old check titles and results. A later editor cannot make that text trusted again. */
export function agentCheck<T extends { author?: Actor; changed?: Actor; priorSource?: ProjectSource }>(item: T) {
  const creator = projectSource(item.author), lastEditor = projectSource(item.changed);
  return agentData({ ...item, creator, lastEditor, source: leastTrusted(creator, item.priorSource, item.changed ? lastEditor : undefined) });
}
