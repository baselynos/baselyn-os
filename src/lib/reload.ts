// Reload, from a button that offers it: straight away when nothing typed would be lost, else after saying so and putting
// the plain words on the clipboard (never a password or a secret: lib/unsent.ts; the notice says they're left out). The page never reloads by itself.
import { confirmBox } from "../components/Dialog";
import { copyText } from "../components/ui";
import { noteTyping, unsent } from "./unsent";

if (typeof document !== "undefined") document.addEventListener("input", noteTyping, { capture: true, passive: true });

export async function reload() {
  const { words, more } = unsent();
  if (words.length) {
    const yes = await confirmBox({
      title: "Keep what you typed?", body: "You have words in a box that aren't sent or saved. They're copied first, so you can paste them back." + (more ? " Another box you typed in isn't copied, because it may hold something private. Note it down first." : ""),
      yes: "Copy and reload", no: "Not yet",
    });
    if (!yes) return;
    if (!(await copyText(words.join("\n\n")))) {
      if (!(await confirmBox({ title: "They couldn't be copied", body: "Copy them yourself first, or they'll be gone after the reload.", yes: "Reload anyway", no: "Go back", danger: true }))) return;
    }
  } else if (more && !(await confirmBox({
    title: "Something you typed isn't saved", body: "It isn't copied for you, because it may be private, like a password. It's gone after the reload.",
    yes: "Reload anyway", no: "Not yet",
  }))) return;
  location.reload();
}
