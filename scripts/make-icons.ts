// Baselyn Relay. Keep the Android status badge transparent outside the mark.
import sharp from 'sharp';
import { readFileSync } from 'node:fs';
const svg = readFileSync('public/icons/favicon.svg', 'utf8');
const sizes: Record<string, number> = {
  'icon-512': 512,
  'icon-192': 192,
  'maskable-512': 512,
  'apple-touch-icon': 180,
  'favicon-64': 64,
  Standard: 120,
};
for (const [file, size] of Object.entries(sizes)) {
  await sharp(Buffer.from(svg))
    .resize(size, size)
    .png()
    .toFile('public/icons/' + file + '.png');
}
for (const [file, base, eyes] of [
  ['Tide', '#064F51', '#75F5C1'],
  ['Ember', '#8D321D', '#FFDB82'],
  ['Iris', '#503094', '#FFBDF5'],
]) {
  const variant = svg.replace('#073FF0', base).replaceAll('#C8FF67', eyes);
  await sharp(Buffer.from(variant))
    .resize(120, 120)
    .png()
    .toFile('public/icons/' + file + '.png');
}
const badge = svg.replace(/<rect x="0".*?\/>/, '').replace(/fill="#[a-f\d]+"/gi, 'fill="#ffffff"');
await sharp(Buffer.from(badge)).resize(96, 96).png().toFile('public/icons/badge-96.png');
