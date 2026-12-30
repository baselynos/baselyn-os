import { albumStop, albumUpload, CHECK_ALBUM, needsSignIn, OWNER_SIGN_IN } from "../lib/messages-album-browser";
import { CHECK_AGAIN, CHECKING_SEND, DONT_SEND, refusalSentence, isSendRefusal, mediaSendSentence, MessageSendProblem } from "../lib/message-send";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { onViewClick, viewable } from "./chat-media";
import { Button, Chip, IconButton } from "../components/ui";
import { Check, CirclePlay, Download, ExternalLink, FolderKanban, Image, Music2, Palette, Paperclip, Puzzle, Send, Users, X } from "lucide-react";
import { DEMO_BLOCKED } from "../lib/demo-mode";
import { useFeatureRev } from "../lib/data";
import { api, post } from "../lib/api";
import { useStore, toast } from "../lib/store";
import { messagesOff, reloadMessages, said, useMessages } from "../lib/messages-data";
import { caption, mediaTypes, namedFile, selectionIssue, readMessageFile, saveName } from "../lib/message-files";
import { Album } from "./message-album";
import { attachmentsOf, type Attachment } from "../lib/messages";
import type { Choice, ItemView, MessageShare, PersonView } from "../lib/messages";
import { useKeyStop } from "../components/KeyGuard";
import "./comms.css"; // the tray reuses Crew's attachment chip
import "./message-shares.css";

const root = "/os/api/messages";
const enc = encodeURIComponent;

const label = { project: "Project", song: "Song", file: "File", skin: "Skin", addon: "Add-on", plugin: "Plugin" };
const icon = { project: FolderKanban, song: Music2, file: Paperclip, skin: Palette, addon: Puzzle, plugin: Puzzle };
const identity = (p: PersonView) => p.handle ? `${p.name} · @${p.handle}` : p.name;
const readable = (size: number) => size >= 1048576 ? (size / 1048576).toFixed(1) + " MB" : Math.ceil(size / 1024) + " KB";
const canShare = (p: PersonView) => p.state === "active" && !p.mismatch && !p.unconfirmed;

// An original coastal print, drawn locally. The project's name sets the light and the sun's position.
export function ProjectCover({ title }: { title: string }) {
  const key = useId();
  const seed = [...title].reduce((n, c) => (31 * n + c.charCodeAt(0)) >>> 0, 0);
  const sun = 260 + seed % 89;
  const sky = ["#6354a5", "#31537b", "#56396a", "#14717c"][seed % 4];
  return <svg className="ms-print" aria-hidden preserveAspectRatio="xMidYMid slice" viewBox="0 0 460 148">
    <defs>
      <linearGradient id={key} x2="0" y2="1">
        <stop stopColor={sky} /><stop offset=".64" stopColor="#ff9d72" /><stop offset="1" stopColor="#ffe7a2" />
      </linearGradient>
    </defs>
    <rect width="460" height="148" fill={`url(#${key})`} />
    <circle cx={sun} cy="77" r="51" fill="#fff1af" />
    <path fill="#ffeab7" opacity=".62" d="M18 43h90l-31 2H18zm169 20h70l-19 2h-66zm151-33h92l-27 2h-94zM88 50h66l-23 2H74z" />
    <path fill="#b96164" d="M0 78l55-19 46 15 31-5 63 19 33-4 52 15 180-22v71H0z" />
    <path fill="#654064" d="M0 43l32 6 61 39 60-5 42 22 90 3 61-14 39-31 33-1 42-20v106H0z" />
    <path fill="#f8b580" d="M0 105h460v43H0z" />
    <path fill="#fff2ba" d={`M${sun-38} 106h76l-59 3h45l-47 4 51 1-75 4 14-4h-20l40-4z`} />
    <path fill="#343357" d="M0 57l54 9 54 32 101 17-95 6 85 8 69 19H0zM460 65l-53 16-51 30-35 6 139 1z" />
    <path fill="#171e39" d="M0 97l69 11 33 14 66 10 31 16H0zM460 91l-44 15-40 15-87 11-48 16h219z" />
    {[12,32,49,66,85,405,425,446].map((x, i) => <path key={x} fill="#171e39" transform={`translate(${x} ${119 + i % 3 * 6}) scale(${.52 + ((seed + i * 19) % 45) / 100})`} d="M-2 0v-12h-16l11-18h-7l11-18h-6l9-24 9 24H3l11 18H7l11 18H2V0z" />)}
    <path fill="none" stroke="#343357" strokeWidth="2" d="M181 32q6 0 10 5 3-6 10-7m11 13q4 0 7 4 4-5 9-5m-70-20q4 0 7 3 3-4 7-5" />
  </svg>;
}

