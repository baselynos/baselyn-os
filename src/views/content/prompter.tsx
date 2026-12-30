// Full-screen scrolling prompter for the teleprompter text. Works on any screen, including one behind the
// Elgato Prompter's glass (mirror it with M if your setup needs it). Space plays/pauses, ↑↓ speed, +/− text size,
// Home back to the top, Esc closes. Speed, size and mirror are remembered per browser.
import { useEffect, useRef, useState } from "react";
import { FlipHorizontal2, Minus, Pause, Play, Plus, X } from "lucide-react";
import { Button, IconButton } from "../../components/ui";

const load = (k: string, d: number) => { try { const v = Number(localStorage.getItem(`bwos.prompter.${k}`)); return Number.isFinite(v) && v > 0 ? v : d; } catch { return d; } };
const keep = (k: string, v: number | boolean) => { try { localStorage.setItem(`bwos.prompter.${k}`, String(Number(v))); } catch {} };

export function Prompter({ text, onClose }: { text: string; onClose: () => void }) {
  const [speed, setSpeed] = useState(() => load("speed", 45));   // pixels per second
  const [size, setSize] = useState(() => load("size", 54));      // px
  const [mirror, setMirror] = useState(() => load("mirror", 0) === 1);
  const [playing, setPlaying] = useState(false);
  const [idle, setIdle] = useState(false);
  const shell = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pos = useRef(0);

  useEffect(() => { shell.current?.requestFullscreen?.().catch(() => {}); return () => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); }; }, []);
  useEffect(() => keep("speed", speed), [speed]);
  useEffect(() => keep("size", size), [size]);
  useEffect(() => keep("mirror", mirror), [mirror]);

  useEffect(() => {
    if (!playing) return;
    let last = performance.now(), raf = 0;
    const el = scroller.current!;
    pos.current = el.scrollTop;
    const step = (t: number) => {
      pos.current += (speed * (t - last)) / 1000;
      last = t;
      el.scrollTop = pos.current;
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 1) { setPlaying(false); return; }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed]);

  // controls fade while it's rolling
  useEffect(() => {
    if (!playing) { setIdle(false); return; }
    let t = setTimeout(() => setIdle(true), 2000);
    const wake = () => { setIdle(false); clearTimeout(t); t = setTimeout(() => setIdle(true), 2000); };
    window.addEventListener("mousemove", wake);
    return () => { clearTimeout(t); window.removeEventListener("mousemove", wake); };
  }, [playing]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key === " ") { e.preventDefault(); setPlaying((p) => !p); }
      else if (e.key === "ArrowUp") { e.preventDefault(); setSpeed((s) => Math.min(300, s + 5)); }
      else if (e.key === "ArrowDown") { e.preventDefault(); setSpeed((s) => Math.max(5, s - 5)); }
      else if (e.key === "+" || e.key === "=") setSize((s) => Math.min(140, s + 4));
      else if (e.key === "-") setSize((s) => Math.max(24, s - 4));
      else if (e.key.toLowerCase() === "m") setMirror((m) => !m);
      else if (e.key === "Home") { scroller.current!.scrollTop = 0; pos.current = 0; }
      else if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [onClose]);

  return (
    <div className={`prompter-shell ${idle ? "idle" : ""}`} ref={shell}>
      <div className="prompter-guide" />
      <div className="prompter-scroll" ref={scroller} style={{ transform: mirror ? "scaleX(-1)" : undefined }} onWheel={() => { pos.current = scroller.current!.scrollTop; }}>
        <div className="prompter-text" style={{ fontSize: size }}>{text}</div>
      </div>
      <div className="prompter-bar">
        <Button kind="primary" icon={playing ? <Pause size={14} /> : <Play size={14} />} onClick={() => setPlaying(!playing)}>{playing ? "Pause" : "Roll"}</Button>
        <span className="mono">speed {speed}</span>
        <IconButton label="Slower" title="Slower (↓)" icon={<Minus size={14} />} onClick={() => setSpeed((s) => Math.max(5, s - 5))} />
        <IconButton label="Faster" title="Faster (↑)" icon={<Plus size={14} />} onClick={() => setSpeed((s) => Math.min(300, s + 5))} />
        <span className="mono">size {size}</span>
        <IconButton label="Smaller text" title="Smaller (−)" icon={<Minus size={14} />} onClick={() => setSize((s) => Math.max(24, s - 4))} />
        <IconButton label="Bigger text" title="Bigger (+)" icon={<Plus size={14} />} onClick={() => setSize((s) => Math.min(140, s + 4))} />
        <IconButton label="Mirror" title="Mirror (M)" pressed={mirror} icon={<FlipHorizontal2 size={15} />} onClick={() => setMirror(!mirror)} />
        <span className="dim small">Space roll/pause · ↑↓ speed · +/− size · M mirror · Esc close</span>
        <div className="grow" />
        <IconButton label="Close the prompter" title="Close (Esc)" icon={<X size={16} />} onClick={onClose} />
      </div>
    </div>
  );
}
