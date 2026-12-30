// The Finance lock's screens (server/finance-lock.ts) and New invoice / New quote: the Document Studio page itself in a
// frame, with the client dropdown and the Make button in the OS. Making goes through the same routes as ever, so every
// document still gets its number, its PDF and its line in the log. Nothing is ever sent from here.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, FileText, Lock, Search } from "lucide-react";
import { useStore, toast } from "../lib/store";
import { api, post, ApiError } from "../lib/api";
import { FAMILY } from "../lib/instance";
import { Button, Field, LinkButton, Menu, PageHead, Switch } from "../components/ui";
import { Dialog } from "../components/Dialog";

/** Whether a PIN is set and this browser is past it. Checks again every half minute, so an expired unlock shows. */
export function useFinanceLock(rev = 0) {
  const [state, setState] = useState({ ready: false, set: false, unlocked: true });
  useEffect(() => {
    if (FAMILY) return;
    let live = true;
    const check = () => api<{ set: boolean; unlocked: boolean }>("/os/api/finance/lock").then((l) => { if (live) setState({ ready: true, ...l }); }).catch(() => {});
    check();
    const t = setInterval(check, 30_000);
    return () => { live = false; clearInterval(t); };
  }, [rev]);
  return state;
}

// The last time anyone touched the OS, shared by every open tab of it in this browser, so a tab left in the background
// can't lock Finance while he's working in another one.
const ACTIVE = "bwos.fin.active";
const lastActive = () => { try { return +(localStorage.getItem(ACTIVE) ?? 0) || 0; } catch { return 0; } };

/** How long Finance stays open, from the server (15 until he picks). Only asked while it's unlocked. */
export function useLockTime(on: boolean, rev = 0) {
  const [t, setT] = useState<{ minutes: number; choices: number[] }>({ minutes: 15, choices: [5, 15, 30, 60, 120] });
  useEffect(() => { if (on) api<{ minutes: number; choices: number[] }>("/os/api/finance/lock/time").then(setT).catch(() => {}); }, [on, rev]);
  return t;
}

/** While he's using the OS, anywhere in it, Finance stays open: a request a minute tells the server so. After the idle
 *  time with no mouse or keys in any tab, this side locks it too. */
export function useIdleLock(on: boolean, minutes = 15) {
  const { d } = useStore();
  useEffect(() => {
    if (!on) return;
    let last = Date.now(), wrote = 0, told = Date.now();
    const touch = () => { last = Date.now(); if (last - wrote > 5000) { wrote = last; try { localStorage.setItem(ACTIVE, String(last)); } catch { /* private window */ } } };
    touch();
    const events = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"];
    events.forEach((e) => window.addEventListener(e, touch, { passive: true }));
    const t = setInterval(() => {
      const seen = Math.max(last, lastActive());
      if (Date.now() - seen > minutes * 60_000) post("/os/api/finance/lock/lock").then(() => d({ type: "financeRev" })).catch(() => {});
      else if (seen > told) { told = Date.now(); api("/os/api/finance/lock/time").catch(() => {}); }
    }, 30_000);
    return () => { clearInterval(t); events.forEach((e) => window.removeEventListener(e, touch)); };
  }, [on, minutes, d]);
}

/** The lock beside the area's name while Finance is open: lock it now, or pick how long it stays open. */
export function LockMenu({ time }: { time: { minutes: number; choices: number[] } }) {
  const { d } = useStore();
  const label = (m: number) => (m < 60 ? `${m} minutes` : m === 60 ? "1 hour" : `${m / 60} hours`);
  const after = async (m: number) => {
    try { await post("/os/api/finance/lock/time", { minutes: m }); d({ type: "financeRev" }); toast(d, `Finance locks after ${label(m)} of nobody using the OS`); } catch (err: any) { toast(d, err.message, true); }
  };
  return <Menu label="Lock Finance" icon={<Lock size={14} />} align="end" title="Lock Finance" items={[
    { label: "Lock now", onClick: () => { post("/os/api/finance/lock/lock").then(() => d({ type: "financeRev" })).catch((e) => toast(d, e.message, true)); } },
    "sep",
    ...time.choices.map((m) => ({ label: `After ${label(m)}`, on: time.minutes === m, onClick: () => { after(m); } })),
  ]} />;
}

