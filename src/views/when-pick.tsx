// When a job runs, set the way a person says it (New Schedule and Change Time in src/views/schedules.tsx): on these days
// at this time, or every so often. The five-part line Hermes keeps is only for a time those two can't say.
import { Button, Field, Seg } from "../components/ui";
import { DAYS, type When } from "../lib/schedule-day";

const START: Record<When["kind"], When> = { days: { kind: "days", days: [0, 1, 2, 3, 4, 5, 6], time: "09:00" }, every: { kind: "every", n: 2, unit: "h" }, own: { kind: "own", text: "" } };

export function WhenPick({ value, onChange, zone }: { value: When; onChange: (w: When) => void; /** what clock a typed line is read on */ zone?: string | null }) {
  return (
    <div className="when-pick">
      <Seg label="How it repeats" value={value.kind} onChange={(kind) => { if (kind !== value.kind) onChange(START[kind]); }} options={[{ id: "days", label: "On Days" }, { id: "every", label: "Every So Often" }, { id: "own", label: "Other" }]} />
      {value.kind === "days" && <>
        <div className="when-days" role="group" aria-label="Days">
          {DAYS.map((d, n) => { const on = value.days.includes(n); return <Button key={d} pressed={on} onClick={() => onChange({ ...value, days: on ? value.days.filter((x) => x !== n) : [...value.days, n] })}>{d}</Button>; })}
        </div>
        <Field label="Time" hint="In your time zone."><input className="input when-time" type="time" value={value.time} onChange={(e) => onChange({ ...value, time: e.target.value })} /></Field>
      </>}
      {value.kind === "every" && <div className="when-every">
        <Field label="Every"><input className="input" type="number" min={1} max={999} value={value.n || ""} onChange={(e) => onChange({ ...value, n: Math.floor(Number(e.target.value)) })} /></Field>
        <Field label="Counted in"><select className="select" value={value.unit} onChange={(e) => onChange({ ...value, unit: e.target.value as "m" | "h" | "d" })}><option value="m">Minutes</option><option value="h">Hours</option><option value="d">Days</option></select></Field>
      </div>}
      {value.kind === "own" && <Field label="The time as a cron line" hint={`Five parts: minute, hour, day, month, weekday. "0 9 1 * *" is 9:00 AM on the 1st.${zone ? ` Read in ${zone.replace(/_/g, " ")}.` : ""}`}>
        <input className="input" value={value.text} spellCheck={false} placeholder="0 9 1 * *" onChange={(e) => onChange({ kind: "own", text: e.target.value })} />
      </Field>}
    </div>
  );
}
