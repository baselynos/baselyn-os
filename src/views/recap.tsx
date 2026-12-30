// Crew → Year Recap (server/recap.ts, docs/RECAP.md): the owner's year with the crew, one moving screen at a time, and a
// picture or a video of it to share. Everything on it is drawn here, on this device, from numbers alone
// (src/lib/recap/): the player, the small pictures beside it, and what gets shared are the same scenes.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, RotateCcw, Share2 } from "lucide-react";
import displayFont from "../lib/recap/FunnelDisplay.woff2?url";
import sansFont from "../lib/recap/FunnelSans.woff2?url";
import { Dialog } from "../components/Dialog";
import { Button, Empty, Loading, Menu, PageHead, Seg, Switch } from "../components/ui";
import { usePoll } from "../lib/data";
import { drawFilm, drawPicture, drawScene, filmOf, lasts, markOf, pictureSize, shared, STILL, type Cut } from "../lib/recap/film";
import { canFilm, fileName, film, loadFonts, picture } from "../lib/recap/make";
import { H, SCREEN, W } from "../lib/recap/pen";
import { play, type Player } from "../lib/recap/player";
import { scenesFor } from "../lib/recap/scenes";
import type { Recap, RecapAnswer } from "../lib/recap/types";
import { toast, useStore } from "../lib/store";
import "./recap.css";

const HELP = "Your year with your agents, counted on this OS: how much you talked, what they did, and a title you earned. It never shows what was said. Hold a screen to stop it.";
const useFonts = () => { const [ready, set] = useState(false); useEffect(() => { void loadFonts(displayFont, sansFont).then(() => set(true)); }, []); return ready; };

export function RecapMain() {
  const [year, setYear] = useState<number | null>(null);
  const { data, error, reload } = usePoll<RecapAnswer>(`/os/api/recap${year ? `?year=${year}` : ""}`, 60_000);
  const counting = data?.counting ?? null, waiting = !data?.recap && counting !== null;
  // while the first count runs, look often enough for the bar to move
  useEffect(() => { if (!waiting) return; const t = setInterval(() => void reload(), 2000); return () => clearInterval(t); }, [waiting, reload]);
  const fonts = useFonts(), r = data?.recap ?? null;
  // a newer count of the same year doesn't start the show over: it's there the next time it's opened
  const [shown, setShown] = useState<Recap | null>(null);
  useEffect(() => { if (r && (!shown || shown.year !== r.year)) setShown(r); }, [r, shown]);
  return (
    <div className="page wide recap">
      <PageHead title="Year Recap" help={HELP} actions={(data?.years.length ?? 0) > 1 && shown ? <Menu label="Year" text={String(shown.year)} caret items={data!.years.map((y) => ({ label: String(y), onClick: () => setYear(y) }))} /> : undefined} />
      {shown && fonts ? <Show r={shown} key={shown.year} />
        : error && !data ? <div className="banner alert">{error}<Button size="sm" onClick={() => void reload()}>Try again</Button></div>
        : waiting ? <div className="recap-count"><p>Counting your year. The first time takes a few minutes, and you can leave this page.</p><progress max={1} value={counting ?? 0} aria-label="Counting your year" /></div>
        : data && !r ? <Empty title="Not Much to Look Back On Yet">Your recap starts once you've sent your agents a dozen messages.</Empty>
        : <Loading />}
      {data?.note && <p className="recap-note">{data.note}</p>}
    </div>
  );
}