function Access({ share }: { share: MessageShare }) {
  return <div className="ms-access">
    <Users size={15} />
    <span>{share.role === "collaborator" ? <><b>Collaborator</b> · Read this project and its AI handoff. Add links, work on tasks, log decisions, comment and send build checks.</> :
      <><b>Viewer</b> · Read this project and its AI handoff.</>}</span>
  </div>;
}

type Action = "join" | "decline" | "revoke";
function ProjectActions({ share, path, mine, p, after }: { share: MessageShare; path: string; mine: boolean; p: PersonView; after: () => void }) {
  const [confirm, setConfirm] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const act = async (action: Action) => {
    setBusy(true); setError("");
    try { await post(path + "/project", { action }); setConfirm(null); after(); }
    catch (e) { setError(said(e, "Couldn't update this invitation. Try again.")); }
    finally { setBusy(false); }
  };
  if (share.state === "revoked") return <b>Access revoked</b>;
  if (share.state === "declined") return <b>Invitation declined</b>;
  if (!mine && share.state === "joined") return <b><Check size={14} /> Joined · Available in Projects</b>;
  if (!mine && !canShare(p)) return <span>Check this connection before joining.</span>;
  return <>
    {confirm ? <>
      {confirm === "join" && <><Access share={share} /><span>Neither person gets control of the other’s agents.</span></>}
      <b>{confirm === "join" ? `Connect your OS to ${share.origin || p.name} for this project?` : confirm === "decline" ? "Decline this invitation?" : `End ${p.name}’s access through this invitation?`}</b>
      <div className="ms-actions">
        <Button kind="ghost" disabled={busy} onClick={() => { setConfirm(null); setError(""); }}>Cancel</Button>
        <Button kind={confirm === "revoke" ? "danger" : "primary"} disabled={busy} onClick={() => void act(confirm)}>{confirm === "join" ? "Join project" : confirm === "decline" ? "Decline invitation" : "Revoke access"}</Button>
      </div>
    </> : mine ? <div className="ms-actions"><b>{share.state === "joined" ? "Joined" : "Invited"}</b><Button size="sm" disabled={busy} onClick={() => setConfirm("revoke")}>Revoke</Button></div> :
      <div className="ms-actions">
        <Button kind="ghost" disabled={busy} onClick={() => setConfirm("decline")}>Decline</Button>
        <Button kind="primary" disabled={busy} onClick={() => setConfirm("join")}><Users size={16} /> Collaborate</Button>
      </div>}
    {error && <span role="alert">{error}</span>}
  </>;
}

function Media({ path, share, file }: { path: string; share: MessageShare; file?: Attachment }) {
  const [url, setUrl] = useState("");
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  const source = useRef("");
  useLayoutEffect(() => () => {
    pending.current?.abort();
    if (source.current) URL.revokeObjectURL(source.current);
  }, []);
  const load = async () => {
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setError(""); setProgress("Loading…");
    try {
      const blob = await readMessageFile(path, file ?? share, signal, setProgress);
      if (!signal.aborted) setUrl(source.current = URL.createObjectURL(blob));
    } catch { if (!signal.aborted) setError("Couldn't load this file."); }
    finally { setProgress(""); }
  };
  const kind = share.mime?.split("/")[0];
  const gif = share.mime === "image/gif";
  const failed = () => setError("This browser can’t play the file. Save it to open in another app.");
  return <>
    {url ? <>
      {kind === "audio" && <audio controls autoPlay src={url} onError={failed} />}
      {kind === "video" && <video controls playsInline autoPlay src={url} onError={failed} {...viewable(url, share.title, "video")} />}
      {kind === "image" && <a className="ms-view" href={url} aria-label={`View ${share.title}`} {...viewable(url, share.title)} onClick={e => onViewClick(e, true)}><img src={url} alt={share.title} /></a>}
      <a className="btn sm ms-save" href={url} download={saveName(share.title, share.mime ?? "")}><Download size={14} /> Save file</a>
    </> : <Button size={file ? "sm" : "md"} disabled={!!progress} onClick={() => void load()}>
      {!file && (kind === "image" ? <Image size={16} /> : <CirclePlay size={16} />)}
      {progress || (gif ? "View GIF" : kind === "image" ? "View photo" : kind === "video" || kind === "audio" ? "Play here" : "Load file")}
    </Button>}
    {error && <span role="alert">{error}</span>}
  </>;
}