const pinOf = (v: string) => v.replace(/\D/g, "").slice(0, 6);
const PinInput = ({ value, onChange, label, autoFocus, onEnter }: { value: string; onChange: (v: string) => void; label: string; autoFocus?: boolean; onEnter?: () => void }) => (
  <Field label={label} className="pin-field">
    <input className="input mono pin-input" type="password" inputMode="numeric" autoComplete="off" autoFocus={autoFocus} maxLength={6} value={value}
      onChange={(e) => onChange(pinOf(e.target.value))} onKeyDown={(e) => { if (e.key === "Enter") onEnter?.(); }} />
  </Field>
);

/** What a failed unlock says: a wrong PIN in plain words (with the tries left, when the server counts them); anything
 *  else (wait a few minutes, the lock can't be read) is the server's own plain sentence. */
function pinError(e: unknown) {
  if (e instanceof ApiError && e.status === 401) {
    const left = /(\d+) (try|tries) left/.exec(e.message);
    return `That PIN didn't work. Try again.${left ? ` ${left[1]} ${left[2]} left.` : ""}`;
  }
  return e instanceof Error ? e.message : "That didn't work. Try again.";
}

/** Finance behind its PIN: one card in the look of the OS's dialogs (a head, a field, the main button at the right of
 *  its foot), in the page rather than over it, so the side panel's New invoice and New quote still work. */
export function PinGate() {
  const { d } = useStore();
  const [pin, setPin] = useState("");
  const [login, setLogin] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const head = useId();
  const go = async (path: string, body: any) => {
    setBusy(true);
    try { await post(path, body); setError(null); d({ type: "financeRev" }); }
    catch (e) { setPin(""); setError(pinError(e)); }
    setBusy(false);
  };
  const ready = login === null ? pin.length >= 4 : !!login;
  const submit = () => { if (!ready || busy) return; if (login === null) go("/os/api/finance/lock/unlock", { pin }); else go("/os/api/finance/lock/reset", { login }); };
  return (
    <div className="pin-gate">
      <form className="modal pin-card" aria-labelledby={head} onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="modal-head"><Lock size={15} aria-hidden /><span role="heading" aria-level={1} className="modal-title" id={head}>{login === null ? "Finance Is Locked" : "Take the PIN Off"}</span></div>
        <div className="modal-body pin-body">
          {login === null ? <PinInput label="PIN" value={pin} onChange={setPin} autoFocus /> : <>
            <p className="dlg-msg">Your OS login takes the PIN off. You can set a new one after.</p>
            <Field label="OS login">
              <input className="input" type="password" autoComplete="off" autoFocus value={login} onChange={(e) => setLogin(e.target.value)} />
            </Field>
          </>}
          {error && <div className="banner alert" role="alert">{error}</div>}
        </div>
        <div className="modal-foot">
          <Button kind="ghost" onClick={() => { setError(null); setLogin(login === null ? "" : null); }}>{login === null ? "Forgot the PIN" : "Back to the PIN"}</Button>
          <span className="grow" />
          <Button kind="primary" type="submit" disabled={!ready || busy}>{login === null ? "Unlock" : "Take the PIN off"}</Button>
        </div>
      </form>
      {/* (the side panel has these beside the area's name) */}
      <div className="pin-more side-twin">
        <Button kind="ghost" size="sm" onClick={() => d({ type: "financeTab", tab: "new-invoice" })}>New invoice</Button>
        <Button kind="ghost" size="sm" onClick={() => d({ type: "financeTab", tab: "new-quote" })}>New quote</Button>
      </div>
    </div>
  );
}

/** Finance has no PIN: one line that's always on screen, a row in the side panel and, where that panel is closed or
 *  covers the page (a phone), the same line on the page. It opens the window that sets one. */
export function NoPin({ side }: { side?: boolean }) {
  const [open, setOpen] = useState(false);
  return <>
    {side
      ? <button type="button" className="row" title="Anyone who opens this OS can see Finance" onClick={() => setOpen(true)}><span>No PIN set</span><span className="count signal-text">Set one</span></button>
      : <div className="fin-nopin side-twin" title="Anyone who opens this OS can see Finance"><i className="need-dot signal" aria-hidden />No PIN set, so anyone here can see this. <LinkButton onClick={() => setOpen(true)}>Set one</LinkButton></div>}
    {open && <PinSetup onClose={() => setOpen(false)} />}
  </>;
}

