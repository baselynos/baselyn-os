// What a live call makes of the sound from the caller's side: is that them talking, or the room? The provider says when it
// hears anything at all; a cough, a door, a dish or the TV starts it too. This listens to the same sound, 20 ms at a
// time, and counts only the pieces that are a voice (a pitch in them, louder than the room, and moving the way speech
// does) and near (about as loud as the caller has been on this call), and not the agent's own, come back through the
// microphone. Nothing is kept but two numbers per piece, and only of the last half minute.

/** 20 ms of 24 kHz, 16-bit, one-channel sound. */
const PIECE = 960;
const PIECE_MS = 20;
/** Every third sample is enough to find a pitch. */
const STEP = 3;
/** A voice's pitch, high to low (500 to 80 Hz), in those samples. */
const SHORTEST = 16, LONGEST = 100;
/** How alike one beat and the next are in a voice. Noise is far under it. */
const PITCHED = 0.55;
/** This much louder than the room, and never less than this. */
const OVER_ROOM = 9, QUIETEST = -46;
/** This much quieter than the caller usually is, and it is somebody (or something) else. */
const FARTHER = 10;
/** The caller is about as loud as the loudest voice heard as theirs: at the least this close to it, whoever else is on. */
const LOUDER = 3;
/** The room's level follows a quiet piece at once, and rises half a dB a second. */
const ROOM_RISE = 0.5 * PIECE_MS / 1000;
const KEPT = 30_000 / PIECE_MS;
/** Nothing came in for this long: the microphone was off. */
const MIC_OFF_MS = 600;
/** A hum holds one note at one level; nobody talks like that for this long. */
const HUM_PIECES = 15, HUM_LAG = 1, HUM_DB = 2;
/** The agent's own voice comes back up to this late, and rises and falls with what was sent. Looked for in this much sound. */
const ECHO_LATE = 1_500 / PIECE_MS, ECHO_ALIKE = 0.85, ECHO_WITHIN = 1_500 / PIECE_MS;