function Show({ r }: { r: Recap }) {
  const scenes = useMemo(() => scenesFor(r), [r]), stage = useRef<HTMLDivElement>(null), player = useRef<Player | null>(null);
  const [at, setAt] = useState(0), [sharing, setSharing] = useState(false);
  useEffect(() => {
    const p = player.current = play(stage.current!, scenes, { onScene: setAt });
    return () => { p.end(); player.current = null; };
  }, [scenes]);
  useEffect(() => { player.current?.hold(sharing); }, [sharing]);
  return (
    <div className="recap-show">
      <div className="recap-stage" ref={stage} role="group" aria-label={`Your ${r.year} recap`} tabIndex={0} />
      <div className="recap-side">
        <div className="recap-acts">
          <Button kind="primary" icon={<Share2 size={15} />} onClick={() => setSharing(true)}>Share</Button>
          <Button icon={<RotateCcw size={15} />} onClick={() => player.current?.replay()}>Play Again</Button>
        </div>
        <Strip r={r} ids={scenes.map((s) => s.id)} on={scenes[at]?.id} label="Go to a screen" pick={(id) => player.current?.go(scenes.findIndex((s) => s.id === id))} />
      </div>
      {sharing && <ShareRecap r={r} here={scenes[at]?.id ?? "card"} onClose={() => setSharing(false)} />}
    </div>
  );
}

/** Every screen, small, as it looks when it has settled. */
function Strip({ r, ids, on, label, pick }: { r: Recap; ids: string[]; on?: string; label: string; pick: (id: string) => void }) {
  return (
    <div className="recap-strip" role="group" aria-label={label}>
      {ids.map((id) => <Small key={id} r={r} id={id} on={id === on} pick={pick} />)}
    </div>
  );
}
function Small({ r, id, on, pick }: { r: Recap; id: string; on: boolean; pick: (id: string) => void }) {
  const ref = useRef<HTMLCanvasElement>(null), scene = useMemo(() => scenesFor(r).find((s) => s.id === id)!, [r, id]);
  useEffect(() => {
    const c = ref.current!, x = c.getContext("2d")!, k = Math.min(2, devicePixelRatio || 1) * 0.28;
    c.width = Math.round(W * k); c.height = Math.round(H * k);
    x.setTransform(k, 0, 0, k, 0, 0); drawScene(x, scene, STILL, SCREEN);
  }, [scene]);
  return <button type="button" className={on ? "on" : undefined} aria-current={on || undefined} aria-label={scene.words} onClick={() => pick(id)}><canvas ref={ref} aria-hidden /></button>;
}

