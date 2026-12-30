import test from 'node:test';
import assert from 'node:assert/strict';
import { readComposerMode, canSubmitMode, COMPOSER_MODE_KEY } from '../src/lib/composer-modes.ts';
test('unset and invalid preferences default safely to Queue', () => {
  for (const v of [null, '', 'unknown', 'toString', '__proto__']) assert.equal(readComposerMode({getItem: () => v}), 'queue');
  assert.equal(readComposerMode(), 'queue');
});
test('explicit valid owner choice survives reload', () => {
  for(const v of ['queue','steer','interrupt']) assert.equal(readComposerMode({getItem: key => { assert.equal(key,COMPOSER_MODE_KEY); return v; }}),v);
});
test('denied browser storage does not break chat', () => assert.equal(readComposerMode({getItem(){throw Error('denied');}}),'queue'));
test('reconnecting remote work accepts Queue but never silently redirects or interrupts', () => {
  assert.equal(canSubmitMode('queue',false,true,false),true);
  assert.equal(canSubmitMode('steer',false,true,false),false);
  assert.equal(canSubmitMode('interrupt',false,true,false),false);
});
test('history loading blocks submission until conversation identity is known', () => {
  for(const m of ['queue','steer','interrupt'] as const) assert.equal(canSubmitMode(m,false,false,true),false);
});
test('local run and genuinely idle chat retain explicit mode behavior', () => {
  for(const m of ['queue','steer','interrupt'] as const) {
    assert.equal(canSubmitMode(m,true,true,false),true);
    assert.equal(canSubmitMode(m,false,false,false),true);
  }
});
