import { ME } from '../instance.ts';
import { pronunciations, type Pronunciation } from './names.ts';

const key = 'bwos.pronunciation.v1.' + ME.name;
export function savedNames() {
  try { return pronunciations(JSON.parse(localStorage.getItem(key) ?? '[]')); }
  catch { return []; }
}
export function keepNames(rows: Pronunciation[]) {
  localStorage.setItem(key, JSON.stringify(pronunciations(rows)));
}