function PinSetup({ onClose }: { onClose: () => void }) {
  const { d } = useStore();
  const [pin, setPin] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<string | null>(null);
  const ready = pin.length >= 4 && !!again;
  const save = async () => {
    if (!ready) return;
    if (pin !== again) return setError("Those two don't match.");
    try { await post("/os/api/finance/lock/set", { pin }); toast(d, "PIN set. Finance locks after 15 minutes of nobody using the OS. The lock beside its name changes that."); onClose(); d({ type: "financeRev" }); }
    catch (e: any) { setError(e.message); }
  };
  return (
    <Dialog title="Set a Finance PIN" onClose={onClose} bodyClassName="pin-setup"
      footer={<><Button kind="ghost" onClick={onClose}>Cancel</Button><Button kind="primary" disabled={!ready} onClick={save}>Set PIN</Button></>}>
      <p className="dlg-msg">Finance stays shut until it's typed, so nobody sees it while you show your OS.</p>
      <div className="pin-setup-row">
        <PinInput label="4 to 6 digits" value={pin} onChange={setPin} />
        <PinInput label="Again" value={again} onChange={setAgain} onEnter={save} />
      </div>
      {error && <div className="banner alert" role="alert">{error}</div>}
    </Dialog>
  );
}

type Client = { name: string; company: string; email: string; phone: string; address: string; detail: string; lastItems: any[] };

