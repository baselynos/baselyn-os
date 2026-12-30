// Content → Film on the computer: the clips to film, with the pictures that show how and the words to say. They're
// filmed on the phone (Content Studio → Film → Record It); a take shows here once it's in. A clip is an idea tagged
// "film" (src/lib/ideas.ts `clipParts` reads its note).
import { useState } from "react";
import { Archive } from "lucide-react";
import { MediaViewer } from "../../components/MediaViewer";
import { Dialog } from "../../components/Dialog";
import { Button, Chip, EmptyLine, Sec } from "../../components/ui";
import { assetUrl, thumbUrl, type Idea, type Project } from "../../lib/api";
import { ago } from "../../lib/format";
import { clipOrder, clipParts, ROLLS } from "../../lib/ideas";

const filmed = (i: Idea) => i.takes.length > 0 && !i.again;
const stateOf = (i: Idea) => (i.again ? "Film it again" : i.takes.length ? `Filmed · ${i.takes.length} ${i.takes.length === 1 ? "take" : "takes"}` : clipParts(i.note).length ?? "To film");

export function FilmClips({ items, videos, onArchive }: { items: Idea[]; videos: Project[]; onArchive: (i: Idea) => void }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const clips = [...items].sort(clipOrder), left = clips.filter((i) => !filmed(i)), done = clips.filter(filmed), open = clips.find((i) => i.id === openId);
  const grid = (list: Idea[]) => (
    <div className="card-grid">{list.map((i) => (
      <button key={i.id} type="button" className="lc-card film-card" onClick={() => setOpenId(i.id)}>
        <span className="lc-thumb">{i.pictures[0] ? <img src={thumbUrl(i.pictures[0])} alt="" loading="lazy" /> : <span className="lc-ph">No picture yet</span>}</span>
        <span className="lc-body"><span className="list-row-main"><span className="list-row-title">{i.title}</span><span className="list-row-meta">{stateOf(i)}</span></span></span>
      </button>
    ))}</div>
  );
  return (
    <>
      {left.length > 0 && <><Sec label={`To Film · ${left.length}`} help="Film these on your phone: Content Studio, Film, then Record It." />{grid(left)}</>}
      {done.length > 0 && <><Sec label={`Filmed · ${done.length}`} />{grid(done)}</>}
      {!clips.length && <EmptyLine>No clip matches that.</EmptyLine>}
      {open && <Clip clip={open} video={videos.find((v) => v.id === open.videoId)} onClose={() => setOpenId(null)} onArchive={() => { setOpenId(null); onArchive(open); }} />}
    </>
  );
}

function Clip({ clip: i, video, onClose, onArchive }: { clip: Idea; video?: Project; onClose: () => void; onArchive: () => void }) {
  const [big, setBig] = useState<number | null>(null);
  const p = clipParts(i.note);
  const parts: [string, string | undefined][] = [["Say", p.say], ["Do", p.do], ["Your Phone", p.phone], ["Before You Roll", p.before], ["Length", p.length],
    ["Goes In", video ? `${video.title} · ${ROLLS.find((r) => r.id === i.roll)?.label ?? "B-roll"}` : p.goesIn]];
  return (
    <Dialog title={i.title} size="wide" onClose={onClose} footer={<Button kind="ghost" icon={<Archive size={13} />} onClick={onArchive}>Archive</Button>}>
      <div className="film-clip">
        {i.again && <p><Chip tone="alert">Film it again</Chip> {i.again}</p>}
        {i.pictures.length > 0 && <div className="film-pics">{i.pictures.map((path, n) => (
          <button key={path} type="button" className="lc-thumb" aria-label={`Picture ${n + 1} of ${i.pictures.length}`} onClick={() => setBig(n)}><img src={thumbUrl(path, 900)} alt="" /></button>
        ))}</div>}
        {p.about && <p className="film-words">{p.about}</p>}
        {parts.map(([label, words]) => words && <section key={label}><Sec label={label} level={3} /><p className="film-words">{words}</p></section>)}
        {i.takes.length > 0 && <section><Sec label={`Takes · ${i.takes.length}`} level={3} />{[...i.takes].reverse().map((t) => <p key={t.id} className="list-row-meta">{t.name} · {ago(t.at)}</p>)}</section>}
      </div>
      {big !== null && <MediaViewer items={i.pictures.map((path, n) => ({ kind: "image", src: assetUrl(path), name: `${i.title}, picture ${n + 1}` }))} index={big} onIndex={setBig} onClose={() => setBig(null)} />}
    </Dialog>
  );
}
