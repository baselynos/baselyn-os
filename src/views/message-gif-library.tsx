import { useRef, useState } from "react";
import { FolderOpen, Search, Star, X } from "lucide-react";
import catalog from "./message-gifs/catalog.json";

const favoriteKey = "bwos.messages.gifFavorites.v1";
const gifs = catalog.map(({ name, title, keywords, category }) => ({
  name, title, category, tags: [name.replaceAll("-", " "), title, category, keywords].join(" ").toLowerCase(),
  src: new URL(`./message-gifs/${name}.gif`, import.meta.url).href,
}));
const categories = ["All", "Favorites", ...new Set(gifs.map((gif) => gif.category))];
function localFavorites() {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(favoriteKey) || "[]");
    if (Array.isArray(saved)) return gifs.map((gif) => gif.name).filter((name) => saved.includes(name));
  } catch { /* The picker still works without browser storage. */ }
  return [];
}

type LibraryProps = {
  busy: boolean; reviewing: boolean; pick: (name: string, src: string) => Promise<void>;
  choose: (file: File) => void; error: (message: string) => void;
};

export function GifLibrary({ busy, reviewing, pick, choose, error }: LibraryProps) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const [favorites, setFavorites] = useState(localFavorites);
  const [temporary, setTemporary] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  if (reviewing) return null;
  const terms = query.trim().toLowerCase().split(/[-\s]+/);
  const matches = gifs.filter((gif) =>
    (category === "All" || (category === "Favorites" ? favorites.includes(gif.name) : gif.category === category))
    && terms.every((word) => gif.tags.includes(word)));
  const star = (name: string) => {
    const next = favorites.includes(name) ? favorites.filter((n) => n !== name) : [...favorites, name];
    setFavorites(next);
    try { localStorage.setItem(favoriteKey, JSON.stringify(next)); setTemporary(false); }
    catch { setTemporary(true); }
  };
  return <section className="ma-library" aria-label="Stickers">
    <div className="ma-find">
      <label className="ma-search"><Search size={16} />
        <input type="search" aria-label="Search Stickers" placeholder="Search Stickers" autoComplete="off" spellCheck={false} value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      <button className="btn sm" disabled={busy} onClick={() => files.current?.click()} title="Choose a GIF from Files"><FolderOpen size={15} /> Files</button>
      <input ref={files} hidden type="file" aria-label="Choose a GIF from Files" accept="image/gif" disabled={busy} onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (!file) return;
        if (file.type !== "image/gif" || !file.size || file.size > 24 * 1024 ** 2) { error("Choose a GIF up to 24 MB."); return; }
        error(""); choose(file);
      }} />
    </div>
    <div className="ma-chips" role="group" aria-label="Sticker categories">
      {categories.map((c) => <button key={c} aria-pressed={c === category} onClick={() => setCategory(c)}>
        {c === "Favorites" && <Star size={12} />}{c}
      </button>)}
    </div>
    {temporary && <span role="status">Favorites will last until you close this picker.</span>}
    <div className="ma-grid" key={category + ":" + query}>
      {matches.map(({ name, title, src }) => {
        const favorite = favorites.includes(name);
        return <div className="ma-tile" key={name} data-gif={name}>
          <button className="ma-pick" disabled={busy} aria-label={title + " sticker"} onClick={() => void pick(name, src)}>
            <img alt="" src={src} decoding="async" /><span>{title}</span>
          </button>
          <button className="ma-star" aria-pressed={favorite} aria-label={"Favorite " + title} title={favorite ? "Remove from favorites" : "Add to favorites"} onClick={() => star(name)}>
            <Star size={15} fill={favorite ? "currentColor" : "none"} />
          </button>
        </div>;
      })}
      {!matches.length && <div className="ma-none" role="status">
        {category === "Favorites" && !favorites.length ? "Tap a star to save a sticker here." : "No matching stickers."}
        <button className="btn sm" onClick={() => { setQuery(""); setCategory("All"); }}><X size={12} /> Show all</button>
      </div>}
    </div>
  </section>;
}