export function Studio({ kind }: { kind: "invoice" | "quote" }) {
  const { d } = useStore();
  const frame = useRef<HTMLIFrameElement>(null);
  const [clients, setClients] = useState<Client[]>([]);
  const [query, setQuery] = useState("");
  const [list, setList] = useState(false);
  const [picked, setPicked] = useState<Client | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [broken, setBroken] = useState<string | null>(null);
  const [made, setMade] = useState<string | null>(null);
  const [square, setSquare] = useState(false);
  const [card, setCard] = useState(true);
  const [pasted, setPasted] = useState("");
  const Word = kind === "invoice" ? "invoice" : "quote";
  const src = `/os/api/finance/studio?kind=${kind}`;
  const loadClients = useCallback(() => api<Client[]>("/os/api/finance/clients").then(setClients).catch(() => {}), []);
  useEffect(() => {
    loadClients(); setPicked(null); setQuery(""); setMade(null); setBroken(null);
    api<{ on: boolean; why?: string; square?: boolean }>("/os/api/finance/studio?check=1").then((r) => { setSquare(!!r.square); if (!r.on) setBroken(r.why ?? "The Document Studio isn't on this OS."); }).catch(() => {});
  }, [kind, loadClients]);
  const send = (m: any) => frame.current?.contentWindow?.postMessage(m, location.origin);
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (q ? clients.filter((c) => `${c.name} ${c.company} ${c.email} ${c.phone}`.toLowerCase().includes(q)) : clients).slice(0, 10);
  }, [clients, query]);
  const choose = (c: Client) => {
    setPicked(c); setQuery(c.name); setList(false); setEditing(false);
    send({ type: "fill", patch: { client: c.name, clientDetail: c.detail } });
  };
  const paper = () => new Promise<any>((resolve, reject) => {
    const t = setTimeout(() => { window.removeEventListener("message", on); reject(new Error("The Studio didn't answer. Reload this page.")); }, 4000);
    const on = (e: MessageEvent) => {
      if (e.origin !== location.origin || e.data?.type !== "studio-state") return;
      clearTimeout(t); window.removeEventListener("message", on); resolve(e.data.doc);
    };
    window.addEventListener("message", on);
    send({ type: "get" });
  });
  const make = async () => {
    setBusy(true); setMade(null);
    try {
      const doc = await paper();
      const items = (doc.items ?? []).filter((i: any) => String(i.desc ?? "").trim() || Number(i.rate));
      const base = { client: doc.client, clientDetail: doc.clientDetail, date: doc.date, qr: doc.showQr, items };
      const row = await post<any>(kind === "invoice" ? "/os/api/finance/invoices/make" : "/os/api/finance/quotes",
        kind === "invoice" ? { ...base, due: doc.due, terms: doc.terms, notes: doc.notes, taxRate: doc.taxRate, ...(square ? { card } : { payUrl: pasted }) } : { ...base, valid: doc.valid, scope: doc.scope });
      const number = row.invoice_number ?? row.quote_number;
      for (const w of row.warnings ?? []) toast(d, w, true);
      setMade(number);
      toast(d, `${number} made and logged. Nothing was sent.`);
      setPicked(null); setQuery(""); setPasted("");
      d({ type: "financeRev" });
      if (frame.current) frame.current.src = src; // a fresh page shows the next number
      try { localStorage.removeItem(`bw-os-new-${kind}`); } catch { /* private window */ }
      loadClients();
    } catch (e: any) { toast(d, e.message, true); }
    setBusy(false);
  };
  const title = kind === "invoice" ? "New Invoice" : "New Quote";
  if (broken) return <><PageHead title={title} /><div className="banner alert">{broken}</div></>;
  return (
    <div className="studio-wrap">
      <PageHead title={title} help="It gets its number, its PDF and its place in the list here. Nothing is sent."
        chips={made ? <span className="fin-state"><Check size={12} aria-hidden />{made} made</span> : undefined}
        actions={<Button kind="primary" disabled={busy} onClick={make} icon={<FileText size={13} />}>{busy ? "Making it…" : `Make ${Word}`}</Button>} />
      <div className="studio-bar">
        <div className="studio-pick">
          <Search size={13} className="studio-pick-icon" />
          <input className="input" role="combobox" aria-expanded={list} aria-label="Find a client" placeholder="Find a client, or type a new one below" value={query}
            onFocus={() => setList(true)} onBlur={() => setTimeout(() => setList(false), 150)}
            onChange={(e) => { setQuery(e.target.value); setList(true); setPicked(null); }} />
          {list && matches.length > 0 && (
            <div className="studio-list" role="listbox">
              {matches.map((c) => (
                <button key={c.name} role="option" aria-selected={picked?.name === c.name} onMouseDown={(e) => { e.preventDefault(); choose(c); }}>
                  <b>{c.name}</b>{c.detail && <span>{c.detail}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
        {picked && <Button onClick={() => setEditing(!editing)}>{picked.detail ? "Edit details" : "Add details"}</Button>}
        {picked && picked.lastItems.length > 0 && <Button onClick={() => send({ type: "fill", patch: { items: picked.lastItems } })}>Use last job's lines</Button>}
        {kind === "invoice" && (square
          ? <label className="studio-card"><Switch checked={card} onChange={setCard} label="Add a Pay by card link" /> Add a Pay by card link</label>
          : <input className="input studio-card-link" aria-label="Square payment link" placeholder="Pay by card: paste Square link" value={pasted} onChange={(e) => setPasted(e.target.value)} />)}
      </div>
      {editing && picked && <ClientForm client={picked} onClose={() => setEditing(false)} onSaved={(c) => { setEditing(false); loadClients(); choose(c); }} />}
      <iframe ref={frame} className="studio-frame" title={`New ${Word}`} src={src} />
    </div>
  );
}

function ClientForm({ client, onClose, onSaved }: { client: Client; onClose: () => void; onSaved: (c: Client) => void }) {
  const { d } = useStore();
  const [f, setF] = useState({ company: client.company, address: client.address, phone: client.phone, email: client.email });
  const save = async () => {
    try {
      await post("/os/api/finance/clients", { name: client.name, ...f });
      onSaved({ ...client, ...f, detail: [f.company, f.address, f.phone, f.email].filter(Boolean).join(" · ") });
    } catch (e: any) { toast(d, e.message, true); }
  };
  return (
    <div className="studio-client">
      {([["company", "Company"], ["address", "Address"], ["phone", "Phone"], ["email", "Email"]] as const).map(([k, label]) => (
        <Field key={k} label={label} className="studio-client-field">
          <input className="input" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>
      ))}
      <div className="studio-client-acts">
        <Button kind="ghost" onClick={onClose}>Cancel</Button>
        <Button onClick={save} icon={<Check size={12} />}>Save</Button>
      </div>
    </div>
  );
}