export function SharedItem({ it, p, after, previews }: { previews: boolean; it: ItemView; p: PersonView; after: () => void }) {
  const share = it.share;
  if (!share) return null;
  const path = root + "/people/" + enc(p.id) + "/items/" + enc(it.id);
  const mine = it.dir === "out";
  const Icon = icon[share.kind];
  const project = share.kind === "project";
  const media = share.kind === "song" || share.kind === "file";
  const warned = !!(p.mismatch || p.unconfirmed || p.state === "keyChanged");
  const files = attachmentsOf(it);
  if (share.kind === "file" && (files.length > 1 || files[0]?.mime.startsWith("image/"))) {
    return <Album key={String(warned)} files={files} path={path} note={share.note} previews={previews && !warned}
      warned={warned} player={file => <Media path={path} file={file} share={{ kind: "file", title: file.name, detail: "", mime: file.mime }} />} />;
  }
  return <article className={project ? "ms-card ms-project" : "ms-card"}>
    {project && <ProjectCover title={share.title} />}
    <div className="ms-body">
      <span className="ms-source"><Icon size={15} /> {label[share.kind]} · {mine ? "You shared with" : "From"} {identity(p)}</span>
      {share.mime?.startsWith("audio/") && <div className="ms-vinyl" aria-hidden><Music2 size={24} />{Array.from({ length: 42 }, (_, i) => <i key={i} style={{ height: 7 + Math.round(34 * Math.abs(Math.sin(i * 11 + share.title.length) * Math.cos(i / 4))) }} />)}</div>}
      <strong>{share.title}</strong>
      {!project && share.detail && <span>{share.detail}</span>}
      {!project && share.note && <span className="ms-note">{share.note}</span>}
      {project && <>
        <details className="ms-details">
          <summary>{share.role === "collaborator" ? "Collaborator" : "Viewer"} · Project Details{share.note ? " & Note" : ""}</summary>
          {share.note && <span className="ms-note">{share.note}</span>}
          {share.detail && <span>{share.detail}</span>}
          {share.origin && <span>Hosted at <b>{share.origin}</b></span>}
          <Access share={share} />
        </details>
        <ProjectActions key={share.state} share={share} p={p} path={path} mine={mine} after={after} />
      </>}
      {media && <>{!!share.size && <span>{readable(share.size)}</span>}{!warned && <Media path={path} share={share} />}</>}
      {!project && !media && share.url && /^https:\/\//i.test(share.url) && <><span>{share.url}</span><a className="btn" href={share.url} target="_blank" rel="noreferrer noopener"><ExternalLink size={14} /> View {label[share.kind].toLowerCase()}</a></>}
    </div>
  </article>;
}

export const uploadProblem = (e: unknown) => needsSignIn(e) ? OWNER_SIGN_IN : mediaSendSentence(e);

export async function uploadFile(path: string, file: File, note: string, progress: (text: string) => void, signal: AbortSignal) {
  if (!file.name.trim() || file.name.trim().length > 180) throw new MessageSendProblem("file-name");
  let upload: string | undefined;
  for (let offset = 0; offset < file.size; offset += 96000) {
    if (signal.aborted) throw new MessageSendProblem("upload-interrupted");
    const bytes = new Uint8Array(await file.slice(offset, offset + 96000).arrayBuffer().catch(() => { throw new MessageSendProblem("file-read"); }));
    let raw = "";
    for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
    const json = { name: file.name, mime: file.type, size: file.size, note, upload, offset, data: btoa(raw), sendResult: true };
    if (signal.aborted) throw new MessageSendProblem("upload-interrupted");
    const final = offset + bytes.length === file.size;
    try {
      const r = await api<{ upload: string; offset: number; id?: string; status?: unknown; reason?: unknown }>(path + "/upload", { method: "POST", json, signal });
      if (r.status === "refused" && isSendRefusal(r.reason)) throw new MessageSendProblem(r.reason);
      if (r.offset !== offset + bytes.length || !r.upload || (upload && r.upload !== upload) || (final && !r.id)) throw new Error();
      upload = r.upload;
    } catch (error) {
      if (error instanceof MessageSendProblem || needsSignIn(error) || final) throw error;
      throw new MessageSendProblem("upload-interrupted");
    }
    progress(Math.floor((offset + bytes.length) / file.size * 100) + "%");
  }
}

function Pick({ file, index, count, remove, disabled }: {
  file: File; index: number; count: number; remove: () => void; disabled: boolean;
}) {
  const picture = file.type.startsWith("image/");
  const [url, set] = useState("");
  useEffect(() => {
    if (!picture || selectionIssue([file], "", true)) { set(""); return; }
    const src = URL.createObjectURL(file);
    set(src);
    return () => URL.revokeObjectURL(src);
  }, [file, picture]);
  const kind = picture ? "Picture" : "File";
  const label = `${kind} ${index + 1} of ${count}`;
  return <Chip className="composer-file ms-tray-item" title={file.name}>
    {url ? <img alt={label} src={url} onError={() => set("")} /> : <Paperclip size={12} aria-hidden />}
    <span className="ellipsis">{!url && <span className="sr-only">{label} · </span>}<bdi>{file.name}</bdi></span>
    <IconButton className="composer-file-x" label={`Remove ${kind.toLowerCase()} ${index + 1}`} icon={<X size={11} />} disabled={disabled} onClick={remove} />
  </Chip>;
}

type ComposerProps = { p?: PersonView; project?: string; projectRef?: string; close: () => void; sent: (item?: ItemView) => void; refresh?: () => void };
export function ShareComposer({ p, project, projectRef, close, sent, refresh }: ComposerProps) {
  const { s, d } = useStore();
  const keyStop = useKeyStop(d);
  const { data } = useMessages();
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [category, setCategory] = useState<MessageShare["kind"]>(project ? "project" : "file");
  const [choiceId, setChoice] = useState("");
  const job = useRef<ReturnType<typeof albumUpload> | null>(null);
  const [held, hold] = useState<"unfinished" | "uncertain" | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const abandon = () => {
    job.current?.release();
    job.current = null;
  };
  const select = (next: File[]) => {
    if (next.length > 5) return setError(refusalSentence(albums ? "album-limit" : "single-only"));
    abandon();
    setError("");
    setFiles(next.map(namedFile));
  };
  const [pluginTitle, setPluginTitle] = useState("");
  const [pluginUrl, setPluginUrl] = useState("");
  const [personId, setPerson] = useState("");
  const [role, setRole] = useState<"viewer" | "collaborator">("viewer");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  // The list of projects, songs and the rest did not load. It comes when it comes, so it is kept apart: it never stands
  // over what is said about a picked file, which needs no list.
  const [listError, setListError] = useState("");
  const [busy, setBusy] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    api<{ items: Choice[] }>(root + "/choices", { signal: ac.signal }).then((r) => setChoices(r.items), (e) => {
      if (!ac.signal.aborted) { setChoices([]); setListError(said(e, "Couldn't load items to share.")); }
    });
    return () => {
      ac.abort();
      // Only a refused, editable job is abandoned here. An active or held
      // operation follows the usual leave-chat / reload expiry rule.
      if (pending.current) pending.current.abort();
      else abandon();
    };
  }, []);
  const people = data?.people.filter(canShare) ?? [];
  const who = p ?? people.find((x) => x.id === personId);
  const items = choices?.filter((x) => x.kind === category);
  const item = items?.find((x) => project ? x.projectId === project && (!projectRef || x.id === projectRef) : x.id === choiceId);
  const media = category === "file";
  const plugin = category === "plugin" && !item;
  const cleanNote = caption(note);
  const albums = who?.albums === true;
  const preview = plugin ? (pluginTitle.trim() && pluginUrl.trim() ? { title: pluginTitle.trim(), detail: pluginUrl.trim() } : undefined) : item;
  const picked = media ? files.length > 0 : !!preview;
  const issue = plugin && (pluginTitle.length > 180 || pluginUrl.length > 2048 || (pluginUrl && !/^https:\/\/[^\s/?#@]+(?:\/[^\s?#]*)?$/i.test(pluginUrl))) ?
    "Use a name up to 180 characters and a public HTTPS address without extra parameters." :
    media ? selectionIssue(files, cleanNote, albums) :
    note.length > 2000 ? "Keep your note under 2,001 characters." : "";
  const locked = !!busy || !!held;
  const unavailable = s.demo ? DEMO_BLOCKED : who?.handle && data?.network?.mode === "local"
    ? "Choose Private or Public in Messages to use the relay." : "";
  const available = !!who && canShare(who) && !unavailable;
  const problem = error || issue || (media ? unavailable : listError);
  const blocked = locked || !who || !canShare(who) || !picked || !!issue || (media && !available);
  const stop = useRef<ReturnType<typeof albumStop>>(undefined);
  useLayoutEffect(() => { stop.current = albumStop(who, !!unavailable); }, [who, unavailable]);
  const runAlbum = async (action: "send" | "check" | "resume" = "send") => {
    if (!who || busy || messagesOff() || s.demo || (action !== "send" && !job.current)) return;
    const upload = job.current ??= albumUpload(root + "/people/" + enc(who.id), files, cleanNote);
    const ac = pending.current = new AbortController();
    setError("");
    setBusy(upload.cancelling || action === "check" ? CHECKING_SEND : `Sending 1 of ${files.length}`);
    const result = await upload.run(ac.signal, setBusy, () => messagesOff() ? "destination" : stop.current, action);
    if (ac.signal.aborted) return;
    setBusy("");
    hold(null);
    if (result.status === "accepted") {
      job.current = null;
      sent(result.item);
    } else if (result.status === "cancelled") {
      job.current = null;
      setFiles([]);
      setNote("");
      close();
    } else if (result.status === "refused") {
      // Retry an unfinished slot through begin. A refusal after finish is a
      // saved result and the OS has already let the upload go, so a corrected
      // send needs a new operation and no cancel. Only a permanent refusal
      // before finish still holds room to give back.
      pending.current = null;
      if (upload.cancelling || upload.finishing) job.current = null;
      else if (["single-only", "file-type", "file-name", "file-read"].includes(result.reason)) abandon();
      setError(refusalSentence(result.reason));
    } else {
      hold(result.status === "access" ? "uncertain" : result.status);
      setError(result.status === "access" ? OWNER_SIGN_IN : result.status === "unfinished" ? "This send didn’t finish." : CHECK_ALBUM);
      refresh?.();
    }
  };
  const cancel = () => {
    job.current?.cancel();
    if (busy) setBusy(CHECKING_SEND);
    else void runAlbum();
  };
  const send = async () => {
    if (!who || blocked || messagesOff()) return;
    if (keyStop([note, plugin ? `${pluginTitle}\n${pluginUrl}` : ""].join("\n"),
      JSON.stringify([who.id, category, choiceId, role, files.map((f) => [f.name, f.size, f.lastModified])]))) return;
    if (media && files.length > 1) return runAlbum();
    const path = root + "/people/" + enc(who.id);
    const ac = new AbortController();
    pending.current = ac;
    setError(""); setBusy("Sending…");
    try {
      if (media) await uploadFile(path, files[0], cleanNote, setBusy, ac.signal);
      else if (plugin) await post(path + "/share", { kind: "plugin", id: "link", title: pluginTitle.trim(), url: pluginUrl.trim(), note });
      else if (item) await post(path + "/share", { kind: item.kind, id: item.id, note, ...(item.kind === "project" && { role }) });
      else return;
      reloadMessages(0);
      toast(d, `Shared with ${who.name}.`);
      if (!ac.signal.aborted) sent();
    } catch (e) { setError(media ? uploadProblem(e) : said(e, "Couldn't share this item. Try again.")); }
    finally { setBusy(""); }
  };
  return <div className={project ? "ms-inline" : "composer-box msg-form"} role="group" aria-label="Share in Messages">
    <div className="msg-form-head"><Send size={14} /><b>Share in Messages</b><span className="grow" />
      <IconButton label="Close sharing" disabled={locked} onClick={close} icon={<X size={16} />} />
    </div>
    <div className="msg-form-body">
      {project ? people.length ? <label className="field">Send to
        <select className="select" value={personId} disabled={locked} onChange={(e) => setPerson(e.target.value)}>
          <option value="">Choose a conversation</option>{people.map((x) => <option key={x.id} value={x.id}>{identity(x)}</option>)}
        </select>
      </label> : <span>{data ? "Connect with someone in Messages first." : "Loading conversations…"}</span> :
        <div className="ms-pick">
          <select aria-label="Type of item" className="select" disabled={locked} value={category} onChange={(e) => { setCategory(e.target.value as MessageShare["kind"]); setChoice(""); select([]); }}>
            <option value="file">Photo, video or audio</option>
            {(["project", "song", "skin", "addon", "plugin"] as const).map((k) => <option key={k} value={k}>{label[k]}</option>)}
          </select>
          {media ? <>
            <input hidden ref={picker} type="file" multiple accept={mediaTypes} aria-label="Choose media up to 24 MB" disabled={locked} onChange={e => {
              const picked = Array.from(e.target.files ?? []);
              e.target.value = "";
              if (!picked.length) return;
              const keep = albums ? files : [];
              select([...keep, ...picked]);
            }} />
            <Button disabled={locked || (albums && files.length === 5)} icon={<Paperclip size={14} />} onClick={() => picker.current?.click()}>
              {!albums ? "Choose file" : files.length ? "Add files" : "Choose files"}
            </Button>
          </> :
            category === "plugin" && !items?.length ? null : <select aria-label="Choose an item" className="select" disabled={locked || !items?.length} value={choiceId} onChange={(e) => setChoice(e.target.value)}>
              <option value="">{!items ? "Loading…" : items.length ? "Choose an item" : "Nothing available"}</option>
              {items?.map((x) => <option key={x.id} value={x.id}>{x.title} · {x.detail}</option>)}
            </select>}
        </div>}
      {plugin && <>
        <input className="input" aria-label="Plugin name" placeholder="Plugin name" disabled={locked} value={pluginTitle} onChange={(e) => setPluginTitle(e.target.value)} />
        <input className="input" type="url" aria-label="Plugin link" placeholder="https://…" disabled={locked} value={pluginUrl} onChange={(e) => setPluginUrl(e.target.value)} />
        <span>Send a link for review. Nothing installs automatically.</span>
      </>}
      {project && choices && !item && <span>This project isn’t available to share. Reopen the project and check its sharing settings.</span>}
      {picked && <>
        {media ? <div className="ms-preview"><div>
          <div className="cs-strip ms-album">
            {files.map((file, i) => <Pick key={i} file={file} index={i} count={files.length} disabled={locked}
              remove={() => select(files.filter((_, n) => n !== i))} />)}
          </div>
        </div></div> : preview && <div className="ms-preview">
          {category === "project" && <ProjectCover title={preview.title} />}
          <div><b>{preview.title}</b><span>{preview.detail}</span></div>
        </div>}
        {category === "project" && item && <>
          <label className="field">Project access
            <select className="select" value={role} disabled={locked} onChange={(e) => setRole(e.target.value as typeof role)}>
              <option value="viewer">Viewer</option><option value="collaborator">Collaborator</option>
            </select>
          </label>
          <Access share={{ ...item, role }} />
          {who && !who.checked && <span className="ms-unchecked">You haven’t compared check words with {who.name}. Verify their identity before sharing private work.</span>}
        </>}
        <textarea className="textarea" aria-label="Optional note" rows={2} disabled={locked} value={note} onChange={(e) => { abandon(); setNote(e.target.value); setError(""); }} placeholder="Add a note…" />
      </>}
      {problem && <span role="alert">{problem}</span>}
    </div>
    <div className="composer-bar">
      {job.current && locked ? <>
        {busy ? <>
          <span role="status">{busy}</span>
          <span className="grow" />
          {!job.current.cancelling && held !== "uncertain" && <Button size="sm" onClick={cancel}>Cancel</Button>}
        </> : held === "unfinished" ? <>
          <Button size="sm" kind="primary" disabled={!available || !albums} onClick={() => void runAlbum("resume")}>Resume</Button>
          <Button size="sm" onClick={cancel}>{DONT_SEND}</Button>
        </> : <Button size="sm" onClick={() => void runAlbum("check")}>{CHECK_AGAIN}</Button>}
      </> : <>
        <span className="ellipsis">{who ? "To " + identity(who) : "Choose a recipient"}</span>
        <Button kind="primary" disabled={blocked} onClick={() => void send()}>{busy || "Send"} <Send size={13} /></Button>
      </>}
    </div>
  </div>;
}

export function ProjectMessageShare({ project, projectRef }: { project: string; projectRef?: string }) {
  useFeatureRev();
  const [show, setShow] = useState(false);
  if (messagesOff()) return null;
  const close = () => setShow(false);
  return <section>{show ? <ShareComposer project={project} projectRef={projectRef} close={close} sent={close} /> :
    <Button onClick={() => setShow(true)}><Send size={14} /> Share in Messages</Button>}</section>;
}
