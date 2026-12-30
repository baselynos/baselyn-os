import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { DATA } from './config.ts';
import { ask, helperFor } from './ai.ts';
import { choices, examples, readSkin, validate } from '../src/studio/skin.ts';

const file = join(DATA, 'studio-default.json');
export function phoneDefault() {
  try {
    return readSkin(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}
export function setPhoneDefault(value: unknown) {
  const skin = value === null ? null : validate(value);
  mkdirSync(DATA, { recursive: true });
  writeFileSync(file + '.tmp', JSON.stringify(skin), { mode: 0o600 });
  renameSync(file + '.tmp', file);
}
let busy = false;
export async function designSkin(prompt: unknown) {
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 480 || busy)
    throw Error('No suggestion available');
  busy = true;
  try {
    const via = helperFor('', (id) => id === 'codex' || id === 'claude');
    const result = await ask(
      via,
      'Design one Baselyn theme. The user supplies only a visual description. Never run tools or read files. Return only JSON matching this example, with an original short name and six digit hex colors. ' +
        JSON.stringify(examples[0]) +
        ' Allowed choices: ' +
        JSON.stringify(choices),
      prompt,
      { ephemeral: true, timeoutMs: 45000 },
    );
    return readSkin(result.text.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, ''));
  } finally {
    busy = false;
  }
}
