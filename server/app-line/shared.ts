import type { LineError } from "./protocol/messages.ts";

export { readJson, writePrivate } from "../private-json.ts";

export class LineFailure extends Error {
  readonly kind: LineError["kind"];
  constructor(kind: LineError["kind"], say: string) {
    super(say);
    this.kind = kind;
  }
}

export function fail(kind: LineError["kind"], say: string): never {
  throw new LineFailure(kind, say);
}

export const lookup = <T>(value: T | undefined | null, say = "That item is no longer available."): T =>
  value ?? fail("not-found", say);
export const requireOn = (on: unknown, say = "This is turned off on your OS.") => {
  if (!on) fail("off", say);
};

export function errorOf(error: unknown): LineError {
  if (error instanceof LineFailure) return { kind: error.kind, say: error.message };
  const code = (error as { code?: unknown; status?: unknown } | null)?.code ?? (error as { status?: unknown } | null)?.status;
  if (code === "ENOSPC") return { kind: "too-big", say: "There isn't enough space on your OS for this file." };
  if (code === 404) return { kind: "not-found", say: "That item is no longer available." };
  if (code === 409) return { kind: "busy", say: "This changed since you opened it. Try again." };
  if (code === 413) return { kind: "too-big", say: "That is too large to send." };
  return { kind: "failed", say: "That didn't work. Try again." };
}

export function words(value: unknown, limit: number, say: string) {
  if (typeof value !== "string" || !value.trim() || value.length > limit || value.includes("\0")) fail("failed", say);
  return value.trim();
}

export const flag = (value: unknown) => {
  if (typeof value !== "boolean") fail("failed", "Choose whether this is done.");
  return value;
};

export function iso(value: unknown, fallback = "1970-01-01T00:00:00.000Z") {
  const time = typeof value === "number" ? (Math.abs(value) < 1e11 ? value * 1000 : value)
    : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(time) && Math.abs(time) <= 8.64e15 ? new Date(time).toISOString() : fallback;
}

export function pageOffset(value: unknown) {
  if (value === undefined) return 0;
  if (typeof value !== "string" || !/^\d{1,8}$/.test(value)) fail("failed", "This page is out of date. Start from the first page.");
  return Number(value);
}

/** A deadline on the process's own timers (so tests can move the clock), cleared with `done` once the work ends. */
export function timeLimit(ms: number, say = "This took too long.") {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException(say, "TimeoutError")), ms);
  timer.unref?.();
  return { signal: controller.signal, done: () => clearTimeout(timer) };
}
