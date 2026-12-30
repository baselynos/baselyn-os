import { useEffect, useRef, useState } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { Maximize2, Minimize2, Plus, SquareTerminal, X } from "lucide-react";
import { api, post, type Session } from "../lib/api";
import { useStore, toast } from "../lib/store";
import { useData } from "../lib/data";
import { newTerminal, takesKeyboard } from "../lib/terminal";
import { Resizer } from "./Resizer";
import { isDemo } from "../lib/demo-mode";
import { DemoHidden } from "../components/DemoHidden";
import { Button, IconButton } from "../components/ui";

const THEME = {
  background: "#15181c", foreground: "#e8e4da", cursor: "#feb019", cursorAccent: "#15181c",
  selectionBackground: "rgba(254,176,25,0.28)",
  black: "#1c2023", red: "#c7392b", green: "#8fa37e", yellow: "#feb019", blue: "#7d9bd1", magenta: "#b48ead", cyan: "#7fb8b8", white: "#e8e4da",
  brightBlack: "#5d6369", brightRed: "#e2675a", brightGreen: "#a9bd97", brightYellow: "#ffc757", brightBlue: "#9db5e0", brightMagenta: "#c9a7c3", brightCyan: "#9fd0d0", brightWhite: "#ffffff",
};

const AGENT_LABEL: Record<string, string> = { claude: "Claude Code", codex: "Codex", shell: "Shell" };

function TermView({ id, visible }: { id: string; visible: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const fit = useRef<FitAddon | null>(null);
  const sock = useRef<WebSocket | null>(null);
  const xterm = useRef<XTerm | null>(null);

  useEffect(() => {
    const term = new XTerm({
      fontFamily: '"IBM Plex Mono", ui-monospace, monospace', fontSize: 13, lineHeight: 1.25, cursorBlink: true,
      theme: THEME, allowProposedApi: true, scrollback: 8000, macOptionIsMeta: true,
    });
    const f = new FitAddon();
    fit.current = f;
    term.loadAddon(f);
    term.loadAddon(new WebLinksAddon());
    term.open(host.current!);
    xterm.current = term;
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/os/pty/${id}`);
    sock.current = ws;
    const sendSize = () => ws.readyState === 1 && ws.send(`\u0000resize:${term.cols}x${term.rows}`);
    ws.onopen = () => { document.fonts.ready.then(() => { try { f.fit(); } catch {} sendSize(); }); };
    ws.onmessage = (e) => term.write(typeof e.data === "string" ? e.data : new Uint8Array(e.data));
    ws.onclose = (e) => term.write(`\r\n\x1b[90m── session ${e.reason === "exited" ? "ended" : "disconnected"} ──\x1b[0m\r\n`);
    const input = term.onData((data) => ws.readyState === 1 && ws.send(data));
    const resize = term.onResize(sendSize);
    const ro = new ResizeObserver(() => { if (host.current?.offsetParent) { try { f.fit(); } catch {} } });
    ro.observe(host.current!);
    return () => { ro.disconnect(); input.dispose(); resize.dispose(); ws.close(); term.dispose(); };
  }, [id]);

  useEffect(() => {
    if (!visible) return;
    requestAnimationFrame(() => {
      try { fit.current?.fit(); } catch {}
      if (takesKeyboard(id)) xterm.current?.focus();
    });
  }, [visible, id]);

  return <div className="term" ref={host} style={{ display: visible ? "block" : "none" }} />;
}

export function BottomPanel() {
  const { s, d } = useStore();
  const { sessions, reloadSessions, config } = useData();
  const active = sessions.find((x) => x.id === s.activeTerm) ?? sessions[0];

  // × ends the session (the server HUPs it, then SIGKILLs after 1.5 s) — no need to exit Claude/Codex first
  const kill = async (id: string) => {
    try { await api(`/os/api/pty/${id}`, { method: "DELETE" }); } catch (e: any) { toast(d, `Couldn't close that terminal: ${e.message}`, true); }
    setTimeout(reloadSessions, 250);
  };

  // demo mode: no PTY is opened or shown (it's a real shell on the VM)
  if (s.demo) return (
    <section className={`bottom ${s.bottomMax ? "max" : ""}`} style={{ ["--bottom-h" as any]: `${s.bottomH}px` }}>
      {!s.bottomMax && <Resizer dir="h" value={s.bottomH} min={140} max={window.innerHeight - 160} invert onChange={(h) => d({ type: "bottom", h })} />}
      <div className="bottom-head"><div className="bottom-actions"><IconButton label="Hide the terminal" title="Hide (⌘J)" icon={<X size={14} />} onClick={() => d({ type: "bottom", open: false, max: false })} /></div></div>
      <div className="term-host"><DemoHidden what="Terminal" why="it's a real shell on the VM" /></div>
    </section>
  );
  return (
    <section className={`bottom ${s.bottomMax ? "max" : ""}`} style={{ ["--bottom-h" as any]: `${s.bottomH}px` }}>
      {!s.bottomMax && <Resizer dir="h" value={s.bottomH} min={140} max={window.innerHeight - 160} invert onChange={(h) => d({ type: "bottom", h })} />}
      <div className="bottom-head">
        {sessions.map((x) => (
          <div key={x.id} className={`term-tab ${active?.id === x.id ? "active" : ""}`} onClick={() => d({ type: "term", id: x.id })} title={x.cwd}>
            <SquareTerminal size={12} />
            {AGENT_LABEL[x.agent] ?? x.agent} <span className="dim">· {x.workspace}</span>
            <button type="button" className="x" onClick={(e) => { e.stopPropagation(); kill(x.id); }} aria-label="End this session" title="End this session"><X size={12} /></button>
          </div>
        ))}
        <div className="bottom-actions">
          <Button kind="ghost" size="sm" icon={<Plus size={12} />} onClick={() => newTerminal(d, reloadSessions, "claude")}>Claude</Button>
          <Button kind="ghost" size="sm" icon={<Plus size={12} />} onClick={() => newTerminal(d, reloadSessions, "codex")}>Codex</Button>
          <Button kind="ghost" size="sm" icon={<Plus size={12} />} onClick={() => newTerminal(d, reloadSessions, "shell")}>Shell</Button>
          <IconButton label={s.bottomMax ? "Make the terminal smaller" : "Make the terminal bigger"} title={s.bottomMax ? "Restore" : "Maximize"} icon={s.bottomMax ? <Minimize2 size={13} /> : <Maximize2 size={13} />} onClick={() => d({ type: "bottom", max: !s.bottomMax })} />
          <IconButton label="Hide the terminal" title="Hide (⌘J)" icon={<X size={14} />} onClick={() => d({ type: "bottom", open: false, max: false })} />
        </div>
      </div>
      <div className="term-host">
        {config && !config.terminals && <div className="term-empty muted">Terminals are disabled on this host.</div>}
        {sessions.map((x) => <TermView key={x.id} id={x.id} visible={active?.id === x.id} />)}
        {!sessions.length && config?.terminals !== false && (
          <div className="term-empty">
            <div style={{ textAlign: "center" }}>
              <div className="label" style={{ marginBottom: 12 }}>No sessions · agents build right here</div>
              <div style={{ display: "flex", gap: 8, justifyContent: "center" }}>
                <button className="btn primary" onClick={() => newTerminal(d, reloadSessions, "claude")}>Launch Claude Code</button>
                <button className="btn" onClick={() => newTerminal(d, reloadSessions, "codex")}>Launch Codex</button>
                <button className="btn ghost" onClick={() => newTerminal(d, reloadSessions, "shell")}>Shell</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
