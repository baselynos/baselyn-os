// Data only. Never add user text, paths, cookies or account identifiers to pack requests.
const english = 'https://cdn.jsdelivr.net/npm/misaki-js@0.2.0/data/';
const kokoro = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/';
const image = 'https://huggingface.co/BritishWerewolf/U-2-Netp/resolve/7112208dbac3a3642496c8d54e2f0f9bb3dc1dc8/onnx/';
const assets: [string, number, string, string][] = [
  ['bart-us.bin', 3006204, '72114ec5a38b196b488b452ab2bb5d184ccf45b12b5582b996c723ce2e599e6c', english],
  ['bart-us.json', 4710, '4c5800b0ca77cf9d876b1b6a79a88c17a91217cafc9375cebb97d1f8ff6630ee', english],
  ['model.onnx', 4574861, '309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8', image],
  ['model_quantized.onnx', 92361116, 'fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478', kokoro + 'onnx/'],
  ['spacy-tokenizer.json', 79986, '2ed8a35dddb44f4916b3c53aea3410f993de2514a8948036914bb0c4dcbc0c9f', english],
  ['tagger.json', 9585015, '5b5731f10f02da860d4d61e2d965450d6c6f619ce1d56190af85c2e301ecd310', english],
  ['us_gold.json', 3000469, 'dc414872a49a28ae6c141463d502fd945f3b2fde040484fdc47d00cc4612686f', english],
  ['us_silver.json', 3099517, 'de8f67be911bb6c659187b4a65fd966b6a30e56350e0f790d763210b053ac475', english],
  ['bart-gb.bin', 3006204, '7034427ecff2e007a054320495c31dcd73be7b6dada638fa39dba01cffeddcbc', english],
  ['bart-gb.json', 4699, '3927284630557b6b232bc9cbe8aa01d113ff1ac149207af6b377651766a4af9d', english],
  ['gb_gold.json', 2838552, '29e62f4b60261c88f7f3c2c7811ca3825978948090b72d2b27d565b729282f71', english],
  ['gb_silver.json', 3663898, '48131e2d92ccc41655f4543e87e0f938e71463eb5a54be7f0693bb712ebb6bce', english],
  ['af_alloy.bin', 522240, 'c4a6b876047fd7fb472edf4ebd63cfac7c3b958a7cae7c106e8f038ca6308c45', kokoro + 'voices/'],
  ['af_aoede.bin', 522240, '4a004c33430762e2461eedb2013fad808ef4ab3121f5300f554476caf58d8361', kokoro + 'voices/'],
  ['af_bella.bin', 522240, 'f69d836209b78eb8c66e75e3cda491e26ea838a3674257e9d4e5703cbaf55c8b', kokoro + 'voices/'],
  ['af_heart.bin', 522240, 'd583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b', kokoro + 'voices/'],
  ['af_jessica.bin', 522240, 'a240a5e3c15b43563d6e923bdca8ef5613a23471d9b77653694012435df23bd8', kokoro + 'voices/'],
  ['af_kore.bin', 522240, '9be5221b6a941c04b561959b8ff0b06e809444dcc4ab7e75a7b23606f691819e', kokoro + 'voices/'],
  ['af_nicole.bin', 522240, 'cd2191ab31b914ed7b318416b0e4440fdf392ddad9106a060819aa600a64f59a', kokoro + 'voices/'],
  ['af_nova.bin', 522240, '18778272caa0d0eebaea251c35fd635f038434f9eee5e691d02a174bd328414f', kokoro + 'voices/'],
  ['af_river.bin', 522240, '00a2bcf82b1d86e8f19902ede58c65ccf6c0e43b44b7d74fad54e5d8933c9c30', kokoro + 'voices/'],
  ['af_sarah.bin', 522240, '4409fbc125afabacc615d94db5398d847006a737b0247d6892b7a9a0007a2f0a', kokoro + 'voices/'],
  ['af_sky.bin', 522240, '4435255c9744f3f31659e0d714ab7689bf65d9e77ec1cce060f083912614f0b9', kokoro + 'voices/'],
  ['am_adam.bin', 522240, '162b035ed91cfc48b6046982184c645f72edcdd1b82843347f605d7bf7b15716', kokoro + 'voices/'],
  ['am_echo.bin', 522240, '3968b92c3c4cd1c4416dbded36c13eaa388a90d5788d02a13e4d781f5f8cf3c3', kokoro + 'voices/'],
  ['am_eric.bin', 522240, 'e8b5be17edd1e3636901ce7598baafe2dc8dd8ff707a0c23bf9e461add7e2832', kokoro + 'voices/'],
  ['am_fenrir.bin', 522240, 'c27989f741f7ee34d273a39d8a595cc0837d35f5ced9a29b7cc162614616df43', kokoro + 'voices/'],
  ['am_liam.bin', 522240, '52403be32fd047c6a44517cb0bcd6b134f2a18baa73e70ef41651e0eab921ade', kokoro + 'voices/'],
  ['am_michael.bin', 522240, '1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1', kokoro + 'voices/'],
  ['am_onyx.bin', 522240, 'da5d135b424164916d75a68ffb4c2abce3d7d5ccc82dd1ee6cf447ce286145e6', kokoro + 'voices/'],
  ['am_puck.bin', 522240, 'fcf73c989033e9233e0b98713eca600c8c74dcc1614b37009d5450ff4a2274a0', kokoro + 'voices/'],
  ['am_santa.bin', 522240, '61150cf726ab6c5ed7a99f90a304f91f5a72c00c592e89ec94e5df11c319227a', kokoro + 'voices/'],
  ['bf_alice.bin', 522240, '08afa6ba24da61ea5e8efa139e5aadc938d83f0a6da5a900adaf763ac1da5573', kokoro + 'voices/'],
  ['bf_emma.bin', 522240, '669fe0647f9dd04fcab92f1439a40eeb4c8b4ab1f82e4996fe3d918ce4a63b73', kokoro + 'voices/'],
  ['bf_isabella.bin', 522240, '3754352c4aaa46d17f27654ab7518d65b62ad6163a0f55a5f4330c2da2c4e94f', kokoro + 'voices/'],
  ['bf_lily.bin', 522240, '5e0ee32ebe64a467124976b14e69590746f1c4ce41a12b587a50c862edfea335', kokoro + 'voices/'],
  ['bm_daniel.bin', 522240, '6b3194bbceffb746733cbc22c8f593dd44e401a71d53895a2dca891bc595a1e8', kokoro + 'voices/'],
  ['bm_fable.bin', 522240, 'f889083196807b4adb15e9204252165f503b8d33d3982e681c52443c49d798f1', kokoro + 'voices/'],
  ['bm_george.bin', 522240, 'c4b235a4c1f2cd3b939fed08b899ce9385638b763f7b73a59616c4fc9bd6c9bc', kokoro + 'voices/'],
  ['bm_lewis.bin', 522240, 'b8f671cef828c30e66fdf0b0756a76bba58f6bb3398cbbf27058642acbcedb97', kokoro + 'voices/'],
];
export const voices = {
  af_alloy: 'Alloy',
  af_aoede: 'Aoede',
  af_bella: 'Bella',
  af_heart: 'Heart',
  af_jessica: 'Jessica',
  af_kore: 'Kore',
  af_nicole: 'Nicole',
  af_nova: 'Nova',
  af_river: 'River',
  af_sarah: 'Sarah',
  af_sky: 'Sky',
  am_adam: 'Adam',
  am_echo: 'Echo',
  am_eric: 'Eric',
  am_fenrir: 'Fenrir',
  am_liam: 'Liam',
  am_michael: 'Michael',
  am_onyx: 'Onyx',
  am_puck: 'Puck',
  am_santa: 'Santa',
  bf_alice: 'Alice',
  bf_emma: 'Emma',
  bf_isabella: 'Isabella',
  bf_lily: 'Lily',
  bm_daniel: 'Daniel',
  bm_fable: 'Fable',
  bm_george: 'George',
  bm_lewis: 'Lewis',
} as const;
export type DeviceVoice = keyof typeof voices;
export const voiceIds = Object.keys(voices) as DeviceVoice[];
export const featured: DeviceVoice[] = ['af_heart', 'am_adam', 'am_fenrir', 'am_santa', 'bf_isabella', 'bf_lily'];
export const accent = (v: DeviceVoice) => v.startsWith('b') ? 'gb' : 'us';
export const describe = (v: DeviceVoice) => (accent(v) === 'gb' ? 'British' : 'American') + (v[1] === 'f' ? ' · Woman' : ' · Man');
export type Filter = 'Picks' | 'US' | 'UK' | 'Saved';
export const filters: Filter[] = ['Picks', 'US', 'UK', 'Saved'];
export function filtered(group: Filter, saved: DeviceVoice[]) {
  if (group === 'Picks') return featured;
  if (group === 'Saved') return saved;
  return voiceIds.filter((v) => accent(v) === (group === 'UK' ? 'gb' : 'us'));
}
/** The voice picked, by its id or its short name ("heart"). A pick that isn't a voice here reads in Heart. */
export function voiceFor(pick?: string | null): DeviceVoice {
  return voiceIds.find((v) => v === pick || v.slice(3) === pick) ?? 'af_heart';
}

// A voice needs just its own style, the shared model and the matching dictionary.
// 'speech' enumerates the complete catalog for integrity checks, never an install.
export type Pack = DeviceVoice | 'cutout';
export const pack = (type: Pack | 'speech') => assets.filter(([name]) => {
  if (name === 'model.onnx') return type === 'cutout';
  if (type === 'speech' || type === 'cutout') return type === 'speech';
  if (/^[ab][fm]_/.test(name)) return name === type + '.bin';
  return !/^(?:bart-|us_|gb_)/.test(name) || name.includes(accent(type));
}).map(([name, size, hash, base]) => ({ name, size, hash, url: base + name }));
export type Asset = ReturnType<typeof pack>[number];
export function downloadSize(v: DeviceVoice, saved: DeviceVoice[]) {
  const existing = new Set(saved.flatMap((id) => pack(id).map((a) => a.hash)));
  const bytes = pack(v).reduce((sum, a) => sum + (existing.has(a.hash) ? 0 : a.size), 0);
  return bytes ? (bytes < 1e6 ? Math.ceil(bytes / 1e3) + ' KB' : Math.ceil(bytes / 1e6) + ' MB') : 'Downloaded';
}
