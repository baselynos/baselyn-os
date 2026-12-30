import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { pack, voiceIds, type Asset, type Pack } from './pack.ts';

// IndexedDB on this OS origin works in the desktop shell and on the LAN.
// The table contains only immutable public model files keyed by their digest.
let opening: Promise<IDBDatabase> | undefined;
function database() {
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('bwos-device-models', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('files');
      req.onerror = () => reject(new Error('Device storage is unavailable.'));
      req.onsuccess = () => resolve(req.result);
    });
  }
  return opening;
}
// Read only keys for the picker. Installation and playback verify the bytes.
export async function downloadedVoices() {
  const db = await database();
  const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
    const req = db.transaction('files').objectStore('files').getAllKeys();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return voiceIds.filter((id) => pack(id).every((a) => keys.includes(a.hash)));
}

async function storage(hash: string, write?: ArrayBuffer) {
  const db = await database();
  return new Promise<ArrayBuffer | undefined>((resolve, reject) => {
    const tx = db.transaction('files', write ? 'readwrite' : 'readonly');
    const files = tx.objectStore('files');
    const request = write ? files.put(write, hash) : files.get(hash);
    tx.oncomplete = () => resolve(write ?? request.result);
    tx.onabort = () => reject(new Error('Couldn’t save the pack. Check free space on this device.'));
  });
}
async function valid(file: Asset, bytes?: ArrayBuffer) {
  if (bytes?.byteLength !== file.size) return false;
  const data = new Uint8Array(bytes);
  const sum = globalThis.crypto?.subtle
    ? new Uint8Array(await crypto.subtle.digest('SHA-256', data)) : sha256(data);
  return bytesToHex(sum) === file.hash;
}
export async function install(type: Pack, status: (text: string) => void) {
  const assets = pack(type);
  for (const [i, asset] of assets.entries()) {
    status(`Preparing ${i + 1} of ${assets.length}…`);
    if (await valid(asset, await storage(asset.hash))) continue;
    const res = await fetch(asset.url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(150_000) });
    if (!res.ok) throw new Error('Couldn’t download the pack. Check your connection and retry.');
    const bytes = await res.arrayBuffer();
    if (!await valid(asset, bytes)) throw new Error('The download didn’t match. Please retry.');
    await storage(asset.hash, bytes);
  }
}

export async function read(name: string) {
  const asset = pack(name === 'model.onnx' ? 'cutout' : 'speech').find((x) => x.name === name);
  const file = asset && await storage(asset.hash);
  if (!asset || !file || !await valid(asset, file)) throw new Error('Reinstall the device pack in Settings.');
  return file;
}
