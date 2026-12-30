// Family → Kitchen: what its routes answer when something goes wrong, on the owner's OS (server/kitchen.ts) and on a
// family copy (server/kitchen-copy.ts) alike.
import { KitchenError } from "../src/lib/kitchen.ts";

/** What a Kitchen route answers for anything that went wrong: Kitchen's own refusals as they are, a request that
 *  isn't JSON as not something Kitchen does, anything else in fixed plain words (its kind to the journal). Both OSes'
 *  Kitchen routes use it (kitchen-copy.ts too). */
export function publicError(e: unknown): { code: number; error: string } {
  if (e instanceof KitchenError) return { code: e.code, error: e.message };
  if (e instanceof SyntaxError) return { code: 400, error: "That isn't something Kitchen does." };
  if ((e as Error)?.message === "body too large") return { code: 413, error: "That's too much for one change." };
  console.error(`kitchen: a change failed unexpectedly (${(e as Error)?.name ?? "error"})`);
  return { code: 500, error: "Kitchen couldn't do that just now. Try again in a moment." };
}
