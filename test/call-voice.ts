// Sound for calls in tests: a made-up voice (a pitch and what rings above it, like a vowel) and things that are none.
const RATE = 24_000;
const pcm16 = (ms: number, at: (i: number) => number) => {
  const out = Buffer.alloc(Math.round(ms * RATE / 1000) * 2);
  for (let i = 0; i < out.length / 2; i++) out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(at(i) * 32768))), i * 2);
  return out;
};
/** Noise that is the same every time. */
const noise = () => { let s = 7; return () => { s = s * 48271 % 2147483647; return s / 1073741823.5 - 1; }; };
/** Someone talking, `loud` in dB: up and down in pitch, and louder and softer, as speech is. `voice`: whose pitch. */
export const talk = (ms: number, loud = -14, voice = 128) => {
  const amp = 10 ** (loud / 20), hiss = noise();
  let turn = 0;
  return pcm16(ms, i => {
    const t = i / RATE;
    turn += 2 * Math.PI * voice * (1 + 0.12 * Math.sin(2 * Math.PI * 2.3 * t)) / RATE;
    let v = 0;
    for (let k = 1; k <= 12; k++) v += Math.sin(turn * k + k * k) / k;
    return v * amp * (0.75 + 0.25 * Math.sin(2 * Math.PI * 4 * t + 1)) + hiss() * 0.001;
  });
};
/** A fan, a fridge, a truck outside: one low note that goes on. */
export const hum = (ms: number) => pcm16(ms, i => 0.2 * (Math.sin(i / RATE * 2 * Math.PI * 120) + 0.5 * Math.sin(i / RATE * 2 * Math.PI * 240)));
/** The same sound, softer (dB). */
export const softer = (s: Buffer, by: number) => pcm16(s.length / 48, i => s.readInt16LE(i * 2) / 32768 * 10 ** (-by / 20));
/** A room with nobody talking. */
export const quiet = (ms: number) => { const n = noise(); return pcm16(ms, () => n() * 0.001); };
/** A door, a clap, a cough: loud, and no voice. */
export const bang = (ms: number) => { const n = noise(); return pcm16(ms, i => n() * 0.6 * Math.exp(-i / RATE / 0.12)); };
/** A dish. */
export const clink = (ms: number) => pcm16(ms, i => Math.sin(i / RATE * 2 * Math.PI * 1900) * 0.4 * Math.exp(-i / RATE / 0.15));
export const b64 = (sound: Buffer) => sound.toString("base64");
