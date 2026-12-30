// Settings → Crew and AI → Voice → Names to Spell Right: the owner's own list (server/spoken-names.ts). What's added or
// taken off counts from the next thing said, here and on every phone on this OS. How a name is SAID is another list, this
// device's own (settings-names.tsx).
import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { Button, IconButton } from "../components/ui";
import { api, patch } from "../lib/api";
import { plainError } from "../lib/plain-error";
import { toast, useStore } from "../lib/store";
import { RowGroup } from "./settings-row";

type Names = { names: string[] };
const NAMES = "/os/api/voice/names";

export function SpelledNames() {
  const { s, d } = useStore();
  const [names, setNames] = useState<string[] | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    api<Names>(NAMES).then((r) => { if (live) { setNames(r.names); setError(""); } }, (e) => { if (live) setError(plainError(e, "Couldn’t load your names. Try again.")); });
    return () => { live = false; };
  }, [s.demo]);

  async function change(body: { add: string } | { remove: string }) {
    if (s.demo) return void toast(d, "These are made-up names. Turn off Demo Mode to change yours.", true);
    setBusy(true);
    try {
      setNames((await patch<Names>(NAMES, body)).names);
      // (what was typed meanwhile stays)
      if ("add" in body) setTyped((now) => (now === body.add ? "" : now));
    } catch (e) { toast(d, plainError(e, "Couldn’t save that name. Try again."), true); }
    finally { setBusy(false); }
  }
  const add = () => { if (!busy && typed.trim()) void change({ add: typed }); };

  return (
    <RowGroup title="Names to Spell Right" help="People, places and products. Your crew’s names are already known. A new one counts from the next thing you say, and on your next call.">
      <div className="spelled">
        <form className="spelled-add" onSubmit={(e) => { e.preventDefault(); add(); }}>
          <input className="input" aria-label="A name to spell right" placeholder="Add a name" value={typed} maxLength={400} autoComplete="off" autoCapitalize="words" spellCheck={false}
            disabled={names === null} onChange={(e) => setTyped(e.target.value)} />
          <Button type="submit" disabled={busy || !typed.trim()} icon={<Plus size={14} />}>Add</Button>
        </form>
        {error ? <p className="set-hint" role="alert">{error}</p>
          : names === null ? <p className="set-hint">Loading…</p>
          : !names.length ? <p className="set-hint">No names yet.</p>
          : <ul className="spelled-list" aria-label="Names to spell right">
            {names.map((name) => <li key={name} className="chip"><span title={name}>{name}</span>
              <IconButton label={`Take ${name} off`} disabled={busy} onClick={() => void change({ remove: name })} icon={<X size={13} />} /></li>)}
          </ul>}
      </div>
    </RowGroup>
  );
}
