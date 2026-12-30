/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spokenAs, changeName } from '../src/lib/device/names.ts';
import { downloadSize, featured, filtered, pack, voiceFor, voiceIds } from '../src/lib/device/pack.ts';
import { phrases, wav } from '../src/lib/device/engine.ts';
import { maskInput, applyMask } from '../src/lib/device/mask.ts';

test('device packs are fixed HTTPS data with hashes, independent of a user or agent', () => {
  const files = [...pack('speech'), ...pack('cutout')];
  assert.equal(pack('cutout').length, 1);
  assert.equal(files.filter((a) => a.name.endsWith('.onnx')).length, 2);
  assert.equal(new Set(files.map((a) => a.hash)).size, files.length);
  for (const file of files) {
    assert.match(file.hash, /^[a-f0-9]{64}$/);
    assert.match(file.url, /^https:\/\/(huggingface\.co|cdn\.jsdelivr\.net)\//);
    assert.ok(file.url.endsWith('/' + file.name) && file.size > 0);
  }
});

test('all 28 local voices are selectable, including Heart, with six featured picks', () => {
  assert.equal(voiceFor('mira', 'xai_eve'), 'af_heart');
  assert.equal(voiceFor('atlas', 'af_heart'), 'af_heart');
  assert.equal(voiceFor('jade', 'heart'), 'af_heart');
  assert.equal(voiceFor('atlas'), 'am_fenrir');
  assert.equal(voiceIds.length, 28);
  assert.equal(featured.length, 6);
  assert.deepEqual(filtered('Picks', []), featured);
  assert.deepEqual(filtered('Saved', ['bf_lily']), ['bf_lily']);
  assert.deepEqual([...filtered('US', []), ...filtered('UK', [])], voiceIds);
  assert.equal(downloadSize('af_heart', ['af_bella']), '523 KB');
  assert.equal(downloadSize('bf_lily', ['bf_lily']), 'Downloaded');
  for (const id of voiceIds) {
    assert.equal(voiceFor('atlas', id), id);
    const names = pack(id).map((a) => a.name);
    assert.deepEqual(names.filter((n) => /^[ab][fm]_/.test(n)), [id + '.bin']);
    assert.equal(names.length, 8);
    assert.ok(names.includes('model_quantized.onnx'));
    assert.ok(names.includes(id.startsWith('b') ? 'bart-gb.bin' : 'bart-us.bin'));
    assert.ok(names.includes(id.startsWith('b') ? 'gb_gold.json' : 'us_gold.json'));
  }
  assert.equal(spokenAs('Baselyn and Redlyn', []), 'base line and Redlyn'); // core knows its own name only
  assert.equal(spokenAs('Baselyn, Redlyn and Chalklyn', [], true), 'base line, red line and chalk line'); // the owner's OS that has those apps
  assert.equal(spokenAs('Baselyn', [{ name: 'Baselyn', say: 'base' }]), 'base');
});

test('short bounded chunks and 24 kHz mono WAV with no empty or nonfinite audio', () => {
  const words = 'Here is a short line. ' + 'Test 34 and 10:30. '.repeat(200);
  const parts = phrases(words);
  assert.equal(parts.join(' '), words.trim());
  assert.equal(parts[0], 'Here is a short line.');
  assert.ok(phrases('b'.repeat(500)).every((s) => s.length <= 104));
  const data = new DataView(wav([new Float32Array([-2, 0, 1])]).buffer);
  assert.equal(data.getUint32(24, true), 24000);
  assert.equal(data.getUint32(40, true), 6);
  assert.equal(data.getInt16(44, true), -32767);
  assert.throws(() => wav([new Float32Array([NaN])]));
  assert.throws(() => wav([new Float32Array(8)]));
});

test('portrait and landscape masks preserve transparency, ignore padding and reject an empty subject', () => {
  for (const [w, h] of [[160, 320], [320, 160]]) {
    const d = new Uint8Array(w * h * 4).fill(255);
    const box = maskInput(d, w, h);
    const mask = new Float32Array(320 * 320);
    assert.throws(() => applyMask(d, w, h, box, mask));
    mask[box.y0 * 320 + box.x0] = 1;
    mask[box.y0 * 320 + box.x0 + 1] = 0.5;
    d[3] = 40;
    applyMask(d, w, h, box, mask);
    assert.deepEqual([d[3], d[7], d[11]], [40, 128, 0]);
    assert.deepEqual([...d.slice(8, 12)], [0, 0, 0, 0], 'background color is erased from transparent pixels');
  }
});

test('spoken names match whole words, possessives and long names once, without changing the source', () => {
  const entries = [{ name: 'Mira', say: 'Mee-rah' }, { name: 'Sam', say: 'Sammy' }, { name: 'Sam Lane', say: 'Saam Lane' }, { name: 'Sammy', say: 'Sam' }];
  const text = 'MIRA, Mira’s here. Sam Lane, Samuel, Sam, Sammy.';
  assert.equal(spokenAs(text, entries), 'Mee-rah, Mee-rah’s here. Saam Lane, Samuel, Sammy, Sam.');
  assert.equal(spokenAs(text, []), text);
  assert.equal(spokenAs('O’Neil', [{ name: "O'Neil", say: 'Oh-Neel' }]), 'Oh-Neel');
  assert.equal(changeName(entries, 'mira', 'Meera')?.length, 4);
  assert.equal(changeName(entries, 'Sam', 'Test', 'Mira'), null);
  assert.equal(changeName([], 'Mira', 'https://example.org'), null);
  assert.equal(changeName([], '(.*)', 'wrong'), null);
});

import { allowOnlineReply } from '../src/lib/speech-text.ts';
test('recheck before each piece even while a tab has stale React state', () => {
  for (const automatic of [true, false]) {
    assert.equal(allowOnlineReply(JSON.stringify({ voiceMode: 'auto' }), automatic), true);
    assert.equal(allowOnlineReply(JSON.stringify({ voiceMode: 'auto', deviceVoice: 'af_heart' }), automatic), false);
    assert.equal(allowOnlineReply(JSON.stringify({ voiceMode: 'off' }), automatic), false);
    assert.equal(allowOnlineReply(JSON.stringify({ voiceMode: 'button' }), automatic), !automatic);
    for (const absent of [null, '{}', '{']) assert.equal(allowOnlineReply(absent, automatic), false);
  }
});

test('an ordinary line break within a saved name still uses its pronunciation', () => {
  assert.equal(spokenAs('Hi Alex\nMorgan!', [{ name: 'Alex Morgan', say: 'Ah-leks' }]), 'Hi Ah-leks!');
});