type What = "picture" | "video";
function ShareRecap({ r, here, onClose }: { r: Recap; here: string; onClose: () => void }) {
  const { d } = useStore();
  const [what, setWhat] = useState<What>("picture"), [cut, setCut] = useState<Cut>("short"), [money, setMoney] = useState(false);
  const pictures = useMemo(() => shared(r, money).map((s) => s.id).sort((a, b) => Number(b === "card") - Number(a === "card")), [r, money]);
  const [id, setId] = useState(() => (shared(r, false).some((s) => s.id === here) ? here : "card"));
  const [way, setWay] = useState<number | null>(null), [ready, setReady] = useState<File | null>(null), [films, setFilms] = useState<"fast" | "slow" | null | undefined>(undefined);
  const stop = useRef<AbortController | null>(null), shots = useMemo(() => filmOf(r, cut, money), [r, cut, money]), chosen = pictures.includes(id) ? id : "card";
  useEffect(() => { void canFilm().then(setFilms); return () => stop.current?.abort(); }, []);
  useEffect(() => { setReady(null); }, [shots]);
  const phone = matchMedia("(pointer: coarse)").matches;

  const hand = useCallback(async (file: File) => {
    if (phone && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; } catch (e: any) { if (e?.name === "AbortError") return; }
    }
    const a = document.createElement("a"), url = URL.createObjectURL(file);
    a.href = url; a.download = file.name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    toast(d, `“${file.name}” is in your downloads`);
  }, [phone, d]);
  const sharePicture = async () => {
    try { const b = await picture(r, chosen); await hand(new File([b], fileName(r, chosen === "card" ? "Recap" : "Recap Screen", b.type), { type: b.type })); }
    catch (e: any) { toast(d, e?.message ?? "The picture couldn't be made", true); }
  };
  const makeVideo = async () => {
    const c = stop.current = new AbortController();
    setWay(0);
    try { const b = await film(shots, markOf(r), { onWay: setWay, signal: c.signal }); if (c.signal.aborted) return; setReady(new File([b], fileName(r, "Recap", b.type), { type: b.type })); }
    catch (e: any) { if (e?.name !== "AbortError") toast(d, "The video didn't work out. Try once more, or share the picture.", true); }
    finally { stop.current = null; setWay(null); }
  };
  const giving = phone ? "Share" : "Download", icon = phone ? <Share2 size={15} /> : <Download size={15} />;
  const making = way !== null;
  return (
    <Dialog title="Share Your Recap" size="wide" className="recap-share" onClose={onClose} busy={making}
      footer={making ? <Button onClick={() => stop.current?.abort()}>Stop</Button>
        : what === "picture" ? <Button kind="primary" icon={icon} onClick={() => void sharePicture()}>{giving} Picture</Button>
        : ready ? <Button kind="primary" icon={icon} onClick={() => void hand(ready)}>{giving} Video</Button>
        : <Button kind="primary" disabled={!films} onClick={() => void makeVideo()}>Make Video</Button>}>
      <div className="recap-share-body">
        {what === "picture" ? <Picture r={r} id={chosen} /> : <Film key={cut} r={r} shots={shots} hold={making} />}
        <div className="recap-share-pick">
          <Seg<What> label="What to share" value={what} onChange={(v) => { if (!making) setWhat(v); }} options={[{ id: "picture", label: "Picture" }, { id: "video", label: "Video" }]} />
          {what === "picture" ? <Strip r={r} ids={pictures} on={chosen} label="Which picture" pick={setId} /> : <>
            <Seg<Cut> label="How long" value={cut} disabled={making} onChange={setCut} options={[{ id: "short", label: `${Math.round(lasts(filmOf(r, "short", money)))} Seconds` }, { id: "all", label: "Every Screen" }]} />
            <p>{films === null ? "This browser can't make a video. Try Chrome or Safari, or share a picture." : "Sized for Reels, Stories and texts. It has no sound, so you can add a song when you post it."}</p>
            {making && <progress max={1} value={way} aria-label="Making the video" />}
            {making && films === "slow" && <p>This takes as long as the video does. Keep this page open.</p>}
            {ready && <p role="status">Your video is ready.</p>}
          </>}
          {r.money && <div className="recap-money"><span>Show What the AI Would Cost</span><Switch label="Show what the AI would cost" checked={money} disabled={making} onChange={setMoney} /></div>}
        </div>
      </div>
    </Dialog>
  );
}
function Picture({ r, id }: { r: Recap; id: string }) {
  const ref = useRef<HTMLCanvasElement>(null), { w, h } = pictureSize(id);
  useEffect(() => { const c = ref.current!, x = c.getContext("2d")!; c.width = w * 2; c.height = h * 2; x.setTransform(2, 0, 0, 2, 0, 0); drawPicture(x, r, id); }, [r, id, w, h]);
  return <div className="recap-look"><canvas ref={ref} role="img" aria-label={scenesFor(r).find((s) => s.id === id)?.words} style={{ aspectRatio: `${w} / ${h}` }} /></div>;
}
function Film({ r, shots, hold }: { r: Recap; shots: ReturnType<typeof filmOf>; hold: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null), held = useRef(hold);
  held.current = hold;
  useEffect(() => {
    const c = ref.current!, x = c.getContext("2d")!, long = lasts(shots), still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    c.width = W * 1.5; c.height = H * 1.5; x.setTransform(1.5, 0, 0, 1.5, 0, 0);
    if (still) { drawFilm(x, shots, long, markOf(r)); return; }
    let frame = 0, t = 0, was = performance.now();
    const tick = (now: number) => { if (!held.current) t += Math.min(0.1, (now - was) / 1000); was = now; drawFilm(x, shots, t % (long + 0.8), markOf(r)); frame = requestAnimationFrame(tick); };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [r, shots]);
  return <div className="recap-look"><canvas ref={ref} role="img" aria-label="The video, playing" style={{ aspectRatio: `${W} / ${H}` }} /></div>;
}
