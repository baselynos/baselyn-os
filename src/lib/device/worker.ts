import * as ort from 'onnxruntime-web/wasm';
import { speaker } from './engine.ts';
import { cutout } from './mask.ts';
import { install, read } from './storage.ts';
import type { Request, Answer } from './jobs.ts';

ort.env.wasm.numThreads = 1;

let engine: Awaited<ReturnType<typeof speaker>> | undefined;
const send = (result: Answer) => self.postMessage(result);
async function run(req: Request) {
  const report = (progress: string) => send({ progress });
  if (req.action === 'cutout') {
    await install('cutout', report);
    return cutout(ort, new Uint8Array(await read('model.onnx')), req.data, req.w, req.h);
  }
  if (req.action === 'prepare') {
    await install(req.voice, report);
    return new Uint8Array();
  }
  engine ??= await speaker(ort, new Uint8Array(await read('model_quantized.onnx')), read);
  return engine.render(req.voice, req.text, () => false);
}
self.onmessage = async (event: MessageEvent<Request & { runtime?: ArrayBuffer }>) => {
  try {
    if (event.data.runtime) ort.env.wasm.wasmBinary = event.data.runtime;
    send({ result: await run(event.data) });
  }
  catch (e) { send({ error: e instanceof Error ? e.message : 'Couldn’t run on this device.' }); }
};
