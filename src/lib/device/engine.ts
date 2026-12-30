import type * as Ort from 'onnxruntime-common';
import { createEnglishG2P } from 'misaki-js';
import { tokens } from './alphabet.ts';
import { accent, type DeviceVoice } from './pack.ts';

export type Runtime = Pick<typeof Ort, 'Tensor' | 'InferenceSession'>;
export type Read = (name: string) => Promise<ArrayBuffer>;

// Short phrases keep the first sound quick and bound peak memory on a phone. Split
// again after phonemizing, since a number or abbreviation can expand considerably.
export function phrases(text: string, limit = 104): string[] {
  let rest = text.trim();
  const result: string[] = [];
  while (rest) {
    const end = rest.slice(0, limit + 1).search(/[.!?](?=\s|$)/);
    let at = end >= 0 ? end + 1 : Math.min(rest.length, limit);
    if (end < 0 && rest.length > limit) {
      const space = rest.lastIndexOf(' ', limit);
      if (space > 0) at = space;
      else if (/[\uD800-\uDBFF]/.test(rest[at - 1])) at--;
    }
    const part = rest.slice(0, at).trim();
    if (/[\p{L}\p{N}]/u.test(part)) result.push(part);
    rest = rest.slice(at).trimStart();
  }
  return result;
}

export function wav(samples: Float32Array[]) {
  const size = samples.reduce((n, a) => n + a.length * 2, 0);
  if (!size || size > 24_000 * 2 * 90) throw new Error('No usable audio.');
  const bytes = new Uint8Array(44 + size);
  const out = new DataView(bytes.buffer);
  const put = (at: number, value: number) => out.setUint32(at, value, true);
  const tag = (at: number, s: string) => [...s].forEach((x, i) => out.setUint8(at + i, x.charCodeAt(0)));
  tag(0, 'RIFF'); put(4, 36 + size); tag(8, 'WAVEfmt '); put(16, 16);
  put(20, 0x00010001); put(24, 24000); put(28, 48000); put(32, 0x00100002);
  tag(36, 'data'); put(40, size);
  let i = 44, peak = 0;
  for (const pcm of samples) {
    for (let j = 0; j < pcm.length; j++) {
      const x = pcm[j];
      peak = Math.max(peak, Math.abs(x));
      out.setInt16(i, Math.round(Math.min(1, Math.max(-1, x)) * 32767), true);
      i += 2;
    }
  }
  if (!Number.isFinite(peak) || peak < 0.001) throw new Error('The voice was silent.');
  return bytes;
}

export async function speaker(ort: Runtime, model: string | Uint8Array, read: Read) {
  const dictionary = createEnglishG2P({
    binary: read,
    json: async (name) => JSON.parse(new TextDecoder().decode(await read(name))),
  });
  let language: 'us' | 'gb' | undefined;
  let pronounce: ((text: string) => string) | undefined;
  const options = { intraOpNumThreads: 2, interOpNumThreads: 1, enableCpuMemArena: false };
  const session = typeof model === 'string' ? await ort.InferenceSession.create(model, options)
    : await ort.InferenceSession.create(model, options);
  return {
    close: () => session.release(),
    async render(voice: DeviceVoice, text: string, cancelled: () => boolean) {
      if (cancelled() || !text.trim() || text.length > 150) throw new Error('No phrase to read.');
      const lang = accent(voice);
      if (!pronounce || lang !== language) {
        pronounce = await dictionary(lang);
        language = lang;
      }
      if (cancelled()) throw new Error('Stopped.');
      const styles = new Float32Array(await read(voice + '.bin'));
      const sounds: Float32Array[] = [];
      for (const part of phrases(pronounce(text), 210)) {
        if (cancelled()) throw new Error('Stopped.');
        const ids = [...part].map((s) => tokens[s]).filter((id) => id > 0);
        if (!ids.length) continue;
        const start = ids.length * 256;
        const seq = new BigInt64Array([0, ...ids, 0].map((n) => BigInt(n)));
        const { waveform } = await session.run({
          input_ids: new ort.Tensor('int64', seq, [1, seq.length]),
          style: new ort.Tensor('float32', styles.slice(start, start + 256), [1, 256]),
          speed: new ort.Tensor('float32', Float32Array.of(1), [1]),
        });
        sounds.push(waveform.data as Float32Array);
      }
      if (cancelled()) throw new Error('Stopped.');
      return wav(sounds);
    },
  };
}
