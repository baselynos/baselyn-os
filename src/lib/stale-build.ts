// A window left open across a deploy still asks for the old build's files, and most of them are gone: every push renames
// them (0feab89 removed 177 of the 229 scripts 298efa2 had). Editors and previews load the first time they're opened, so
// that's when it fails. (Since 2026-12-26 the server keeps them for a week, server/ui-files.ts; this is for longer ago.) Each browser words the error its own way; Vite's is for a stylesheet that goes with a script.
const STALE = /failed to fetch dynamically imported module|importing a module script failed|error loading dynamically imported module|unable to preload css/i;

export const staleBuild = (err: unknown) => STALE.test(err instanceof Error ? err.message : String(err));
