// A model choice travels through the OS as one string: "<model id>" or "<model id>@<effort>" (e.g.
// "claude-opus-5-5@high", "gpt-6-astra@xhigh"), so every view and route that already passes `model` carries the effort
// level too. Only server/models.ts pickModel() makes these, from the lists the helpers really offer, so what reaches a
// command-line flag here has always been checked. No imports: codex.ts and models.ts both use it.

export function splitModel(value: string): { id: string; effort: string } {
  const at = value.lastIndexOf("@");
  return at > 0 ? { id: value.slice(0, at), effort: value.slice(at + 1) } : { id: value, effort: "" };
}

/** Codex CLI flags: the model (if one was picked) and the reasoning effort (the pick's, else this job's default). */
export function codexArgs(picked: string, fallbackEffort: string): string[] {
  const { id, effort } = splitModel(picked);
  return ["-c", `model_reasoning_effort="${effort || fallbackEffort}"`, ...(id ? ["-m", id] : [])];
}

/** Claude Code CLI flags: --model and --effort, each only when picked (otherwise Claude Code's own defaults). */
export function claudeArgs(picked: string): string[] {
  const { id, effort } = splitModel(picked);
  return [...(id ? ["--model", id] : []), ...(effort ? ["--effort", effort] : [])];
}

/** How a result records what answered: "gpt-6-astra · high", or just the model when no effort was picked. */
export function modelLabel(picked: string, actual = ""): string {
  const { id, effort } = splitModel(picked);
  const name = actual || id;
  return effort && name ? `${name} · ${effort}` : name;
}
