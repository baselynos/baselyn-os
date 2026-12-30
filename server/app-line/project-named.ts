// Apart from shared.ts, which everything small in the phone line uses: this one brings the whole project list with it.
import { isAway, type Project } from "../projects.ts";
import { fail } from "./shared.ts";

/** A project the phone names, as it was found (`found`). One that's only out of reach (its folder's share is away) is said
 *  to be so, never to be gone. */
export const lookupProject = (found: Project | undefined | null, ref: unknown, say: string): Project =>
  found ?? (isAway(ref) ? fail("busy", "That project's folder can't be reached just now. Try again in a moment.") : fail("not-found", say));
