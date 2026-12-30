import DeviceWorker from './worker.ts?worker&inline';
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import type { Request, Answer } from './jobs.ts';
import type { DeviceVoice } from './pack.ts';

// Load the bundled worker and the matching runtime before reporting a voice
// ready. Retain these in this page so stopping or idling a worker does not
// require a new connection. Never run executable code from the model store.
let runtime: Promise<ArrayBuffer> | undefined;
function loadRuntime() {
  return runtime ??= fetch(wasm).then(async (res) => {
    if (!res.ok) throw new Error('Couldn’t load the audio and photo tools.');
    const bytes = await res.arrayBuffer();
    if (!WebAssembly.validate(bytes)) throw new Error('Invalid device runtime.');
    return bytes;
  }).catch((error) => { runtime = undefined; throw error; });
}

// Separate workers so Stop never interrupts an unrelated cutout or download.
function channel() {
  let worker: Worker | undefined;
  let idle: ReturnType<typeof setTimeout>;
  let pending = false;
  function close() {
    worker?.terminate();
    worker = undefined;
    clearTimeout(idle);
  }
  return async (request: Request, signal?: AbortSignal, status?: (message: string) => void) => {
    if (pending) throw new Error('This device is busy. Try again in a moment.');
    signal?.throwIfAborted();
    clearTimeout(idle);
    const fresh = !worker;
    const w = worker ??= new DeviceWorker();
    pending = true;
    let abort: (() => void) | undefined;
    try {
      const binary = fresh ? await loadRuntime() : undefined;
      signal?.throwIfAborted();
      return await new Promise<Uint8Array>((resolve, reject) => {
        abort = () => reject(new DOMException('Stopped', 'AbortError'));
        signal?.addEventListener('abort', abort, { once: true });
        w.onerror = () => reject(new Error('Couldn’t start the device tools.'));
        w.onmessage = ({ data }: MessageEvent<Answer>) => {
          if ('progress' in data) return status?.(data.progress);
          if ('error' in data) return reject(new Error(data.error));
          resolve(data.result);
        };
        w.postMessage(binary ? { ...request, runtime: binary } : request);
      });
    } catch (e) { close(); throw e; }
    finally {
      if (abort) signal?.removeEventListener('abort', abort);
      pending = false;
      w.onmessage = w.onerror = null;
      idle = setTimeout(close, 75_000);
    }
  };
}
const speech = channel(), image = channel(), download = channel();
export const installVoice = (voice: DeviceVoice, progress: (line: string) => void) =>
  download({ action: 'prepare', voice }, undefined, progress);
export async function deviceAudio(voice: DeviceVoice, text: string, signal: AbortSignal) {
  const bytes = await speech({ action: 'say', voice, text }, signal);
  signal.throwIfAborted();
  return URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'audio/wav' }));
}

export async function removeBackground(blob: Blob, bg: string) {
  const bitmap = await createImageBitmap(blob);
  try {
    const ratio = Math.min(1, 3072 / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * ratio)), h = Math.max(1, Math.round(bitmap.height * ratio));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Couldn’t open this photo.');
    ctx.drawImage(bitmap, 0, 0, w, h);
    const pixels = ctx.getImageData(0, 0, w, h);
    pixels.data.set(await image({ action: 'cutout', w, h, data: new Uint8Array(pixels.data.buffer) }));
    ctx.putImageData(pixels, 0, 0);
    if (bg !== 'transparent') {
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = bg === 'night' ? '#15181C' : bg === 'bone' ? '#E8E4DA' : '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
    }
    const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => b ? resolve(b) : reject(new Error('Couldn’t save this photo.')), 'image/png'));
    return { blob: png, w, h };
  } finally { bitmap.close(); }
}
