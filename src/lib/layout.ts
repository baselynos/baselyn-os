// The layout template this page wears (src/lib/layouts.ts): the one the owner picked, for the owner's own sign-in.
// Anyone else signed in (a viewer, a caller, family) has screens of their own and gets the standard layout. Everything
// that looks different between templates asks LOOK, never a template's name.
import { LAYOUT_ID, ME } from "./instance";
import { layoutOf, type Layout } from "./layouts";

export const LOOK: Layout = layoutOf(ME.role === "owner" ? LAYOUT_ID : "standard");
