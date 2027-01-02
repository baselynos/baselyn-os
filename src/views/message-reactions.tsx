import { useEffect, useRef, useState } from "react";
import { Plus, SmilePlus } from "lucide-react";
import { IconButton, Popover } from "../components/ui";
import { put } from "../lib/api";
import { isDemo } from "../lib/demo-mode";
import type { ItemView, PersonView } from "../lib/messages";
import { messagesOff, said } from "../lib/messages-data";
import { emojiName, MORE, QUICK } from "../lib/reactions";
import { toast, useStore } from "../lib/store";
import "./message-reactions.css";

const ENOUGH = "Couldn’t add that. Try again in a moment.";

/** A message's two reactions and the way to change the owner's own. What was just picked shows at once, and goes back
 *  to what the OS says if it didn't take. */
export function useReactions(row: ItemView, person: PersonView, after: () => void) {
  const { d } = useStore();
  const [picked, setPicked] = useState<{ emoji: string | null } | null>(null);
  const turn = useRef(0), taken = useRef(false); // (taken: the OS has the pick, so what it says next is the answer)
  const kept = row.reactions?.mine ?? null;
  // the thread caught up: with what was picked, or with what it was changed to since, on the owner's phone
  useEffect(() => { if (taken.current || picked?.emoji === kept) { taken.current = false; setPicked(null); } }, [row]);
  const mine = picked ? picked.emoji : kept;
  const offered = !!person.reacts && person.state === "active" && !person.mismatch && !person.unconfirmed && !row.removed && row.out?.state !== "failed";
  const pick = async (emoji: string) => {
    if (isDemo() || messagesOff()) return toast(d, ENOUGH, true);
    const next = mine === emoji ? null : emoji, n = ++turn.current;
    taken.current = false; setPicked({ emoji: next });
    try { await put(`/os/api/messages/people/${encodeURIComponent(person.id)}/items/${encodeURIComponent(row.id)}/reaction`, { emoji: next }); if (n === turn.current) taken.current = true; after(); }
    catch (e) { if (n === turn.current) { setPicked(null); toast(d, said(e, ENOUGH), true); } }
  };
  return { mine, theirs: row.reactions?.theirs ?? null, offered, pick };
}
type Reactions = ReturnType<typeof useReactions>;

function Picker({ at, close, name, r, align }: { at: HTMLElement; close: () => void; name: string; r: Reactions; align: "start" | "end" }) {
  const [more, setMore] = useState(false);
  const choose = (emoji: string) => { close(); void r.pick(emoji); };
  const one = (emoji: string) => (
    <button key={emoji} type="button" className="mr-pick" aria-label={emojiName(emoji)} title={emojiName(emoji)} aria-pressed={r.mine === emoji} onClick={() => choose(emoji)}>{emoji}</button>
  );
  const own = r.mine && !(QUICK as readonly string[]).includes(r.mine) ? r.mine : null;
  // (a new one when it grows: it finds its place again, where there's room for the grid)
  return <Popover key={String(more)} anchor={at} onClose={close} label={name} width="fit" align={align} prefer="above" focus className={`mr-pop ${more ? "more" : ""}`}>
    <div className="mr-quick" role="group" aria-label="Reactions">
      {QUICK.map(one)}
      {own && one(own)}
      {!more && <IconButton round label="More emojis" icon={<Plus size={18} />} onClick={() => setMore(true)} />}
    </div>
    {more && <div className="mr-more">
      {MORE.map((g) => <section key={g.name} aria-label={g.name}>
        <div className="label mr-name" aria-hidden="true">{g.name}</div>
        <div className="mr-grid">{g.emoji.map(([e]) => one(e))}</div>
      </section>)}
    </div>}
  </Popover>;
}

/** The button beside a message's other actions. */
export function ReactButton({ r, mine }: { r: Reactions; mine: boolean }) {
  const [at, setAt] = useState<HTMLElement | null>(null);
  if (!r.offered) return null;
  return <>
    <IconButton label="React" aria-haspopup="dialog" aria-expanded={!!at} icon={<SmilePlus size={15} />} onClick={(e) => setAt(at ? null : e.currentTarget)} />
    {at && <Picker at={at} close={() => setAt(null)} name="React to this message" r={r} align={mine ? "end" : "start"} />}
  </>;
}

/** What's on a message, over its top corner. Pressed, it opens the same choices: the owner's own is marked, and
 *  pressing it again takes it off. */
export function ReactionBadge({ r, who, mine }: { r: Reactions; who: string; mine: boolean }) {
  const [at, setAt] = useState<HTMLElement | null>(null);
  if (!r.mine && !r.theirs) return null;
  const words = [r.theirs && `${who}: ${emojiName(r.theirs)}`, r.mine && `You: ${emojiName(r.mine)}`].filter(Boolean).join(", ");
  const inside = <>{r.theirs && <span>{r.theirs}</span>}{r.mine && <span className="own">{r.mine}</span>}</>;
  if (!r.offered) return <span className="mr-badge" role="img" aria-label={words} title={words}>{inside}</span>;
  return <>
    <button type="button" className="mr-badge" aria-label={`${words}. Change yours`} title={words} aria-haspopup="dialog" aria-expanded={!!at} onClick={(e) => setAt(at ? null : e.currentTarget)}>{inside}</button>
    {at && <Picker at={at} close={() => setAt(null)} name="React to this message" r={r} align={mine ? "start" : "end"} />}
  </>;
}
