// Settings → Signing: the Macs that can sign PDFs with the owner's CAC (the OS Signer, deploy/mac-signer). Pair a Mac with
// a one-time code (shown here once, good for 10 minutes; the installer on the Mac trades it for that Mac's own secret),
// see each Mac and the cards it reports, and unpair one. The owner's only: agents can't reach these routes, and demo mode
// shows nothing real.
import { useCallback, useEffect, useState } from "react";
import { Copy } from "lucide-react";
import { useStore, toast } from "../lib/store";
import { ago } from "../lib/format";
import { STOCK } from "../lib/instance";
import { DemoHidden } from "../components/DemoHidden";
import { copyText } from "../components/ui";
import { cacApi, type CacState } from "../office/pdf/cacapi";
import { Unavailable } from "../office/pdf/signapi";
import { CAC_NOTE, twiceNote } from "../office/pdf/cac";
import "./settings-cac.css";
import { confirmBox } from "../components/Dialog";
import { Button, EmptyLine, Loading } from "../components/ui";
import { fmtWhen } from "../lib/when";
import { Row, RowGroup } from "./settings-row";

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

export function CacSettings() {
  const { s, d } = useStore();
  const [st, setSt] = useState<CacState | null>(null), [err, setErr] = useState<string | null>(null);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null), [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { const x = await cacApi.state(); setSt(x); setErr(null); if (!x.pairing) setCode(null); }
    catch (e: any) { setErr(e instanceof Unavailable ? "Signing with a CAC isn't on this install." : e.message); }
  }, []);
  useEffect(() => { // every few seconds: a Mac pairing with the code, coming online, a card going in
    if (s.demo) return;
    void load();
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [load, s.demo]);

  if (s.demo) return <DemoHidden what="Signing" why="paired Macs and cards are real" />;
  if (err && !st) return <div className="banner alert">{err}</div>;
  if (!st) return <Loading label="Checking…" />;

  const server = location.origin, folder = STOCK ? "~/Projects/bruce-works-os/deploy/mac-signer" : "deploy/mac-signer";
  const command = code ? `cd ${folder} && ./install.sh --server ${server} --code ${code.code}` : "";
  const pair = async () => { setBusy(true); try { setCode(await cacApi.pair()); await load(); } catch (e: any) { toast(d, e.message, true); } finally { setBusy(false); } };
  const stop = async () => { try { await cacApi.stopPairing(); setCode(null); await load(); } catch (e: any) { toast(d, e.message, true); } };
  const copy = async () => { const ok = await copyText(command); toast(d, ok ? "Copied. Paste it into Terminal on the Mac with the card reader." : "Couldn't copy. Select the command and copy it.", !ok); };
  const unpair = async (id: string, name: string) => {
    if (!(await confirmBox({ title: `Unpair ${name}?`, body: "It stops signing for this OS at once. PDFs it already signed stay signed. To use it again, pair it again.", yes: "Unpair", danger: true }))) return;
    try { await cacApi.unpair(id); toast(d, `${name} is unpaired.`); await load(); } catch (e: any) { toast(d, e.message, true); }
  };

  return (
    <div className="set-stack cac-set">
      {st.devices.some((m) => m.cards.some((c) => c.alsoOn.length)) && <div className="banner alert">The same card shows up on more than one Mac. A card's certificate isn't secret, so a Mac you don't know could claim it. Unpair any Mac you don't recognise; when you sign, pick the Mac your card is really in.</div>}
      <RowGroup title="Your Macs" help={<>Sign PDFs with your CAC. The card stays in a reader on your Mac, and the OS Signer there signs for the OS: you confirm on the Mac, and macOS asks for your PIN. {CAC_NOTE}</>}>
        <p className="set-say">The PIN and the card's keys never come here.</p>
        <Row label="Pair a Mac" hint="You get a one-time code and the command to run on the Mac. The code works once, for 10 minutes. Pair each Mac once.">
          {code ? <Button kind="ghost" onClick={() => void stop()}>Cancel the code</Button> : <Button onClick={() => void pair()} disabled={busy}>Pair a Mac</Button>}
        </Row>
        {code && <div className="set-block">
          <div className="cac-code" aria-label="Pairing code">{code.code}</div>
          <div className="set-hint">Good until {new Date(code.expiresAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}. On the Mac with the card reader, open Terminal and run:</div>
          <div className="set-copy"><code className="code">{command}</code><Button onClick={() => void copy()} icon={<Copy size={14} />}>Copy</Button></div>
          <div className="set-hint">It builds the OS Signer, pairs it, and starts it at every login. The Mac shows up below when it's done. The steps and a test plan are in deploy/mac-signer/README.md.</div>
        </div>}
        {!st.devices.length && !code && <EmptyLine>No Mac paired yet.</EmptyLine>}
        {st.devices.map((m) => (
          <div key={m.id} className="cac-mac">
            <Row label={<><span className={m.online ? "need-dot" : "dot offline"} aria-hidden /> {m.name}</>} hint={`Paired ${fmtWhen(m.createdAt)}`}
              state={<>{m.online ? "Online" : `Not answering · last seen ${m.lastSeenAt ? ago(m.lastSeenAt) : "never"}. If this Mac is awake and on the network, the OS Signer isn't running: its log is ~/Library/Logs/OS Signer.log.`}{m.cards.length === 0 && <><br />No card seen yet. Put the CAC in the reader.</>}</>}>
              <Button kind="ghost" onClick={() => void unpair(m.id, m.name)}>Unpair</Button>
            </Row>
            {m.cards.map((c) => (
              <Row key={c.id} className="cac-card" label={c.name}
                state={<>{c.signing ? `Good until ${day(c.notAfter)}` : c.why}{c.alsoOn.length > 0 && <span className="set-err"><br />{twiceNote(c, true)}</span>}</>}
                hint={c.signing ? `Signing certificate · ${c.kind === "ec" ? "elliptic curve" : "RSA"} · issued by ${c.issuer || "an unnamed authority"}${c.chain ? ` (its chain is on this Mac, ${c.chain} certificate${c.chain > 1 ? "s" : ""})` : ""}` : undefined}>
                <span className="set-mark">{!c.signing ? "Not for signing" : c.inReader ? "In the reader" : "Not in the reader"}</span>
              </Row>
            ))}
          </div>
        ))}
      </RowGroup>
    </div>
  );
}
