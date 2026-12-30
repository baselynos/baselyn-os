// When the sign-in ends (signed out here or in another tab, or the server says so to any request) nothing of the OS stays
// on screen: the page is covered at once and goes to the front door, "/", where the server decides (the sign-in, or the OS
// of whoever is signed in now). Typed drafts are kept as they are for any reload (lib/drafts.ts).
// Covered, not taken down: a document with unsaved changes may ask first, and staying loses nothing. When the same person
// signs in again in another tab, the page is there again.
import { INSTANCE } from "./instance.ts";

let cover: HTMLElement | null = null;
/** `say`: false when it's only being looked into (the browser brought back a page from before). */
export function leave(say = true, to: () => void = () => location.assign("/")): void {
  if (cover || typeof document === "undefined" || !document.body) return;
  cover = document.createElement("div");
  cover.className = "signed-out";
  if (say) {
    cover.setAttribute("role", "status");
    cover.append("You're signed out.", Object.assign(document.createElement("a"), { className: "btn primary", href: "/", textContent: "Sign in" }));
  }
  document.documentElement.classList.add("is-signed-out");
  document.body.append(cover);
  document.title = INSTANCE.product;
  to();
}
/** The same person signed in again in another tab: the page they stayed on is there again. */
export function backIn(): void {
  if (!cover) return;
  cover.remove();
  cover = null;
  document.documentElement.classList.remove("is-signed-out");
}
