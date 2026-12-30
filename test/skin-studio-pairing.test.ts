import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { phone } from './phone-pages/demo.ts';
import { examples } from '../src/studio/skin.ts';
import { AGENT_KEY } from './helpers.ts';

test('Only the owner offers a skin at pairing. Desktop and paired phones preview validated helper replies.', async () => {
  const skin = examples[1];
  const api = '/os/api/catalog/studio/';
  const p = await phone({
    env: ({ dir }) => {
      const cli = join(dir, 'bin', 'studio-helper');
      writeFileSync(
        cli,
        `#!/usr/bin/env node
const args = process.argv;
if (args.includes('login')) process.exit(1);
if (args.includes('exec')) {
  let input = '';
  process.stdin.on('data', s => input += s).on('end', () => {
    const valid = args.includes('--ephemeral') && input.includes('warm terracotta');
    const text = valid ? ${JSON.stringify(JSON.stringify(skin))} : 'invalid';
    console.log(JSON.stringify({type:'item.completed', item:{type:'agent_message', text}}));
  });
} else if (args.includes('auth')) {
  console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' }));
} else if (args.includes('--no-session-persistence')) {
  let input = '';
  process.stdin.on('data', s => input += s).on('end', () => {
    const result = input.includes('warm terracotta') ? ${JSON.stringify(JSON.stringify(skin))} : 'invalid';
    console.log(JSON.stringify({ is_error: false, result }));
  });
}
`,
        { mode: 0o755 },
      );
      return { BWOS_CLAUDE_BIN: cli, BWOS_CODEX_BIN: cli, CODEX_HOME: join(dir, 'empty') };
    },
  });
  try {
    const boot = async () => {
      const b = await p.call('boot', { protocol: 0, platform: 'ios', app: 'test' });
      assert.ok(b.ok);
      return b.r.theme.studio;
    };
    assert.equal(await boot(), null);
    const url = api + 'default';
    assert.ok((await p.owner.raw('POST', url, { skin }, { authorization: 'Bearer ' + AGENT_KEY })).status >= 400);
    assert.equal((await p.owner.post(url, { skin })).status, 200);
    assert.deepEqual(await boot(), skin);
    assert.equal((await p.owner.post(url, { skin: { ...skin, script: 'no' } })).status, 400);
    assert.deepEqual(await boot(), skin);
    await p.owner.post(url, { skin: null });
    assert.equal(await boot(), null);
    const req = { prompt: 'warm terracotta' };
    const result = await p.owner.post(api + 'design', req);
    assert.equal(result.status, 200);
    assert.deepEqual(result.data, skin);
    const phoneResult = await p.call('skin.design', req);
    assert.ok(phoneResult.ok);
    assert.deepEqual(phoneResult.r.skin, skin);
    for (const prompt of ['', 'x'.repeat(481), 'invalid result']) {
      assert.equal((await p.call('skin.design', { prompt })).ok, false);
    }
    assert.equal(await boot(), null);
  } finally {
    await p.stop();
  }
});