/** What a transcriber writes when it was given no words at all: a cough, a door, a hum. */
const STRAY = /^(thank you( (so much|very much))?( for watching)?|thanks( for watching)?|bye([ -]bye)?|you|music|applause|silence|so|the|uh+|um+|h+m+)$/;
/** Said while listening, to say "go on": it takes no turn. */
const MURMUR = /^((m+[ -]?h+m+|m{2,}|u[hm]+[ -]?h?u?[hm]*|ye(ah|p|s)|ok(ay)?|right|sure|cool|nice|wow|true|got it|gotcha|oh|ah|huh|h+m+|ha(ha)*|heh)( |$)){1,3}$/;
/** The words alone, one space between them. */
export const plain = (words: string) => words.toLowerCase().replace(/\[[^\]]*\]|\([^)]*\)/g, " ").replace(/[^\p{L}\p{N} '’-]+/gu, " ").replace(/\s+/g, " ").trim();
/** Is there anything in these words, with this much of a voice (ms) under them? */
export const saidWords = (words: string, voice: number) => { const w = plain(words); return !!w && (voice >= 250 || !STRAY.test(w)); };
export const isMurmur = (words: string) => MURMUR.test(plain(words));
/** From farther off than the caller has been, only this is them: the agent's name or, while it is quiet, "hello?". */
export function callsFor(words: string, name: string, quiet: boolean): boolean {
  const said = ` ${plain(words)} `, first = plain(name).split(" ")[0];
  return !!first && said.includes(` ${first} `) || quiet && /^ (hello|(hey )?(are )?you (still )?there|(hey )?can you hear me) /.test(said);
}
const dB = (rms: number) => (rms > 0 ? 20 * Math.log10(rms) : -100);

/** The beat at which one stretch of sound repeats itself, when that is a voice's pitch; 0 when it is none. A dish or a beep
 *  that rings higher than any voice repeats at those beats too, but just as well at its own shorter one. */
function pitch(x: Float32Array): number {
  const n = x.length - LONGEST, like = new Float32Array(LONGEST + 1);
  for (let lag = 3; lag <= LONGEST; lag++) {
    let both = 0, one = 0, two = 0;
    for (let i = 0; i < n; i++) { both += x[i] * x[i + lag]; one += x[i] * x[i]; two += x[i + lag] * x[i + lag]; }
    like[lag] = one && two ? both / Math.sqrt(one * two) : 0;
  }
  let best = 0, at = 0, ring = 0;
  for (let lag = SHORTEST; lag <= LONGEST; lag++) if (like[lag] > best) { best = like[lag]; at = lag; }
  for (let lag = 4; lag < SHORTEST - 1; lag++) if (like[lag] >= like[lag - 1] && like[lag] >= like[lag + 1]) ring = Math.max(ring, like[lag]);
  return best <= PITCHED || ring > best * 0.93 ? 0 : at;
}

type Piece = { level: number; lag: number }; // lag 0: no voice
const spread = (all: number[]) => { const s = all.toSorted((a, b) => a - b); return s[Math.floor(s.length * 0.9)] - s[Math.floor(s.length * 0.1)]; };
const hums = (voiced: Piece[]) => voiced.length >= HUM_PIECES && spread(voiced.map((p) => p.lag)) <= HUM_LAG && spread(voiced.map((p) => p.level)) <= HUM_DB;
const levelOf = (x: Float32Array) => { let sum = 0; for (const v of x) sum += v * v; return dB(Math.sqrt(sum / x.length)); };
const samples = (pcm16: Buffer) => { const x = new Float32Array(PIECE / 2); for (let i = 0; i < x.length; i++) x[i] = pcm16.readInt16LE(i * 2) / 32_768; return x; };

export function makeEar() {
  let rest: Buffer = Buffer.alloc(0);
  let room = -60;
  let usual: number | null = null;
  let heard = 0; // pieces so far
  let lastAt = 0; // when the newest came in
  let resumed = 0; // the first piece after the microphone was last off: from there on they follow each other
  let last = new Float32Array(LONGEST * 2 + 8); // the newest thinned-out samples: a pitch is looked for across pieces
  const pieces: Piece[] = [];
  const said = new Map<number, number>(); // what was sent to be heard: how loud, by the moment (in pieces) it is

  function piece(x: Float32Array) {
    const thin = new Float32Array(x.length / STEP);
    for (let i = 0; i < x.length; i++) thin[Math.floor(i / STEP)] += x[i] / STEP;
    const next = new Float32Array(last.length);
    next.set(last.subarray(thin.length));
    next.set(thin, last.length - thin.length);
    last = next;
    const level = levelOf(x);
    room = level < room ? level : Math.min(room + ROOM_RISE, -20);
    pieces.push({ level, lag: level > QUIETEST && level > room + OVER_ROOM ? pitch(last) : 0 });
    if (pieces.length > KEPT) pieces.shift();
    heard++;
    // A fan or a fridge that went on for a second is the room from then on.
    if (heard % 50 === 0 && hums(pieces.slice(-50).filter((p) => p.lag)) && pieces.slice(-50).every((p) => p.lag)) room = Math.min(level, -20);
  }
  const between = (mark: number, end = heard) => {
    const first = heard - pieces.length;
    return pieces.slice(Math.max(0, mark - first), Math.max(0, end - first));
  };
  /** Does what came in rise and fall with what was sent, a moment before? */
  function echo(mark: number, end = heard): boolean {
    if (!said.size) return false;
    const from = Math.max(heard - pieces.length, resumed, Math.min(mark, end - ECHO_WITHIN)), mic = between(from, end).map((p) => Math.max(p.level, -50));
    const start = Math.round(lastAt / PIECE_MS) - (heard - from), n = mic.length;
    if (n < 20) return false;
    const mean = mic.reduce((a, b) => a + b, 0) / n, own = Math.sqrt(mic.reduce((a, b) => a + (b - mean) ** 2, 0));
    for (let late = 0; own && late <= ECHO_LATE; late++) {
      let sum = 0, squares = 0, both = 0, sent = 0;
      for (let i = 0; i < n; i++) {
        const level = said.get(start + i - late) ?? -50;
        if (level > -50) sent++;
        sum += level; squares += level * level; both += level * (mic[i] - mean);
      }
      const theirs = Math.sqrt(squares - sum * sum / n);
      if (sent > n / 4 && theirs && both / (own * theirs) > ECHO_ALIKE) return true;
    }
    return false;
  }

  return {
    take(pcm16: Buffer, at = 0) {
      const all = rest.length ? Buffer.concat([rest, pcm16]) : pcm16;
      let i = 0;
      if (at - lastAt > MIC_OFF_MS) resumed = heard;
      for (; i + PIECE <= all.length; i += PIECE) piece(samples(all.subarray(i, i + PIECE)));
      rest = Buffer.from(all.subarray(i));
      lastAt = at;
    },
    /** The agent's own sound, that is heard from `at` on. */
    sent(pcm16: Buffer, at: number) {
      const first = Math.round(at / PIECE_MS);
      for (let i = 0; (i + 1) * PIECE <= pcm16.length; i++) said.set(first + i, Math.max(levelOf(samples(pcm16.subarray(i * PIECE, (i + 1) * PIECE))), -50));
      for (const moment of said.keys()) if (moment < first - KEPT) said.delete(moment); else break;
    },
    /** What was sent for after `at` is not heard any more. */
    hush(at: number) { for (const moment of said.keys()) if (moment > at / PIECE_MS) said.delete(moment); },
    /** Now, or `ms` ago, to count from. */
    mark: (ago = 0) => Math.max(0, heard - Math.round(ago / PIECE_MS)),
    /** How long a voice was heard since `mark`, in ms. `near`: only one about as close as the caller's, that is not the agent's. */
    voice(mark: number, near = false) {
      const voiced = between(mark).filter((p) => p.lag && (!near || usual === null || p.level > usual - FARTHER));
      return !voiced.length || hums(voiced) || near && echo(mark) ? 0 : voiced.length * PIECE_MS;
    },
    echo,
    /** What was heard between these was the caller, and the loudest voice in it theirs: this is about how loud they are.
     *  `moved`: from now on. (A TV that goes on when they have finished, or spoke before they did, is not learned.) */
    known(mark: number, end?: number, moved = false) {
      const all = between(mark, end).filter((p) => p.lag && (moved || usual === null || p.level > usual - FARTHER)).map((p) => p.level).sort((a, b) => a - b);
      if (all.length < 10) return;
      const top = all[Math.floor(all.length * 0.9)], own = all.filter((l) => l > top - FARTHER), level = own[Math.floor(own.length * 0.6)];
      usual = usual === null || moved ? level : Math.max(level - LOUDER, usual * 0.6 + level * 0.4);
    },
    get usual() { return usual; },
  };
}
export type Ear = ReturnType<typeof makeEar>;
