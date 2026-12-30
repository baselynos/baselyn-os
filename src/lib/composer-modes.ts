export type ComposerMode = "queue" | "steer" | "interrupt";
export const COMPOSER_MODE_KEY = "bwos.comms.enterMode";
export const COMPOSER_MODES: readonly ComposerMode[] = ["queue", "steer", "interrupt"];
export function readComposerMode(storage?: Pick<Storage, "getItem">): ComposerMode {
  try {
    const value = (storage ?? (typeof window === "undefined" ? undefined : window.localStorage))?.getItem(COMPOSER_MODE_KEY);
    return COMPOSER_MODES.includes(value as ComposerMode) ? value as ComposerMode : "queue";
  } catch { return "queue"; }
}
/** A known remote turn must not be redirected by accidentally starting a new one.
 * Queue uses the gateway's ordinary serialized session-admission path. */
export function canSubmitMode(mode: ComposerMode, localRun: boolean, remoteBusy: boolean, loading: boolean): boolean {
  return !loading && (localRun || !remoteBusy || mode === "queue");
}
