// The bar over a message box when what's about to go looks like a key (src/lib/secret-shape.ts). Nothing has been sent or
// saved: the words are still in the box, and only a press here decides.
import { useRef, type ReactNode } from "react";
import { KeyRound } from "lucide-react";
import { Button } from "./ui";
import { toast, type useStore } from "../lib/store";
import { keyIn, keyWarning, keyWarningTwice } from "../lib/secret-shape";

export function KeyGuard({ what, hint, children, onSend, onCancel }: { what: string; hint?: string; children?: ReactNode; onSend: () => void; onCancel: () => void }) {
  return (
    <div className="banner key-guard" role="alert">
      <KeyRound size={15} aria-hidden />
      <span>{keyWarning(what)}{hint ? ` ${hint}` : ""}</span>
      <span className="grow" />
      {children}
      <Button size="sm" kind="ghost" onClick={onSend}>Send anyway</Button>
      <Button size="sm" kind="ghost" onClick={onCancel}>Cancel</Button>
    </div>
  );
}
/** For Rooms, Channels, the forms in Messages and an answer to an agent: true stops the send and says why, once for the
 *  same words going to the same place (`to`). */
export function useKeyStop(d: ReturnType<typeof useStore>["d"]) {
  const warned = useRef("");
  return (text: string, to = "") => {
    const what = keyIn(text), key = `${to}\n${text}`;
    if (!what || warned.current === key) { warned.current = ""; return false; }
    warned.current = key;
    toast(d, keyWarningTwice(what), true);
    return true;
  };
}
