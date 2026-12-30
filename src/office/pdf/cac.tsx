// Signing with a CAC, the browser's part: which cards the paired Macs report (useCacCards), the card as a choice in
// "Sign digitally" (CacChoice), where a signature is while the Mac and the card do their part (CacStatus), and the run
// itself (signWithCac). The card signs on the owner's Mac through the OS Signer (deploy/mac-signer); this page only asks
// the OS server and follows the job, so it works the same from the phone. Demo mode asks nothing and shows no card.
import { useEffect, useState } from "react";
import { CheckCircle2, CreditCard, Loader2, ShieldAlert, Smartphone } from "lucide-react";
import { isDemo } from "../../lib/demo-mode";
import { Unavailable, type SigLook, type SignAt, type Signed } from "./signapi.ts";
import { FINAL, cacApi, cardKey, follow, type CacJob, type CacOffer } from "./cacapi.ts";
import "./cac.css";

const day = (iso: string) => { const d = new Date(iso); return isNaN(+d) ? iso : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }); };
const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "");

/** The honest small print, said once: what Acrobat needs before it calls a CAC signature valid. */
export const CAC_NOTE = "Acrobat shows a CAC signature as valid only on a computer that has the DoD root certificates installed (DoD InstallRoot). Without them it says the signer's identity is unknown, even though nothing is wrong with the signature.";
export const PHONE_NOTE = "You can start this from your phone. The signature waits up to 10 minutes for your Mac and your card, and the Mac asks you there.";

/** The signing cards the paired Macs report, asked again every few seconds while `live` (so a card going into the
 *  reader shows up). Null while loading; [] when there are none, in demo mode, or on an install without CAC signing. */
export function useCacCards(live = true): { cards: CacOffer[] | null; paired: number } {
  const [st, setSt] = useState<{ cards: CacOffer[] | null; paired: number }>({ cards: isDemo() ? [] : null, paired: 0 });
  useEffect(() => {
    if (isDemo()) return;
    let on = true, t: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try { const s = await cacApi.state(); if (on) setSt({ cards: s.cards, paired: s.devices.length }); }
      catch (e) { if (on) setSt((x) => ({ cards: x.cards ?? [], paired: x.paired })); if (e instanceof Unavailable) return; }
      if (on && live) t = setTimeout(load, 4000);
    };
    void load();
    return () => { on = false; clearTimeout(t); };
  }, [live]);
  return st;
}

/** One card as a choice: "Your CAC: <name from the certificate>", which Mac has it, and whether it's in the reader. */
export function CacChoice({ card, on, onPick, disabled }: { card: CacOffer; on: boolean; onPick: () => void; disabled?: boolean }) {
  const where = !card.online ? `${card.deviceName} isn't answering right now` : card.inReader ? "in the reader" : "not in the reader";
  return (
    <button type="button" className={`pdf-cert cac-choice${on ? " on" : ""}${card.alsoOn.length ? " twice" : ""}`} onClick={onPick} disabled={disabled} aria-pressed={on}>
      <CreditCard size={16} />
      <div>
        <b>Your CAC ({card.name}) on {card.deviceName}</b><br /><span className="dim">{where} · good until {day(card.notAfter)}{card.issuer ? ` · issued by ${card.issuer}` : ""}</span>
        {card.alsoOn.length > 0 && <><br /><span className="cac-twice">{twiceNote(card)}</span></>}
      </div>
      <span className={`chip${card.alsoOn.length ? " alert" : card.online && card.inReader ? " signal" : " quiet"}`}>{card.alsoOn.length ? "Check" : card.online && card.inReader ? "Ready" : "Waits"}</span>
    </button>
  );
}
/** The same card reported by more than one paired Mac: any paired Mac can claim a card (its certificate is public). */
export const twiceNote = (c: { alsoOn: string[] }, here = false) => `This card shows up on ${c.alsoOn.length + 1} Macs (also ${c.alsoOn.join(", ")}). Unpair the one you don't know${here ? "" : " in Settings → Signing"}.`;

/** "Your CAC" as a way to sign, in "Sign digitally": the cards the paired Macs report, or how to set one up. */
export function CacPicker({ cards, paired, onPick }: { cards: CacOffer[] | null; paired: number; onPick: (c: CacOffer) => void }) {
  if (!cards) return <p className="dim"><Loader2 size={12} className="spin" /> Looking for your card…</p>;
  if (!cards.length) return (
    <p className="dim pdf-note">{paired
      ? "Your Mac is paired, but it hasn't seen a card yet. Put your CAC in the reader on that Mac; it shows up here in a few seconds."
      : "To sign with your CAC, pair the Mac with the card reader first: Settings → Signing → Pair a Mac. Then put the card in the reader."}</p>
  );
  return <div className="cac-choices">{cards.map((c) => <CacChoice key={cardKey(c)} card={c} on={false} onPick={() => onPick(c)} />)}<p className="dim pdf-note">{PHONE_NOTE}</p></div>;
}

/** Where the signature is, in plain words, with the next step. */
export function CacStatus({ job }: { job: CacJob }) {
  const done = job.state === "signed", bad = job.state === "failed" || job.state === "cancelled" || job.state === "expired";
  const next = job.state === "waiting" && job.why === "helper" ? "Check the Mac is awake and on the network. If the OS Signer isn't set up there yet, see Settings → Signing."
    : job.state === "waiting" && job.why === "card" ? "The Mac asks as soon as the card is in."
    : job.state === "confirm" ? `On the Mac: press Sign, then enter your PIN${job.until ? ` before ${clock(job.until)}` : ""}.`
    : bad ? "Nothing was saved." : "";
  return (
    <div className={`banner pdf-mini cac-status${bad ? " alert" : ""}`} role="status" aria-live="polite">
      {done ? <CheckCircle2 size={14} /> : bad ? <ShieldAlert size={14} /> : job.state === "confirm" ? <Smartphone size={14} /> : <Loader2 size={14} className="spin" />}
      <span><b>{job.message}</b>{next ? ` ${next}` : ""}</span>
    </div>
  );
}

/** Sign `bytes` with `card`: start the job, then follow it, telling `onStatus` each step. Resolves with the new file;
 *  throws with the plain reason when it ends any other way. `stop.stopped` stops following (the job goes on). */
export async function signWithCac(bytes: Uint8Array, at: SignAt, card: CacOffer, doc: string, where: string, onStatus: (j: CacJob) => void, stop = { stopped: false }, look?: SigLook): Promise<Signed> {
  const first = await cacApi.sign(bytes, { ...at, card: card.id, device: card.device, doc, where }, look);
  const end = await follow(first, onStatus, stop);
  if (end.state === "signed" && end.file) return end.file;
  throw Object.assign(new Error(FINAL.includes(end.state) ? end.message : "Stopped following the signature. It may still finish on the Mac."), { cac: end });
}
export const cancelCac = (j: CacJob) => cacApi.cancel(j.id);
