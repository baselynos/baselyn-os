import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  contrast,
  empty,
  envelope,
  examples,
  library,
  palette,
  readSkin,
  received,
  save,
  suggested,
  validate,
} from '../src/studio/skin.ts';

test('v1 on the wire keeps only data and never accepts unsupported controls', () => {
  for (const s of examples) {
    assert.deepEqual(received(envelope(s)), s);
    assert.deepEqual(readSkin(JSON.stringify(s)), s);
    for (const extra of [
      { version: 2 },
      { icon: 'https://example.org' },
      { name: '<script>' },
      { css: 'body{}' },
      { accent: 'url()' },
      { navigation: ['Inbox'] },
      { type: 'external' },
      { name: '\u202ephoto' },
      { name: ' ' },
    ])
      assert.throws(() => validate({ ...s, ...extra }));
  }
  assert.throws(() => readSkin(' '.repeat(4097)));
  assert.equal(received('Baselyn skin · {}'), null);
  assert.equal(received('hello'), null);
});
test('both modes meet contrast on every generated surface including extreme input colors', () => {
  for (const mode of ['light', 'dark'] as const)
    for (const s of examples)
      for (const ground of [s.ground, '#ffffff', '#000000', '#ff00aa'])
        for (const accent of [s.accent, '#ffffff', '#000000', '#eeee00', '#123456']) {
          const c = palette({ ...s, ground, accent }, mode);
          for (const bg of [c.p1, c.p2, c.p3, c.bar, c.bg])
            for (const fg of [c.sig, c.tx, c.t2, c.t3, c.redtx])
              assert.ok(contrast(fg, bg) >= 4.5, JSON.stringify({ fg, bg, mode, ground, accent }));
          assert.ok(contrast(c.sig, c.sigink) >= 4.5);
          assert.ok(contrast(c.red, c.onred) >= 4.5);
        }
});
test('drafts, duplicate, rename and restore survive a round trip', () => {
  const a = save(empty, examples[0], -1, true),
    b = save(a, { ...examples[1], name: 'New' }, -1, false);
  assert.deepEqual(b.active, a.active);
  const c = save(b, { ...examples[1], name: 'Mine' }, 1, true);
  assert.equal(c.saved.length, 2);
  assert.deepEqual(c.previous, a.active);
  assert.equal(c.active?.name, 'Mine');
  assert.deepEqual(library(JSON.stringify(c)).active, c.active);
  assert.equal(suggested('blue square mono').corners, 'Square');
  assert.equal(suggested('blue square mono').type, 'Mono');
});
