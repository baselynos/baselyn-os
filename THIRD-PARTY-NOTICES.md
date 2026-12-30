# Third-party notices

After `npm ci`, regenerate with `node scripts/third-party-notices.mjs --build` on a clean core checkout. This compiles the UI and workers in a temporary folder. Without `--build` the script uses the last recorded browser package list. Check with `node scripts/third-party-notices.mjs --check`. Edit this introduction in `scripts/third-party-assets.md`. The tables follow the two npm locks, the device download manifest, the sample directory and four Python requirement lists. Python terms are recorded by version from [PyPI](https://pypi.org/) and package files in `scripts/python-licenses.json`.

**Scope.** The Git release contains source, assets and installation recipes. It doesn't contain node_modules, Python wheels or model weights. The npm tables count each locked installation path including nested versions, build tools and other platforms. The browser label marks modules reported by Vite in client and worker chunks. Unmarked packages include server dependencies, build tools and test dependencies. Static assets copied separately are described below. Optional Motion and Python tools are separate installs. Unpinned tools and hosted APIs can change independently.

**Before distributing a build** keep upstream copyright, license and NOTICE files alongside the actual components, including those inside platform binaries. Supply required source and replacement instructions. This inventory alone doesn't fulfill those obligations. REVIEW marks missing evidence. License names describe individual components and don't set the license of Baselyn OS.

## Terms that affect redistribution

- MIT, ISC, BSD, Zlib, Apache-2.0 and similar grants generally work alongside AGPL-3.0, Apache-2.0, MIT or FSL. Preserve required notices, mark changes where required and keep Apache patent terms. Where allowed, choose MIT for JSZip, BSD for node-forge and Apache for DOMPurify. Keep attribution for Motion's CC-BY-4.0 caniuse-lite.
- [MPL](https://www.mozilla.org/en-US/MPL/2.0/FAQ/) applies to covered files, including modifications. [LGPL](https://spdx.org/licenses/LGPL-3.0-only.html) libraries need their own notices, source and rights to replace or relink them. Preserve those rights under every option. Don't apply FSL restrictions to these files. Check older MPL 1.1 separately before combining with AGPL code.
- GPL-3.0 code can combine with AGPL-3.0 under section 13, with each part retaining its license. A combined GPL work cannot be distributed solely under MIT, Apache or FSL. Keep the Python speech service separate. Its phonemizer-fork and pykakasi pins are GPL, and eSpeak NG has [GPL terms](https://github.com/espeak-ng/espeak-ng). Separate tools and standalone fonts keep their own terms.
- [Remotion](https://www.remotion.dev/docs/license) has its own commercial conditions. Check the pinned 4.x packages and eligibility before using Motion for clients. Don't relicense them under any core option. NVIDIA libraries have [component-specific terms](https://docs.nvidia.com/cuda/eula/). No explicit noncommercial-only grant was identified in the locks. Unknown licenses, custom terms and missing rights are unresolved under **all** choices. In particular, ExcelJS installs buffers 0.1.1 through unzipper and binary. Its package supplies no license grant. Check before redistributing that dependency.

## Code, fonts and pictures

- Vite copies [Excalidraw fonts](https://github.com/excalidraw/excalidraw/tree/master/packages/excalidraw/fonts) from its npm package. Assistant, Cascadia Code, [Excalifont](https://plus.excalidraw.com/excalifont), Lilita One, Nunito, Virgil and Xiaolai use OFL-1.1. Comic Shanns uses MIT. REVIEW the actual Liberation subset before redistribution, as legacy releases carry GPL font terms. Fontsource supplies Barlow, Barlow Condensed, Big Shoulders Display and IBM Plex Mono under OFL-1.1. Funnel Display and Funnel Sans are included with their [OFL text](src/lib/recap/FUNNEL-OFL.txt). Retain copyright and license, respect reserved names and don't sell OFL fonts by themselves.
- Vite copies pdfjs-dist assets into public/pdfjs. Keep the adjacent license files. Adobe character maps and Foxit fonts carry BSD-style notices. Liberation fonts use GPL-2.0 with a document embedding exception. ICC profiles are CC0. OpenJPEG and its wrapper use BSD-2-Clause, JBIG2 uses BSD-style terms with an Apache-2.0 wrapper, qcms and its wrapper use MIT. QuickJS uses [MIT](https://bellard.org/quickjs/). Check the packaged evaluator's accompanying notices.
- Lucide icons use ISC with prior Feather work under MIT. Keep both notices in lucide-react/LICENSE. The six chat symbols in `src/components/SourceIcon.tsx` identify Apple, Discord, Telegram, Slack, WhatsApp and Signal. They come from Simple Icons 13.21. Its [CC0 dedication does not grant brand rights](https://github.com/simple-icons/simple-icons/blob/develop/DISCLAIMER.md).
- [Sharp's native distribution](https://github.com/lovell/sharp-libvips) includes libvips, libexif, libheif, GLib, FriBidi, librsvg, Pango and proxy-libintl under LGPL, cairo under MPL 1.1, aom under BSD and its patent license, cgif, expat, HarfBuzz, lcms, libffi, libultrahdr, libxml2 and pixman under MIT, libarchive, libimagequant, Highway and WebP under BSD, plus fontconfig, FreeType, libpng, libtiff, MozJPEG and zlib-ng under their individual terms. See the installed @img package README and versions.json for platform details. ONNX Runtime Web includes WebAssembly under [Microsoft's MIT license and third-party notices](https://github.com/microsoft/onnxruntime/blob/main/ThirdPartyNotices.txt).
- The Office implementation records its sources in [the clean-room record](docs/OFFICE-CLEAN-ROOM.md). The phone protocol comes from the companion project. Message GIFs are drawn by `scripts/generate-message-gifs.py`. REVIEW original distribution rights for the companion code, kitchen and agent illustrations, logos, sample skin and audio fixtures. No independent license for these follows from npm.

## AI provider marks

The model picker uses paths in `src/lib/maker-marks.ts`. OpenAI supplies the Blossom. Other stored shapes come from Simple Icons 16.40.0. Use only to identify the provider, preserve proportions and clear space, and avoid claims of endorsement. A provider's model license doesn't cover its logo.

| Provider | Status and conditions |
|---|---|
| [OpenAI](https://openai.com/brand/) | Standalone Blossom. Use the current artwork, preserve spacing, and don't combine it with the wordmark. |
| [Anthropic](https://assets.claude.com/f7874b435aabdaee5f836e888b4439b9b56a934b.pdf) | Requires specific permission and supplied artwork. Keep proportions and color unchanged. REVIEW this third-party path. |
| [Google](https://about.google/brand-resource-center/guidance/) | REVIEW the monochrome G against approved artwork and permission rules. Don't recolor the standard mark. |
| [Mistral AI](https://mistral.ai/brand/) | Follow the supplied asset and spacing rules. Keep the mark distinct from app branding. |
| [DeepSeek](https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html) | Section 5 limits use without permission. REVIEW before displaying the mark. |
| [Qwen](https://qwen.ai/termsservice) | REVIEW Alibaba permission for the mark. Use the name until cleared. |
| [Moonshot AI](https://www.kimi.com/user/agreement/modelUse?version=v2) | REVIEW logo rights separately from Kimi model use. Prefer text until confirmed. |
| Z.ai | REVIEW permission for the logo. No grant established for distributing the path. |
| Meta, xAI | Both disabled. Meta's path is still in source. REVIEW before redistribution. No xAI path in the picker. |

## Audio, models and services

- The bundled MP3 files are voice previews. The matching [Kokoro ONNX](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX) model and styles and [U-2-Netp](https://huggingface.co/BritishWerewolf/U-2-Netp) cutout model download separately. REVIEW sample audio rights independently of the weights. No backing music is included. The browser's misaki-js package credits Misaki code, lexicons, tagger and converted BART weights under Apache-2.0, spaCy tokenizer data and Phonemis code under MIT. See its THIRD_PARTY_NOTICES.md.
- Optional speech services use [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) and Phonon models (Apache-2.0 per the voice setup), [Chatterbox and Turbo](https://github.com/resemble-ai/chatterbox) (MIT), [Orpheus](https://huggingface.co/canopylabs/orpheus-3b-0.1-ft) (Apache-2.0 declaration, also check [Llama 3.2 terms](https://www.llama.com/llama3_2/license/)) and [SNAC 24 kHz](https://huggingface.co/hubertsiuzdak/snac_24khz) (MIT). Voice permissions remain separate.
- Optional image tools install FastAPI (MIT), Uvicorn (BSD-3-Clause), python-multipart (Apache-2.0), Pillow (MIT-CMU), rembg (MIT), ONNX Runtime GPU 1.22.0 (MIT) and NVIDIA CUDA/cuDNN packages. [BiRefNet](https://huggingface.co/ZhengPeng7/BiRefNet) and Lite use MIT. Check the specific IS-Net and U²-Net conversions before redistributing. The calendar helper imports google-auth and google-api-python-client (Apache-2.0). Python itself uses PSF terms.
- External services and tools include [Hermes Agent](https://github.com/NousResearch/hermes-agent) (MIT), [ACE-Step 1.5](https://github.com/ACE-Step/ACE-Step-1.5) (MIT), ComfyUI (GPL-3.0), [Wan 2.2 5B](https://huggingface.co/Wan-AI/Wan2.2-TI2V-5B) (Apache-2.0) and [LTX-2.5](https://huggingface.co/Lightricks/LTX-2.5) (custom community terms). Check the version installed for FFmpeg (LGPL or GPL depending on build), yt-dlp (Unlicense for source, packaged binaries vary), Chromium (BSD and third-party terms), [HyperFrames](https://github.com/heygen-com/hyperframes), [GSAP](https://gsap.com/community/standard-license/) (custom), Ollama (MIT), faster-whisper (MIT) and model CLIs. These executables and third-party accounts are outside the source release.

## Device downloads (40)

| File | Source | Terms | Bundled sample |
| --- | --- | --- | --- |
| bart-us.bin | misaki-js | Apache-2.0 | — |
| bart-us.json | misaki-js | Apache-2.0 | — |
| model.onnx | U-2-Netp | Apache-2.0 | — |
| model_quantized.onnx | Kokoro ONNX | Apache-2.0 | — |
| spacy-tokenizer.json | misaki-js | MIT | — |
| tagger.json | misaki-js | Apache-2.0 | — |
| us_gold.json | misaki-js | Apache-2.0 | — |
| us_silver.json | misaki-js | Apache-2.0 | — |
| bart-gb.bin | misaki-js | Apache-2.0 | — |
| bart-gb.json | misaki-js | Apache-2.0 | — |
| gb_gold.json | misaki-js | Apache-2.0 | — |
| gb_silver.json | misaki-js | Apache-2.0 | — |
| af_alloy.bin | Kokoro ONNX | Apache-2.0 | af_alloy.mp3 |
| af_aoede.bin | Kokoro ONNX | Apache-2.0 | af_aoede.mp3 |
| af_bella.bin | Kokoro ONNX | Apache-2.0 | af_bella.mp3 |
| af_heart.bin | Kokoro ONNX | Apache-2.0 | af_heart.mp3 |
| af_jessica.bin | Kokoro ONNX | Apache-2.0 | af_jessica.mp3 |
| af_kore.bin | Kokoro ONNX | Apache-2.0 | af_kore.mp3 |
| af_nicole.bin | Kokoro ONNX | Apache-2.0 | af_nicole.mp3 |
| af_nova.bin | Kokoro ONNX | Apache-2.0 | af_nova.mp3 |
| af_river.bin | Kokoro ONNX | Apache-2.0 | af_river.mp3 |
| af_sarah.bin | Kokoro ONNX | Apache-2.0 | af_sarah.mp3 |
| af_sky.bin | Kokoro ONNX | Apache-2.0 | af_sky.mp3 |
| am_adam.bin | Kokoro ONNX | Apache-2.0 | am_adam.mp3 |
| am_echo.bin | Kokoro ONNX | Apache-2.0 | am_echo.mp3 |
| am_eric.bin | Kokoro ONNX | Apache-2.0 | am_eric.mp3 |
| am_fenrir.bin | Kokoro ONNX | Apache-2.0 | am_fenrir.mp3 |
| am_liam.bin | Kokoro ONNX | Apache-2.0 | am_liam.mp3 |
| am_michael.bin | Kokoro ONNX | Apache-2.0 | am_michael.mp3 |
| am_onyx.bin | Kokoro ONNX | Apache-2.0 | am_onyx.mp3 |
| am_puck.bin | Kokoro ONNX | Apache-2.0 | am_puck.mp3 |
| am_santa.bin | Kokoro ONNX | Apache-2.0 | am_santa.mp3 |
| bf_alice.bin | Kokoro ONNX | Apache-2.0 | bf_alice.mp3 |
| bf_emma.bin | Kokoro ONNX | Apache-2.0 | bf_emma.mp3 |
| bf_isabella.bin | Kokoro ONNX | Apache-2.0 | bf_isabella.mp3 |
| bf_lily.bin | Kokoro ONNX | Apache-2.0 | bf_lily.mp3 |
| bm_daniel.bin | Kokoro ONNX | Apache-2.0 | bm_daniel.mp3 |
| bm_fable.bin | Kokoro ONNX | Apache-2.0 | bm_fable.mp3 |
| bm_george.bin | Kokoro ONNX | Apache-2.0 | bm_george.mp3 |
| bm_lewis.bin | Kokoro ONNX | Apache-2.0 | bm_lewis.mp3 |

## Core npm lock (682)

| Package | Version | License | Install |
| --- | --- | --- | --- |
| @antfu/install-pkg | 2.1.0 | MIT | transitive, dev |
| @babel/runtime | 7.29.7 | MIT | transitive, browser |
| @braintree/sanitize-url | 6.0.2 | MIT | transitive, browser |
| @cantoo/pdf-lib | 2.11.1 | MIT | direct, browser |
| @chevrotain/cst-dts-gen | 11.0.3 | Apache-2.0 | transitive, dev |
| @chevrotain/gast | 11.0.3 | Apache-2.0 | transitive, dev |
| @chevrotain/regexp-to-ast | 11.0.3 | Apache-2.0 | transitive, dev |
| @chevrotain/types | 11.0.3 | Apache-2.0 | transitive, dev |
| @chevrotain/utils | 11.0.3 | Apache-2.0 | transitive, dev |
| @emnapi/core | 1.11.3 | MIT | transitive, optional |
| @emnapi/runtime | 1.11.3 | MIT | transitive, optional |
| @emnapi/wasi-threads | 1.2.3 | MIT | transitive, optional |
| @excalidraw/excalidraw | 0.18.1 | MIT | direct, browser |
| @radix-ui/primitive | 1.0.0 | MIT | transitive, browser |
| @radix-ui/react-tabs | 1.0.2 | MIT | transitive, browser |
| @radix-ui/react-context | 1.0.0 | MIT | transitive, browser |
| @radix-ui/react-direction | 1.0.0 | MIT | transitive, browser |
| @radix-ui/react-id | 1.0.0 | MIT | transitive, browser |
| @radix-ui/react-use-layout-effect | 1.0.0 | MIT | transitive, browser |
| @radix-ui/react-presence | 1.0.0 | MIT | transitive, browser |
| @radix-ui/react-compose-refs | 1.0.0 | MIT | transitive, browser |
| @radix-ui/react-use-layout-effect | 1.0.0 | MIT | transitive, browser |
| @radix-ui/react-primitive | 1.0.1 | MIT | transitive, browser |
| @radix-ui/react-slot | 1.0.1 | MIT | transitive, browser |
| @radix-ui/react-compose-refs | 1.0.0 | MIT | transitive, browser |
| @radix-ui/react-roving-focus | 1.0.2 | MIT | transitive, browser |
| @radix-ui/react-collection | 1.0.1 | MIT | transitive, browser |
| @radix-ui/react-slot | 1.0.1 | MIT | transitive, browser |
| @radix-ui/react-compose-refs | 1.0.0 | MIT | transitive, browser |
| @radix-ui/react-use-callback-ref | 1.0.0 | MIT | transitive, browser |
| @radix-ui/react-use-controllable-state | 1.0.0 | MIT | transitive, browser |
| @radix-ui/react-use-callback-ref | 1.0.0 | MIT | transitive, browser |
| chokidar | 3.6.0 | MIT | transitive, dev |
| immutable | 4.3.9 | MIT | transitive, dev |
| nanoid | 3.3.3 | MIT | transitive, browser |
| perfect-freehand | 1.2.0 | MIT | transitive, browser |
| picomatch | 2.3.2 | MIT | transitive, dev |
| readdirp | 3.6.0 | MIT | transitive, dev |
| sass | 1.51.0 | MIT | transitive, dev |
| @excalidraw/laser-pointer | 1.3.1 | MIT | transitive, browser |
| @excalidraw/markdown-to-text | 0.1.2 | MIT | transitive, browser |
| @excalidraw/mermaid-to-excalidraw | 2.2.2 | MIT | direct, browser |
| nanoid | 4.0.2 | MIT | transitive, browser |
| @excalidraw/random-username | 1.1.0 | MIT | transitive, dev |
| @fast-csv/format | 4.3.5 | MIT | transitive, dev |
| @types/node | 14.18.63 | MIT | transitive, dev |
| @fast-csv/parse | 4.3.6 | MIT | transitive, dev |
| @types/node | 14.18.63 | MIT | transitive, dev |
| @floating-ui/core | 1.8.0 | MIT | transitive, browser |
| @floating-ui/dom | 1.8.0 | MIT | transitive, browser |
| @floating-ui/react-dom | 2.1.9 | MIT | transitive, browser |
| @floating-ui/utils | 0.2.12 | MIT | transitive, browser |
| @fontsource/barlow | 5.3.0 | OFL-1.1 | direct, browser |
| @fontsource/barlow-condensed | 5.3.0 | OFL-1.1 | direct, browser |
| @fontsource/big-shoulders-display | 5.3.0 | OFL-1.1 | direct, browser |
| @fontsource/ibm-plex-mono | 5.3.0 | OFL-1.1 | direct, browser |
| @formulajs/formulajs | 4.6.1 | MIT | direct, browser |
| @iconify/types | 2.0.0 | MIT | transitive, dev |
| @iconify/utils | 3.1.7 | MIT | transitive, browser |
| @img/colour | 1.1.0 | MIT | transitive |
| @img/sharp-darwin-arm64 | 0.35.5 | Apache-2.0 | transitive, optional |
| @img/sharp-darwin-x64 | 0.35.5 | Apache-2.0 | transitive, optional |
| @img/sharp-freebsd-wasm32 | 0.35.5 | Apache-2.0 | transitive, optional |
| @img/sharp-libvips-darwin-arm64 | 1.3.4 | LGPL-3.0-or-later | transitive, optional |
| @img/sharp-libvips-darwin-x64 | 1.3.4 | LGPL-3.0-or-later | transitive, optional |
| @img/sharp-libvips-linux-arm | 1.3.4 | LGPL-3.0-or-later | transitive, optional |
| @img/sharp-libvips-linux-arm64 | 1.3.4 | LGPL-3.0-or-later | transitive, optional |
| @img/sharp-libvips-linux-ppc64 | 1.3.4 | LGPL-3.0-or-later | transitive, optional |
| @img/sharp-libvips-linux-riscv64 | 1.3.4 | LGPL-3.0-or-later | transitive, optional |
| @img/sharp-libvips-linux-s390x | 1.3.4 | LGPL-3.0-or-later | transitive, optional |
| @img/sharp-libvips-linux-x64 | 1.3.4 | LGPL-3.0-or-later | transitive, optional |
| @img/sharp-libvips-linuxmusl-arm64 | 1.3.4 | LGPL-3.0-or-later | transitive, optional |
| @img/sharp-libvips-linuxmusl-x64 | 1.3.4 | LGPL-3.0-or-later | transitive, optional |
| @img/sharp-linux-arm | 0.35.5 | Apache-2.0 | transitive, optional |
| @img/sharp-linux-arm64 | 0.35.5 | Apache-2.0 | transitive, optional |
| @img/sharp-linux-ppc64 | 0.35.5 | Apache-2.0 | transitive, optional |
| @img/sharp-linux-riscv64 | 0.35.5 | Apache-2.0 | transitive, optional |
| @img/sharp-linux-s390x | 0.35.5 | Apache-2.0 | transitive, optional |
| @img/sharp-linux-x64 | 0.35.5 | Apache-2.0 | transitive, optional |
| @img/sharp-linuxmusl-arm64 | 0.35.5 | Apache-2.0 | transitive, optional |
| @img/sharp-linuxmusl-x64 | 0.35.5 | Apache-2.0 | transitive, optional |
| @img/sharp-wasm32 | 0.35.5 | Apache-2.0 AND LGPL-3.0-or-later AND MIT | transitive, optional |
| @img/sharp-webcontainers-wasm32 | 0.35.5 | Apache-2.0 | transitive, optional |
| @img/sharp-win32-arm64 | 0.35.5 | Apache-2.0 AND LGPL-3.0-or-later | transitive, optional |
| @img/sharp-win32-ia32 | 0.35.5 | Apache-2.0 AND LGPL-3.0-or-later | transitive, optional |
| @img/sharp-win32-x64 | 0.35.5 | Apache-2.0 AND LGPL-3.0-or-later | transitive, optional |
| @mermaid-js/parser | 0.6.3 | MIT | transitive, dev |
| @napi-rs/canvas | 1.0.9 | MIT | transitive, dev, optional |
| @napi-rs/canvas-android-arm64 | 1.0.9 | MIT | transitive, dev, optional |
| @napi-rs/canvas-darwin-arm64 | 1.0.9 | MIT | transitive, dev, optional |
| @napi-rs/canvas-darwin-x64 | 1.0.9 | MIT | transitive, dev, optional |
| @napi-rs/canvas-linux-arm-gnueabihf | 1.0.9 | MIT | transitive, dev, optional |
| @napi-rs/canvas-linux-arm64-gnu | 1.0.9 | MIT | transitive, dev, optional |
| @napi-rs/canvas-linux-arm64-musl | 1.0.9 | MIT | transitive, dev, optional |
| @napi-rs/canvas-linux-riscv64-gnu | 1.0.9 | MIT | transitive, dev, optional |
| @napi-rs/canvas-linux-x64-gnu | 1.0.9 | MIT | transitive, dev, optional |
| @napi-rs/canvas-linux-x64-musl | 1.0.9 | MIT | transitive, dev, optional |
| @napi-rs/canvas-win32-arm64-msvc | 1.0.9 | MIT | transitive, dev, optional |
| @napi-rs/canvas-win32-x64-msvc | 1.0.9 | MIT | transitive, dev, optional |
| @napi-rs/wasm-runtime | 1.2.4 | MIT | transitive, optional |
| @neplex/vectorizer | 0.1.0 | MIT | direct |
| @neplex/vectorizer-android-arm-eabi | 0.1.0 | MIT | transitive, optional |
| @neplex/vectorizer-android-arm64 | 0.1.0 | MIT | transitive, optional |
| @neplex/vectorizer-darwin-arm64 | 0.1.0 | MIT | transitive, optional |
| @neplex/vectorizer-darwin-x64 | 0.1.0 | MIT | transitive, optional |
| @neplex/vectorizer-freebsd-x64 | 0.1.0 | MIT | transitive, optional |
| @neplex/vectorizer-linux-arm-gnueabihf | 0.1.0 | MIT | transitive, optional |
| @neplex/vectorizer-linux-arm64-gnu | 0.1.0 | MIT | transitive, optional |
| @neplex/vectorizer-linux-arm64-musl | 0.1.0 | MIT | transitive, optional |
| @neplex/vectorizer-linux-x64-gnu | 0.1.0 | MIT | transitive, optional |
| @neplex/vectorizer-linux-x64-musl | 0.1.0 | MIT | transitive, optional |
| @neplex/vectorizer-wasm32-wasi | 0.1.0 | MIT | transitive, optional |
| @neplex/vectorizer-win32-arm64-msvc | 0.1.0 | MIT | transitive, optional |
| @neplex/vectorizer-win32-ia32-msvc | 0.1.0 | MIT | transitive, optional |
| @neplex/vectorizer-win32-x64-msvc | 0.1.0 | MIT | transitive, optional |
| commander | 14.0.3 | MIT | transitive |
| @noble/hashes | 1.8.0 | MIT | direct, browser |
| @oxc-parser/binding-android-arm-eabi | 0.156.0 | MIT | transitive, dev, optional |
| @oxc-parser/binding-android-arm64 | 0.156.0 | MIT | transitive, dev, optional |
| @oxc-parser/binding-darwin-arm64 | 0.156.0 | MIT | transitive, dev, optional |
| @oxc-parser/binding-darwin-x64 | 0.156.0 | MIT | transitive, dev, optional |
| @oxc-parser/binding-freebsd-x64 | 0.156.0 | MIT | transitive, dev, optional |
| @oxc-parser/binding-linux-arm-gnueabihf | 0.156.0 | MIT | transitive, dev, optional |
| @oxc-parser/binding-linux-arm-musleabihf | 0.156.0 | MIT | transitive, dev, optional |
| @oxc-parser/binding-linux-arm64-gnu | 0.156.0 | MIT | transitive, dev, optional |
| @oxc-parser/binding-linux-arm64-musl | 0.156.0 | MIT | transitive, dev, optional |
| @oxc-parser/binding-linux-ppc64-gnu | 0.156.0 | MIT | transitive, dev, optional |
| @oxc-parser/binding-linux-riscv64-gnu | 0.156.0 | MIT | transitive, dev, optional |
| @oxc-parser/binding-linux-riscv64-musl | 0.156.0 | MIT | transitive, dev, optional |
| @oxc-parser/binding-linux-s390x-gnu | 0.156.0 | MIT | transitive, dev, optional |
| @oxc-parser/binding-linux-x64-gnu | 0.156.0 | MIT | transitive, dev, optional |
| @oxc-parser/binding-linux-x64-musl | 0.156.0 | MIT | transitive, dev, optional |
| @oxc-parser/binding-openharmony-arm64 | 0.156.0 | MIT | transitive, dev, optional |
| @oxc-parser/binding-win32-arm64-msvc | 0.156.0 | MIT | transitive, dev, optional |
| @oxc-parser/binding-win32-ia32-msvc | 0.156.0 | MIT | transitive, dev, optional |
| @oxc-parser/binding-win32-x64-msvc | 0.156.0 | MIT | transitive, dev, optional |
| @oxc-project/types | 0.151.0 | MIT | transitive, dev |
| @oxc-resolver/binding-android-arm-eabi | 11.24.2 | MIT | transitive, dev, optional |
| @oxc-resolver/binding-android-arm64 | 11.24.2 | MIT | transitive, dev, optional |
| @oxc-resolver/binding-darwin-arm64 | 11.24.2 | MIT | transitive, dev, optional |
| @oxc-resolver/binding-darwin-x64 | 11.24.2 | MIT | transitive, dev, optional |
| @oxc-resolver/binding-freebsd-x64 | 11.24.2 | MIT | transitive, dev, optional |
| @oxc-resolver/binding-linux-arm-gnueabihf | 11.24.2 | MIT | transitive, dev, optional |
| @oxc-resolver/binding-linux-arm-musleabihf | 11.24.2 | MIT | transitive, dev, optional |
| @oxc-resolver/binding-linux-arm64-gnu | 11.24.2 | MIT | transitive, dev, optional |
| @oxc-resolver/binding-linux-arm64-musl | 11.24.2 | MIT | transitive, dev, optional |
| @oxc-resolver/binding-linux-ppc64-gnu | 11.24.2 | MIT | transitive, dev, optional |
| @oxc-resolver/binding-linux-riscv64-gnu | 11.24.2 | MIT | transitive, dev, optional |
| @oxc-resolver/binding-linux-riscv64-musl | 11.24.2 | MIT | transitive, dev, optional |
| @oxc-resolver/binding-linux-s390x-gnu | 11.24.2 | MIT | transitive, dev, optional |
| @oxc-resolver/binding-linux-x64-gnu | 11.24.2 | MIT | transitive, dev, optional |
| @oxc-resolver/binding-linux-x64-musl | 11.24.2 | MIT | transitive, dev, optional |
| @oxc-resolver/binding-openharmony-arm64 | 11.24.2 | MIT | transitive, dev, optional |
| @oxc-resolver/binding-wasm32-wasi | 11.24.2 | MIT | transitive, dev, optional |
| @emnapi/core | 1.11.2 | MIT | transitive, dev, optional |
| @emnapi/runtime | 1.11.2 | MIT | transitive, dev, optional |
| @emnapi/wasi-threads | 1.2.2 | MIT | transitive, dev, optional |
| @oxc-resolver/binding-win32-arm64-msvc | 11.24.2 | MIT | transitive, dev, optional |
| @oxc-resolver/binding-win32-x64-msvc | 11.24.2 | MIT | transitive, dev, optional |
| @oxlint/binding-android-arm-eabi | 1.93.0 | MIT | transitive, dev, optional |
| @oxlint/binding-android-arm64 | 1.93.0 | MIT | transitive, dev, optional |
| @oxlint/binding-darwin-arm64 | 1.93.0 | MIT | transitive, dev, optional |
| @oxlint/binding-darwin-x64 | 1.93.0 | MIT | transitive, dev, optional |
| @oxlint/binding-freebsd-x64 | 1.93.0 | MIT | transitive, dev, optional |
| @oxlint/binding-linux-arm-gnueabihf | 1.93.0 | MIT | transitive, dev, optional |
| @oxlint/binding-linux-arm-musleabihf | 1.93.0 | MIT | transitive, dev, optional |
| @oxlint/binding-linux-arm64-gnu | 1.93.0 | MIT | transitive, dev, optional |
| @oxlint/binding-linux-arm64-musl | 1.93.0 | MIT | transitive, dev, optional |
| @oxlint/binding-linux-ppc64-gnu | 1.93.0 | MIT | transitive, dev, optional |
| @oxlint/binding-linux-riscv64-gnu | 1.93.0 | MIT | transitive, dev, optional |
| @oxlint/binding-linux-riscv64-musl | 1.93.0 | MIT | transitive, dev, optional |
| @oxlint/binding-linux-s390x-gnu | 1.93.0 | MIT | transitive, dev, optional |
| @oxlint/binding-linux-x64-gnu | 1.93.0 | MIT | transitive, dev, optional |
| @oxlint/binding-linux-x64-musl | 1.93.0 | MIT | transitive, dev, optional |
| @oxlint/binding-openharmony-arm64 | 1.93.0 | MIT | transitive, dev, optional |
| @oxlint/binding-win32-arm64-msvc | 1.93.0 | MIT | transitive, dev, optional |
| @oxlint/binding-win32-ia32-msvc | 1.93.0 | MIT | transitive, dev, optional |
| @oxlint/binding-win32-x64-msvc | 1.93.0 | MIT | transitive, dev, optional |
| @protobufjs/aspromise | 1.1.2 | BSD-3-Clause | transitive |
| @protobufjs/base64 | 1.1.2 | BSD-3-Clause | transitive |
| @protobufjs/codegen | 2.0.5 | BSD-3-Clause | transitive |
| @protobufjs/eventemitter | 1.1.1 | BSD-3-Clause | transitive |
| @protobufjs/fetch | 1.1.1 | BSD-3-Clause | transitive |
| @protobufjs/float | 1.0.2 | BSD-3-Clause | transitive |
| @protobufjs/path | 1.1.2 | BSD-3-Clause | transitive |
| @protobufjs/pool | 1.1.0 | BSD-3-Clause | transitive |
| @protobufjs/utf8 | 1.1.2 | BSD-3-Clause | transitive |
| @radix-ui/primitive | 1.1.1 | MIT | transitive, browser |
| @radix-ui/react-arrow | 1.1.2 | MIT | transitive, browser |
| @radix-ui/react-compose-refs | 1.1.1 | MIT | transitive, browser |
| @radix-ui/react-context | 1.1.1 | MIT | transitive, browser |
| @radix-ui/react-dismissable-layer | 1.1.5 | MIT | transitive, browser |
| @radix-ui/react-focus-guards | 1.1.1 | MIT | transitive, browser |
| @radix-ui/react-focus-scope | 1.1.2 | MIT | transitive, browser |
| @radix-ui/react-id | 1.1.0 | MIT | transitive, browser |
| @radix-ui/react-popover | 1.1.6 | MIT | transitive, browser |
| @radix-ui/react-popper | 1.2.2 | MIT | transitive, browser |
| @radix-ui/react-portal | 1.1.4 | MIT | transitive, browser |
| @radix-ui/react-presence | 1.1.2 | MIT | transitive, browser |
| @radix-ui/react-primitive | 2.0.2 | MIT | transitive, browser |
| @radix-ui/react-slot | 1.1.2 | MIT | transitive, browser |
| @radix-ui/react-use-callback-ref | 1.1.0 | MIT | transitive, browser |
| @radix-ui/react-use-controllable-state | 1.1.0 | MIT | transitive, browser |
| @radix-ui/react-use-escape-keydown | 1.1.0 | MIT | transitive, browser |
| @radix-ui/react-use-layout-effect | 1.1.0 | MIT | transitive, browser |
| @radix-ui/react-use-rect | 1.1.0 | MIT | transitive, dev |
| @radix-ui/react-use-size | 1.1.0 | MIT | transitive, browser |
| @radix-ui/rect | 1.1.0 | MIT | transitive, dev |
| @rolldown/binding-android-arm-eabi | 1.2.11 | MIT | transitive, dev, optional |
| @rolldown/binding-android-arm64 | 1.2.11 | MIT | transitive, dev, optional |
| @rolldown/binding-darwin-arm64 | 1.2.11 | MIT | transitive, dev, optional |
| @rolldown/binding-darwin-x64 | 1.2.11 | MIT | transitive, dev, optional |
| @rolldown/binding-freebsd-x64 | 1.2.11 | MIT | transitive, dev, optional |
| @rolldown/binding-linux-arm-gnueabihf | 1.2.11 | MIT | transitive, dev, optional |
| @rolldown/binding-linux-arm64-gnu | 1.2.11 | MIT | transitive, dev, optional |
| @rolldown/binding-linux-arm64-musl | 1.2.11 | MIT | transitive, dev, optional |
| @rolldown/binding-linux-ppc64-gnu | 1.2.11 | MIT | transitive, dev, optional |
| @rolldown/binding-linux-s390x-gnu | 1.2.11 | MIT | transitive, dev, optional |
| @rolldown/binding-linux-x64-gnu | 1.2.11 | MIT | transitive, dev, optional |
| @rolldown/binding-linux-x64-musl | 1.2.11 | MIT | transitive, dev, optional |
| @rolldown/binding-openharmony-arm64 | 1.2.11 | MIT | transitive, dev, optional |
| @rolldown/binding-win32-arm64-msvc | 1.2.11 | MIT | transitive, dev, optional |
| @rolldown/binding-win32-x64-msvc | 1.2.11 | MIT | transitive, dev, optional |
| @rolldown/pluginutils | 1.0.1 | MIT | transitive, dev |
| @tiptap/core | 3.31.3 | MIT | transitive, browser |
| @tiptap/extension-blockquote | 3.31.3 | MIT | transitive, browser |
| @tiptap/extension-bold | 3.31.3 | MIT | transitive, browser |
| @tiptap/extension-bubble-menu | 3.31.3 | MIT | transitive, dev, optional |
| @tiptap/extension-bullet-list | 3.31.3 | MIT | transitive, dev |
| @tiptap/extension-code | 3.31.3 | MIT | transitive, browser |
| @tiptap/extension-code-block | 3.31.3 | MIT | transitive, browser |
| @tiptap/extension-document | 3.31.3 | MIT | transitive, browser |
| @tiptap/extension-dropcursor | 3.31.3 | MIT | transitive, dev |
| @tiptap/extension-floating-menu | 3.31.3 | MIT | transitive, dev, optional |
| @tiptap/extension-gapcursor | 3.31.3 | MIT | transitive, dev |
| @tiptap/extension-hard-break | 3.31.3 | MIT | transitive, browser |
| @tiptap/extension-heading | 3.31.3 | MIT | transitive, browser |
| @tiptap/extension-highlight | 3.31.3 | MIT | direct, browser |
| @tiptap/extension-horizontal-rule | 3.31.3 | MIT | transitive, browser |
| @tiptap/extension-image | 3.31.3 | MIT | direct, browser |
| @tiptap/extension-italic | 3.31.3 | MIT | transitive, browser |
| @tiptap/extension-link | 3.31.3 | MIT | transitive, browser |
| @tiptap/extension-list | 3.31.3 | MIT | transitive, browser |
| @tiptap/extension-list-item | 3.31.3 | MIT | transitive, dev |
| @tiptap/extension-list-keymap | 3.31.3 | MIT | transitive, dev |
| @tiptap/extension-ordered-list | 3.31.3 | MIT | transitive, dev |
| @tiptap/extension-paragraph | 3.31.3 | MIT | transitive, browser |
| @tiptap/extension-strike | 3.31.3 | MIT | transitive, browser |
| @tiptap/extension-subscript | 3.31.3 | MIT | direct, browser |
| @tiptap/extension-superscript | 3.31.3 | MIT | direct, browser |
| @tiptap/extension-table | 3.31.3 | MIT | direct, browser |
| @tiptap/extension-text | 3.31.3 | MIT | transitive, browser |
| @tiptap/extension-text-style | 3.31.3 | MIT | direct, browser |
| @tiptap/extension-underline | 3.31.3 | MIT | transitive, browser |
| @tiptap/extensions | 3.31.3 | MIT | transitive, browser |
| @tiptap/pm | 3.31.3 | MIT | direct, browser |
| @tiptap/react | 3.31.3 | MIT | direct, browser |
| @tiptap/starter-kit | 3.31.3 | MIT | direct, browser |
| @tybys/wasm-util | 0.10.4 | MIT | transitive, optional |
| @types/d3 | 7.4.3 | MIT | transitive, dev |
| @types/d3-array | 3.2.2 | MIT | transitive, dev |
| @types/d3-axis | 3.0.6 | MIT | transitive, dev |
| @types/d3-brush | 3.0.6 | MIT | transitive, dev |
| @types/d3-chord | 3.0.6 | MIT | transitive, dev |
| @types/d3-color | 3.1.3 | MIT | transitive, dev |
| @types/d3-contour | 3.0.6 | MIT | transitive, dev |
| @types/d3-delaunay | 6.0.4 | MIT | transitive, dev |
| @types/d3-dispatch | 3.0.7 | MIT | transitive, dev |
| @types/d3-drag | 3.0.7 | MIT | transitive, dev |
| @types/d3-dsv | 3.0.7 | MIT | transitive, dev |
| @types/d3-ease | 3.0.2 | MIT | transitive, dev |
| @types/d3-fetch | 3.0.7 | MIT | transitive, dev |
| @types/d3-force | 3.0.10 | MIT | transitive, dev |
| @types/d3-format | 3.0.4 | MIT | transitive, dev |
| @types/d3-geo | 3.1.1 | MIT | transitive, dev |
| @types/d3-hierarchy | 3.1.7 | MIT | transitive, dev |
| @types/d3-interpolate | 3.0.4 | MIT | transitive, dev |
| @types/d3-path | 3.1.1 | MIT | transitive, dev |
| @types/d3-polygon | 3.0.2 | MIT | transitive, dev |
| @types/d3-quadtree | 3.0.6 | MIT | transitive, dev |
| @types/d3-random | 3.0.4 | MIT | transitive, dev |
| @types/d3-scale | 4.0.9 | MIT | transitive, dev |
| @types/d3-scale-chromatic | 3.1.0 | MIT | transitive, dev |
| @types/d3-selection | 3.0.12 | MIT | transitive, dev |
| @types/d3-shape | 3.2.0 | MIT | transitive, dev |
| @types/d3-time | 3.0.4 | MIT | transitive, dev |
| @types/d3-time-format | 4.0.3 | MIT | transitive, dev |
| @types/d3-timer | 3.0.2 | MIT | transitive, dev |
| @types/d3-transition | 3.0.9 | MIT | transitive, dev |
| @types/d3-zoom | 3.0.8 | MIT | transitive, dev |
| @types/geojson | 7946.0.16 | MIT | transitive, dev |
| @types/node | 24.19.0 | MIT | direct |
| @types/node-forge | 1.3.14 | MIT | direct, dev |
| @types/pg | 8.23.1 | MIT | direct, dev |
| @types/react | 19.3.0 | MIT | direct, dev |
| @types/react-dom | 19.3.0 | MIT | direct, dev |
| @types/trusted-types | 2.0.7 | MIT | transitive, dev, optional |
| @types/use-sync-external-store | 0.0.6 | MIT | transitive, dev |
| @types/ws | 8.18.1 | MIT | direct, dev |
| @upsetjs/venn.js | 2.0.0 | MIT | transitive, browser |
| @vitejs/plugin-react | 6.1.1 | MIT | direct, dev |
| @xterm/addon-fit | 0.11.0 | MIT | direct, browser |
| @xterm/addon-web-links | 0.12.0 | MIT | direct, browser |
| @xterm/xterm | 6.0.0 | MIT | direct, browser |
| ansi-regex | 5.0.1 | MIT | transitive, dev |
| ansi-styles | 4.3.0 | MIT | transitive, dev |
| anymatch | 3.1.3 | ISC | transitive, dev |
| picomatch | 2.3.2 | MIT | transitive, dev |
| archiver | 5.3.2 | MIT | transitive, dev |
| archiver-utils | 2.1.0 | MIT | transitive, dev |
| readable-stream | 2.3.8 | MIT | transitive, dev |
| safe-buffer | 5.1.2 | MIT | transitive, dev |
| string_decoder | 1.1.1 | MIT | transitive, dev |
| aria-hidden | 1.2.6 | MIT | transitive, browser |
| async | 3.2.6 | MIT | transitive, dev |
| balanced-match | 1.0.2 | MIT | transitive, dev |
| base64-js | 1.5.1 | MIT | transitive, dev |
| bessel | 1.0.2 | Apache-2.0 | transitive, browser |
| big-integer | 1.6.52 | Unlicense | transitive, dev |
| binary | 0.3.0 | MIT | transitive, dev |
| binary-extensions | 2.3.0 | MIT | transitive, dev |
| bl | 4.1.0 | MIT | transitive, dev |
| bluebird | 3.4.7 | MIT | transitive, dev |
| brace-expansion | 1.1.21 | MIT | transitive, dev |
| braces | 3.0.3 | MIT | transitive, dev |
| browser-fs-access | 0.29.1 | Apache-2.0 | transitive, browser |
| buffer | 5.7.1 | MIT | transitive, dev |
| buffer-crc32 | 0.2.13 | MIT | transitive, dev |
| buffer-indexof-polyfill | 1.0.2 | MIT | transitive, dev |
| buffers | 0.1.1 | REVIEW — no grant found in package | transitive, dev |
| canvas-roundrect-polyfill | 0.0.1 | MIT | transitive, browser |
| chainsaw | 0.1.0 | MIT/X11 | transitive, dev |
| chalk | 4.1.2 | MIT | transitive, dev |
| supports-color | 7.2.0 | MIT | transitive, dev |
| chevrotain | 11.0.3 | Apache-2.0 | transitive, dev |
| chevrotain-allstar | 0.3.1 | MIT | transitive, dev |
| cliui | 8.0.1 | ISC | transitive, dev |
| clsx | 1.1.1 | MIT | transitive, browser |
| color-convert | 2.0.1 | MIT | transitive, dev |
| color-name | 1.1.4 | MIT | transitive, dev |
| commander | 7.2.0 | MIT | transitive, dev |
| compress-commons | 4.1.2 | MIT | transitive, dev |
| concat-map | 0.0.1 | MIT | transitive, dev |
| concurrently | 9.2.5 | MIT | direct, dev |
| core-util-is | 1.0.3 | MIT | transitive, dev |
| cose-base | 1.0.3 | MIT | transitive, browser |
| crc-32 | 0.3.0 | Apache-2.0 | transitive, browser |
| crc32-stream | 4.0.3 | MIT | transitive, dev |
| crc-32 | 1.2.2 | Apache-2.0 | transitive, dev |
| cross-env | 7.0.3 | MIT | transitive, dev |
| cross-spawn | 7.0.6 | MIT | transitive, dev |
| csstype | 3.2.3 | MIT | transitive, dev |
| culori | 4.0.2 | MIT | transitive, browser |
| cytoscape | 3.34.3 | MIT | transitive, browser |
| cytoscape-cose-bilkent | 4.1.0 | MIT | transitive, browser |
| cytoscape-fcose | 2.2.0 | MIT | transitive, browser |
| cose-base | 2.2.0 | MIT | transitive, browser |
| layout-base | 2.0.1 | MIT | transitive, browser |
| d3 | 7.9.0 | ISC | transitive, browser |
| d3-array | 3.2.4 | ISC | transitive, browser |
| d3-axis | 3.0.0 | ISC | transitive, browser |
| d3-brush | 3.0.0 | ISC | transitive, browser |
| d3-chord | 3.0.1 | ISC | transitive, dev |
| d3-color | 3.1.0 | ISC | transitive, browser |
| d3-contour | 4.0.2 | ISC | transitive, dev |
| d3-delaunay | 6.0.4 | ISC | transitive, dev |
| d3-dispatch | 3.0.1 | ISC | transitive, browser |
| d3-drag | 3.0.0 | ISC | transitive, dev |
| d3-dsv | 3.0.1 | ISC | transitive, dev |
| d3-ease | 3.0.1 | BSD-3-Clause | transitive, browser |
| d3-fetch | 3.0.1 | ISC | transitive, dev |
| d3-force | 3.0.0 | ISC | transitive, dev |
| d3-format | 3.1.2 | ISC | transitive, browser |
| d3-geo | 3.1.1 | ISC | transitive, dev |
| d3-hierarchy | 3.1.2 | ISC | transitive, browser |
| d3-interpolate | 3.0.1 | ISC | transitive, browser |
| d3-path | 3.1.0 | ISC | transitive, browser |
| d3-polygon | 3.0.1 | ISC | transitive, dev |
| d3-quadtree | 3.0.1 | ISC | transitive, dev |
| d3-random | 3.0.1 | ISC | transitive, dev |
| d3-sankey | 0.12.3 | BSD-3-Clause | transitive, browser |
| d3-array | 2.12.1 | BSD-3-Clause | transitive, browser |
| d3-path | 1.0.9 | BSD-3-Clause | transitive, browser |
| d3-shape | 1.3.7 | BSD-3-Clause | transitive, browser |
| internmap | 1.0.1 | ISC | transitive, dev |
| d3-scale | 4.0.2 | ISC | transitive, browser |
| d3-scale-chromatic | 3.1.0 | ISC | transitive, browser |
| d3-selection | 3.0.0 | ISC | transitive, browser |
| d3-shape | 3.2.0 | ISC | transitive, browser |
| d3-time | 3.1.0 | ISC | transitive, browser |
| d3-time-format | 4.1.0 | ISC | transitive, browser |
| d3-timer | 3.0.1 | ISC | transitive, browser |
| d3-transition | 3.0.1 | ISC | transitive, browser |
| d3-zoom | 3.0.0 | ISC | transitive, browser |
| dagre-d3-es | 7.0.14 | MIT | transitive, browser |
| dayjs | 1.11.23 | MIT | transitive, browser |
| delaunator | 5.1.0 | ISC | transitive, dev |
| detect-libc | 2.1.2 | Apache-2.0 | transitive |
| detect-node-es | 1.1.0 | MIT | transitive, dev |
| docx | 9.8.1 | MIT | direct, browser |
| @types/node | 26.6.3 | MIT | transitive, dev |
| nanoid | 6.0.1 | MIT | transitive, dev |
| undici-types | 8.9.0 | MIT | transitive, dev |
| dompurify | 3.4.16 | (MPL-2.0 OR Apache-2.0) | direct, browser |
| duplexer2 | 0.1.4 | BSD-3-Clause | transitive, dev |
| readable-stream | 2.3.8 | MIT | transitive, dev |
| safe-buffer | 5.1.2 | MIT | transitive, dev |
| string_decoder | 1.1.1 | MIT | transitive, dev |
| emoji-regex | 8.0.0 | MIT | transitive, dev |
| end-of-stream | 1.4.5 | MIT | transitive, dev |
| es-toolkit | 1.52.0 | MIT | transitive, browser |
| es6-promise-pool | 2.5.0 | MIT | transitive, browser |
| escalade | 3.2.0 | MIT | transitive, dev |
| exceljs | 4.4.0 | MIT | direct, dev |
| uuid | 8.3.2 | MIT | transitive, dev |
| fast-csv | 4.3.6 | MIT | transitive, dev |
| fast-equals | 5.4.3 | MIT | transitive, browser |
| fastdom | 1.0.12 | MIT | transitive, browser |
| fd-package-json | 2.0.0 | MIT | transitive, dev |
| fdir | 6.5.0 | MIT | transitive, dev |
| fflate | 0.8.3 | MIT | direct, browser |
| fill-range | 7.1.1 | MIT | transitive, dev |
| flatbuffers | 25.9.23 | Apache-2.0 | transitive |
| formatly | 0.11.4 | MIT | transitive, dev |
| fractional-indexing | 3.2.0 | CC0-1.0 | transitive, browser |
| fs-constants | 1.0.0 | MIT | transitive, dev |
| fs.realpath | 1.0.0 | ISC | transitive, dev |
| fsevents | 2.3.3 | MIT | transitive, dev, optional |
| fstream | 1.0.12 | ISC | transitive, dev |
| fuzzy | 0.1.3 | MIT (LICENSE-MIT) | transitive, browser |
| get-caller-file | 2.0.5 | ISC | transitive, dev |
| get-nonce | 1.0.1 | MIT | transitive, browser |
| get-tsconfig | 4.14.3 | MIT | transitive, dev |
| glob | 7.2.3 | ISC | transitive, dev |
| glob-parent | 5.1.2 | ISC | transitive, dev |
| glur | 1.1.2 | MIT | transitive, dev |
| graceful-fs | 4.2.11 | ISC | transitive, dev |
| guid-typescript | 1.0.9 | ISC | transitive |
| hachure-fill | 0.5.2 | MIT | transitive, browser |
| has-flag | 4.0.0 | MIT | transitive, dev |
| hash.js | 1.1.7 | MIT | transitive, dev |
| highlight.js | 11.12.0 | BSD-3-Clause | direct, browser |
| html-entities | 2.6.0 | MIT | transitive, browser |
| https | 1.0.0 | ISC | transitive, dev |
| iconv-lite | 0.6.3 | MIT | transitive, dev |
| ieee754 | 1.2.1 | BSD-3-Clause | transitive, dev |
| image-blob-reduce | 3.0.1 | MIT | transitive, browser |
| image-size | 1.2.1 | MIT | transitive, dev |
| immediate | 3.0.6 | MIT | transitive, dev |
| import-meta-resolve | 4.2.0 | MIT | transitive, dev |
| inflight | 1.0.6 | ISC | transitive, dev |
| inherits | 2.0.4 | ISC | transitive, dev |
| internmap | 2.0.3 | ISC | transitive, browser |
| is-binary-path | 2.1.0 | MIT | transitive, dev |
| is-extglob | 2.1.1 | MIT | transitive, dev |
| is-fullwidth-code-point | 3.0.0 | MIT | transitive, dev |
| is-glob | 4.0.3 | MIT | transitive, dev |
| is-number | 7.0.0 | MIT | transitive, dev |
| isarray | 1.0.0 | MIT | transitive, dev |
| isexe | 2.0.0 | ISC | transitive, dev |
| jiti | 2.7.0 | MIT | transitive, dev |
| jotai | 2.11.0 | MIT | transitive, browser |
| jotai-scope | 0.7.2 | MIT | transitive, browser |
| jstat | 1.9.6 | MIT (LICENSE) | transitive, browser |
| jszip | 3.10.2 | (MIT OR GPL-3.0-or-later) | transitive, browser |
| pako | 1.0.11 | (MIT AND Zlib) | transitive, dev |
| readable-stream | 2.3.8 | MIT | transitive, dev |
| safe-buffer | 5.1.2 | MIT | transitive, dev |
| string_decoder | 1.1.1 | MIT | transitive, dev |
| katex | 0.16.47 | MIT | transitive, browser |
| commander | 8.3.0 | MIT | transitive, dev |
| khroma | 2.1.0 | MIT (license) | transitive, browser |
| knip | 6.45.1 | ISC | direct, dev |
| langium | 3.3.1 | MIT | transitive, dev |
| layout-base | 1.0.2 | MIT | transitive, browser |
| lazystream | 1.0.1 | MIT | transitive, dev |
| readable-stream | 2.3.8 | MIT | transitive, dev |
| safe-buffer | 5.1.2 | MIT | transitive, dev |
| string_decoder | 1.1.1 | MIT | transitive, dev |
| lie | 3.3.0 | MIT | transitive, dev |
| lightningcss | 1.33.0 | MPL-2.0 | transitive, dev |
| lightningcss-android-arm64 | 1.33.0 | MPL-2.0 | transitive, dev, optional |
| lightningcss-darwin-arm64 | 1.33.0 | MPL-2.0 | transitive, dev, optional |
| lightningcss-darwin-x64 | 1.33.0 | MPL-2.0 | transitive, dev, optional |
| lightningcss-freebsd-x64 | 1.33.0 | MPL-2.0 | transitive, dev, optional |
| lightningcss-linux-arm-gnueabihf | 1.33.0 | MPL-2.0 | transitive, dev, optional |
| lightningcss-linux-arm64-gnu | 1.33.0 | MPL-2.0 | transitive, dev, optional |
| lightningcss-linux-arm64-musl | 1.33.0 | MPL-2.0 | transitive, dev, optional |
| lightningcss-linux-x64-gnu | 1.33.0 | MPL-2.0 | transitive, dev, optional |
| lightningcss-linux-x64-musl | 1.33.0 | MPL-2.0 | transitive, dev, optional |
| lightningcss-win32-arm64-msvc | 1.33.0 | MPL-2.0 | transitive, dev, optional |
| lightningcss-win32-x64-msvc | 1.33.0 | MPL-2.0 | transitive, dev, optional |
| linkifyjs | 4.3.3 | MIT | transitive, browser |
| listenercount | 1.0.1 | ISC | transitive, dev |
| lodash-es | 4.17.21 | MIT | transitive, browser |
| lodash.debounce | 4.0.8 | MIT | transitive, browser |
| lodash.defaults | 4.2.0 | MIT | transitive, dev |
| lodash.difference | 4.5.0 | MIT | transitive, dev |
| lodash.escaperegexp | 4.1.2 | MIT | transitive, dev |
| lodash.flatten | 4.4.0 | MIT | transitive, dev |
| lodash.groupby | 4.6.0 | MIT | transitive, dev |
| lodash.isboolean | 3.0.3 | MIT | transitive, dev |
| lodash.isequal | 4.5.0 | MIT | transitive, dev |
| lodash.isfunction | 3.0.9 | MIT | transitive, dev |
| lodash.isnil | 4.0.0 | MIT | transitive, dev |
| lodash.isplainobject | 4.0.6 | MIT | transitive, dev |
| lodash.isundefined | 3.0.1 | MIT | transitive, dev |
| lodash.throttle | 4.1.1 | MIT | transitive, browser |
| lodash.union | 4.6.0 | MIT | transitive, dev |
| lodash.uniq | 4.5.0 | MIT | transitive, dev |
| long | 5.3.2 | Apache-2.0 | transitive |
| lucide-react | 1.48.0 | ISC | direct, browser |
| marked | 18.0.14 | MIT | direct, browser |
| mermaid | 11.17.2 | MIT | transitive, browser |
| @braintree/sanitize-url | 7.1.2 | MIT | transitive, browser |
| @chevrotain/types | 11.1.2 | Apache-2.0 | transitive, dev |
| @mermaid-js/parser | 1.2.1 | MIT | transitive, browser |
| marked | 16.4.2 | MIT | transitive, browser |
| points-on-curve | 0.2.0 | MIT | transitive, dev |
| roughjs | 4.6.6 | MIT | transitive, browser |
| minimalistic-assert | 1.0.1 | ISC | transitive, dev |
| minimatch | 3.1.5 | ISC | transitive, dev |
| minimist | 1.2.8 | MIT | transitive, dev |
| misaki-js | 0.2.0 | Apache-2.0 | direct, browser |
| mkdirp | 0.5.6 | MIT | transitive, dev |
| multimath | 2.0.0 | MIT | transitive, dev |
| nanoid | 3.3.19 | MIT | transitive, dev |
| node-addon-api | 7.1.1 | MIT | transitive |
| node-forge | 1.4.0 | (BSD-3-Clause OR GPL-2.0) | direct |
| node-html-better-parser | 1.5.9 | MIT | transitive, browser |
| node-pty | 1.1.0 | MIT | direct |
| normalize-path | 3.0.0 | MIT | transitive, dev |
| object-assign | 4.1.1 | MIT | transitive, dev |
| once | 1.4.0 | ISC | transitive, dev |
| onnxruntime-common | 1.24.3 | MIT | transitive |
| onnxruntime-web | 1.24.3 | MIT | direct, browser |
| open-color | 1.9.1 | MIT | transitive, browser |
| orderedmap | 2.1.1 | MIT | transitive, browser |
| oxc-parser | 0.156.0 | MIT | transitive, dev |
| @oxc-project/types | 0.156.0 | MIT | transitive, dev |
| oxc-resolver | 11.24.2 | MIT | transitive, dev |
| oxlint | 1.93.0 | MIT | direct, dev |
| package-manager-detector | 1.8.0 | MIT | transitive, dev |
| pako | 2.0.3 | (MIT AND Zlib) | transitive, browser |
| path-data-parser | 0.1.0 | MIT | transitive, browser |
| path-is-absolute | 1.0.1 | MIT | transitive, dev |
| path-key | 3.1.1 | MIT | transitive, dev |
| pdfjs-dist | 6.3.289 | Apache-2.0 | direct, browser |
| perfect-freehand | 1.2.3 | MIT | direct, browser |
| pg | 8.23.1 | MIT | direct |
| pg-cloudflare | 1.4.1 | MIT | transitive, optional |
| pg-connection-string | 2.14.1 | MIT | transitive |
| pg-int8 | 1.0.1 | ISC | transitive |
| pg-pool | 3.14.0 | MIT | transitive |
| pg-protocol | 1.16.1 | MIT | transitive |
| pg-types | 2.2.0 | MIT | transitive |
| pgpass | 1.0.5 | MIT | transitive |
| pica | 7.1.1 | MIT | transitive, browser |
| picocolors | 1.1.1 | ISC | transitive |
| picomatch | 4.0.7 | MIT | transitive, dev |
| platform | 1.3.6 | MIT | transitive |
| png-chunk-text | 1.0.0 | MIT | transitive, browser |
| png-chunks-encode | 1.0.0 | MIT | transitive, browser |
| png-chunks-extract | 1.0.0 | MIT | transitive, browser |
| points-on-curve | 1.0.1 | MIT | transitive, browser |
| points-on-path | 0.2.1 | MIT | transitive, browser |
| points-on-curve | 0.2.0 | MIT | transitive, browser |
| postcss | 8.5.28 | MIT | transitive, dev |
| postgres-array | 2.0.0 | MIT | transitive |
| postgres-bytea | 1.0.1 | MIT | transitive |
| postgres-date | 1.0.7 | MIT | transitive |
| postgres-interval | 1.2.0 | MIT | transitive |
| pptxgenjs | 4.0.1 | MIT | direct, browser |
| @types/node | 22.20.4 | MIT | transitive, dev |
| undici-types | 6.21.0 | MIT | transitive, dev |
| process-nextick-args | 2.0.1 | MIT | transitive, dev |
| prosemirror-changeset | 2.4.4 | MIT | transitive, dev |
| prosemirror-commands | 1.7.2 | MIT | transitive, browser |
| prosemirror-dropcursor | 1.8.4 | MIT | transitive, browser |
| prosemirror-gapcursor | 1.4.1 | MIT | transitive, browser |
| prosemirror-history | 1.5.1 | MIT | transitive, browser |
| prosemirror-inputrules | 1.5.1 | MIT | transitive, dev |
| prosemirror-keymap | 1.2.3 | MIT | transitive, browser |
| prosemirror-model | 1.25.12 | MIT | transitive, browser |
| prosemirror-schema-list | 1.5.1 | MIT | transitive, browser |
| prosemirror-state | 1.4.4 | MIT | transitive, browser |
| prosemirror-tables | 1.8.5 | MIT | transitive, browser |
| prosemirror-transform | 1.12.2 | MIT | transitive, browser |
| prosemirror-view | 1.42.6 | MIT | transitive, browser |
| protobufjs | 7.6.6 | BSD-3-Clause | transitive |
| pwacompat | 2.0.17 | Apache-2.0 | transitive, dev |
| qrcode-generator | 2.0.4 | MIT | direct, browser |
| queue | 6.0.2 | MIT | transitive, dev |
| react | 19.3.0 | MIT | direct, browser |
| react-dom | 19.3.0 | MIT | direct, browser |
| react-remove-scroll | 2.7.2 | MIT | transitive, browser |
| react-remove-scroll-bar | 2.3.8 | MIT | transitive, browser |
| react-style-singleton | 2.2.3 | MIT | transitive, browser |
| readable-stream | 3.6.2 | MIT | transitive, dev |
| readdir-glob | 1.1.3 | Apache-2.0 | transitive, dev |
| brace-expansion | 2.1.7 | MIT | transitive, dev |
| minimatch | 5.1.9 | ISC | transitive, dev |
| require-directory | 2.1.1 | MIT | transitive, dev |
| resolve-pkg-maps | 1.0.0 | MIT | transitive, dev |
| rimraf | 2.7.1 | ISC | transitive, dev |
| robust-predicates | 3.0.3 | Unlicense | transitive, dev |
| rolldown | 1.2.11 | MIT | transitive, dev |
| rope-sequence | 1.3.4 | MIT | transitive, browser |
| roughjs | 4.6.4 | MIT | transitive, browser |
| points-on-curve | 0.2.0 | MIT | transitive, browser |
| rw | 1.3.3 | BSD-3-Clause | transitive, dev |
| rxjs | 7.8.2 | Apache-2.0 | transitive, dev |
| safe-buffer | 5.2.1 | MIT | transitive, dev |
| safer-buffer | 2.1.2 | MIT | transitive, dev |
| sax | 1.6.1 | BlueOak-1.0.0 | transitive, dev |
| saxes | 5.0.1 | ISC | transitive, dev |
| scheduler | 0.28.0 | MIT | transitive, browser |
| semver | 7.8.5 | ISC | transitive |
| setimmediate | 1.0.5 | MIT | transitive, dev |
| sharp | 0.35.5 | Apache-2.0 | direct |
| shebang-command | 2.0.0 | MIT | transitive, dev |
| shebang-regex | 3.0.0 | MIT | transitive, dev |
| shell-quote | 1.12.0 | MIT | transitive, dev |
| sliced | 1.0.1 | MIT | transitive, browser |
| smol-toml | 1.9.1 | BSD-3-Clause | transitive, dev |
| source-map-js | 1.2.2 | BSD-3-Clause | transitive, dev |
| split2 | 4.2.0 | ISC | transitive |
| strictdom | 1.0.1 | MIT | transitive, dev |
| string-width | 4.2.3 | MIT | transitive, dev |
| string_decoder | 1.3.0 | MIT | transitive, dev |
| strip-ansi | 6.0.1 | MIT | transitive, dev |
| strip-json-comments | 5.0.3 | MIT | transitive, dev |
| stylis | 4.4.0 | MIT | transitive, browser |
| supports-color | 8.1.1 | MIT | transitive, dev |
| tar-stream | 2.2.0 | MIT | transitive, dev |
| tinyexec | 1.3.1 | MIT | transitive, dev |
| tinyglobby | 0.2.17 | MIT | transitive, dev |
| tmp | 0.2.7 | MIT | transitive, dev |
| to-regex-range | 5.0.1 | MIT | transitive, dev |
| traverse | 0.3.9 | MIT/X11 | transitive, dev |
| tree-kill | 1.2.2 | MIT | transitive, dev |
| ts-dedent | 2.3.0 | MIT | transitive, browser |
| tslib | 2.8.1 | 0BSD | transitive, browser |
| tunnel-rat | 0.1.2 | MIT | transitive, browser |
| typescript | 5.9.3 | Apache-2.0 | direct, dev |
| unbash | 6.0.5 | ISC | transitive, dev |
| undici | 7.30.2 | MIT | direct |
| undici-types | 7.24.6 | MIT | transitive |
| unzipper | 0.10.14 | MIT | transitive, dev |
| readable-stream | 2.3.8 | MIT | transitive, dev |
| safe-buffer | 5.1.2 | MIT | transitive, dev |
| string_decoder | 1.1.1 | MIT | transitive, dev |
| use-callback-ref | 1.3.3 | MIT | transitive, browser |
| use-sidecar | 1.1.3 | MIT | transitive, browser |
| use-sync-external-store | 1.7.0 | MIT | transitive, browser |
| util-deprecate | 1.0.2 | MIT | transitive, dev |
| uuid | 14.0.2 | MIT | transitive, browser |
| vite | 8.3.1 | MIT | direct, dev |
| vscode-jsonrpc | 8.2.0 | MIT | transitive, dev |
| vscode-languageserver | 9.0.1 | MIT | transitive, dev |
| vscode-languageserver-protocol | 3.17.5 | MIT | transitive, dev |
| vscode-languageserver-textdocument | 1.0.15 | MIT | transitive, dev |
| vscode-languageserver-types | 3.17.5 | MIT | transitive, dev |
| vscode-uri | 3.0.8 | MIT | transitive, dev |
| w3c-keyname | 2.2.8 | MIT | transitive, browser |
| walk-up-path | 4.0.0 | ISC | transitive, dev |
| webworkify | 1.5.0 | MIT | transitive, dev |
| which | 2.0.2 | ISC | transitive, dev |
| wrap-ansi | 7.0.0 | MIT | transitive, dev |
| wrappy | 1.0.2 | ISC | transitive, dev |
| ws | 8.22.0 | MIT | direct |
| xml | 1.0.1 | MIT | transitive, dev |
| xml-js | 1.6.11 | MIT | transitive, dev |
| xmlchars | 2.2.0 | MIT | transitive, dev |
| xtend | 4.0.2 | MIT | transitive |
| y18n | 5.0.8 | ISC | transitive, dev |
| yaml | 2.9.1 | ISC | direct |
| yargs | 17.7.2 | MIT | transitive, dev |
| yargs-parser | 21.1.1 | ISC | transitive, dev |
| zip-stream | 4.1.1 | MIT | transitive, dev |
| archiver-utils | 3.0.4 | MIT | transitive, dev |
| zustand | 4.5.7 | MIT | transitive, browser |

## Optional Motion npm lock (297)

| Package | Version | License | Install |
| --- | --- | --- | --- |
| @babel/code-frame | 7.29.7 | MIT | transitive |
| @babel/compat-data | 7.29.7 | MIT | transitive |
| @babel/core | 7.29.7 | MIT | transitive |
| @babel/parser | 7.29.9 | MIT | transitive |
| @babel/types | 7.29.8 | MIT | transitive |
| semver | 6.3.1 | ISC | transitive |
| @babel/generator | 7.29.8 | MIT | transitive |
| @babel/parser | 7.29.9 | MIT | transitive |
| @babel/types | 7.29.8 | MIT | transitive |
| @babel/helper-compilation-targets | 7.29.7 | MIT | transitive |
| semver | 6.3.1 | ISC | transitive |
| @babel/helper-globals | 7.29.7 | MIT | transitive |
| @babel/helper-module-imports | 7.29.7 | MIT | transitive |
| @babel/types | 7.29.8 | MIT | transitive |
| @babel/helper-module-transforms | 7.29.7 | MIT | transitive |
| @babel/helper-string-parser | 7.29.7 | MIT | transitive |
| @babel/helper-validator-identifier | 7.29.7 | MIT | transitive |
| @babel/helper-validator-option | 7.29.7 | MIT | transitive |
| @babel/helpers | 7.29.7 | MIT | transitive |
| @babel/types | 7.29.8 | MIT | transitive |
| @babel/parser | 7.24.1 | MIT | transitive |
| @babel/template | 7.29.7 | MIT | transitive |
| @babel/parser | 7.29.9 | MIT | transitive |
| @babel/types | 7.29.8 | MIT | transitive |
| @babel/traverse | 7.29.8 | MIT | transitive |
| @babel/parser | 7.29.9 | MIT | transitive |
| @babel/types | 7.29.8 | MIT | transitive |
| @babel/types | 7.24.0 | MIT | transitive |
| @emnapi/core | 1.11.3 | MIT | transitive, optional |
| @emnapi/runtime | 1.11.3 | MIT | transitive, optional |
| @emnapi/wasi-threads | 1.2.3 | MIT | transitive, optional |
| @esbuild/aix-ppc64 | 0.28.1 | MIT | transitive, optional |
| @esbuild/android-arm | 0.28.1 | MIT | transitive, optional |
| @esbuild/android-arm64 | 0.28.1 | MIT | transitive, optional |
| @esbuild/android-x64 | 0.28.1 | MIT | transitive, optional |
| @esbuild/darwin-arm64 | 0.28.1 | MIT | transitive, optional |
| @esbuild/darwin-x64 | 0.28.1 | MIT | transitive, optional |
| @esbuild/freebsd-arm64 | 0.28.1 | MIT | transitive, optional |
| @esbuild/freebsd-x64 | 0.28.1 | MIT | transitive, optional |
| @esbuild/linux-arm | 0.28.1 | MIT | transitive, optional |
| @esbuild/linux-arm64 | 0.28.1 | MIT | transitive, optional |
| @esbuild/linux-ia32 | 0.28.1 | MIT | transitive, optional |
| @esbuild/linux-loong64 | 0.28.1 | MIT | transitive, optional |
| @esbuild/linux-mips64el | 0.28.1 | MIT | transitive, optional |
| @esbuild/linux-ppc64 | 0.28.1 | MIT | transitive, optional |
| @esbuild/linux-riscv64 | 0.28.1 | MIT | transitive, optional |
| @esbuild/linux-s390x | 0.28.1 | MIT | transitive, optional |
| @esbuild/linux-x64 | 0.28.1 | MIT | transitive, optional |
| @esbuild/netbsd-arm64 | 0.28.1 | MIT | transitive, optional |
| @esbuild/netbsd-x64 | 0.28.1 | MIT | transitive, optional |
| @esbuild/openbsd-arm64 | 0.28.1 | MIT | transitive, optional |
| @esbuild/openbsd-x64 | 0.28.1 | MIT | transitive, optional |
| @esbuild/openharmony-arm64 | 0.28.1 | MIT | transitive, optional |
| @esbuild/sunos-x64 | 0.28.1 | MIT | transitive, optional |
| @esbuild/win32-arm64 | 0.28.1 | MIT | transitive, optional |
| @esbuild/win32-ia32 | 0.28.1 | MIT | transitive, optional |
| @esbuild/win32-x64 | 0.28.1 | MIT | transitive, optional |
| @jridgewell/gen-mapping | 0.3.13 | MIT | transitive |
| @jridgewell/remapping | 2.3.5 | MIT | transitive |
| @jridgewell/resolve-uri | 3.1.2 | MIT | transitive |
| @jridgewell/source-map | 0.3.11 | MIT | transitive |
| @jridgewell/sourcemap-codec | 1.6.0 | MIT | transitive |
| @jridgewell/trace-mapping | 0.3.31 | MIT | transitive |
| @mediabunny/aac-encoder | 1.56.1 | MPL-2.0 | transitive |
| @mediabunny/flac-encoder | 1.56.1 | MPL-2.0 | transitive |
| @mediabunny/mp3-encoder | 1.56.1 | MPL-2.0 | transitive |
| @module-federation/error-codes | 0.22.0 | MIT | transitive |
| @module-federation/runtime | 0.22.0 | MIT | transitive |
| @module-federation/runtime-core | 0.22.0 | MIT | transitive |
| @module-federation/runtime-tools | 0.22.0 | MIT | transitive |
| @module-federation/sdk | 0.22.0 | MIT | transitive |
| @module-federation/webpack-bundler-runtime | 0.22.0 | MIT | transitive |
| @napi-rs/wasm-runtime | 1.0.7 | MIT | transitive, optional |
| @remotion/bundler | 4.0.529 | Remotion terms (LICENSE.md) | transitive |
| @remotion/canvas | 4.0.529 | Remotion License | transitive |
| @remotion/captions | 4.0.529 | MIT | transitive |
| @remotion/cli | 4.0.529 | Remotion terms (LICENSE.md) | direct |
| @remotion/codemods | 4.0.529 | MIT | transitive |
| @remotion/compositor-darwin-arm64 | 4.0.529 | REVIEW — no lock declaration, check Remotion terms | transitive, optional |
| @remotion/compositor-darwin-x64 | 4.0.529 | REVIEW — no lock declaration, check Remotion terms | transitive, optional |
| @remotion/compositor-linux-arm64-gnu | 4.0.529 | REVIEW — no lock declaration, check Remotion terms | transitive, optional |
| @remotion/compositor-linux-arm64-musl | 4.0.529 | REVIEW — no lock declaration, check Remotion terms | transitive, optional |
| @remotion/compositor-linux-x64-gnu | 4.0.529 | REVIEW — no lock declaration, check Remotion terms | transitive, optional |
| @remotion/compositor-linux-x64-musl | 4.0.529 | REVIEW — no lock declaration, check Remotion terms | transitive, optional |
| @remotion/compositor-win32-x64-msvc | 4.0.529 | REVIEW — no lock declaration, check Remotion terms | transitive, optional |
| @remotion/google-fonts | 4.0.529 | Remotion terms (LICENSE.md) | direct |
| @remotion/licensing | 4.0.529 | MIT | transitive |
| @remotion/media | 4.0.529 | REVIEW — no lock declaration, check Remotion terms | transitive |
| @remotion/media-parser | 4.0.529 | Remotion License https://remotion.dev/license | transitive |
| @remotion/media-utils | 4.0.529 | MIT | transitive |
| @remotion/paths | 4.0.529 | MIT | transitive |
| @remotion/player | 4.0.529 | Remotion terms (LICENSE.md) | transitive |
| @remotion/renderer | 4.0.529 | Remotion terms (LICENSE.md) | transitive |
| @remotion/streaming | 4.0.529 | MIT | transitive |
| @remotion/studio | 4.0.529 | MIT | transitive |
| @remotion/studio-protocol | 4.0.529 | Remotion License | transitive |
| @remotion/studio-server | 4.0.529 | MIT | transitive |
| @remotion/studio-shared | 4.0.529 | MIT | transitive |
| @remotion/timeline-utils | 4.0.529 | MIT | transitive |
| @remotion/web-renderer | 4.0.529 | Remotion terms (LICENSE.md) | transitive |
| @remotion/zod-types | 4.0.529 | MIT | transitive |
| @rspack/binding | 1.7.11 | MIT | transitive |
| @rspack/binding-darwin-arm64 | 1.7.11 | MIT | transitive, optional |
| @rspack/binding-darwin-x64 | 1.7.11 | MIT | transitive, optional |
| @rspack/binding-linux-arm64-gnu | 1.7.11 | MIT | transitive, optional |
| @rspack/binding-linux-arm64-musl | 1.7.11 | MIT | transitive, optional |
| @rspack/binding-linux-x64-gnu | 1.7.11 | MIT | transitive, optional |
| @rspack/binding-linux-x64-musl | 1.7.11 | MIT | transitive, optional |
| @rspack/binding-wasm32-wasi | 1.7.11 | MIT | transitive, optional |
| @rspack/binding-win32-arm64-msvc | 1.7.11 | MIT | transitive, optional |
| @rspack/binding-win32-ia32-msvc | 1.7.11 | MIT | transitive, optional |
| @rspack/binding-win32-x64-msvc | 1.7.11 | MIT | transitive, optional |
| @rspack/core | 1.7.11 | MIT | transitive |
| @rspack/lite-tapable | 1.1.0 | MIT | transitive |
| @rspack/plugin-react-refresh | 1.6.1 | MIT | transitive |
| @svgr/babel-plugin-add-jsx-attribute | 8.0.0 | MIT | transitive |
| @svgr/babel-plugin-remove-jsx-attribute | 8.0.0 | MIT | transitive |
| @svgr/babel-plugin-remove-jsx-empty-expression | 8.0.0 | MIT | transitive |
| @svgr/babel-plugin-replace-jsx-attribute-value | 8.0.0 | MIT | transitive |
| @svgr/babel-plugin-svg-dynamic-title | 8.0.0 | MIT | transitive |
| @svgr/babel-plugin-svg-em-dimensions | 8.0.0 | MIT | transitive |
| @svgr/babel-plugin-transform-react-native-svg | 8.1.0 | MIT | transitive |
| @svgr/babel-plugin-transform-svg-component | 8.0.0 | MIT | transitive |
| @svgr/babel-preset | 8.1.0 | MIT | transitive |
| @svgr/core | 8.1.0 | MIT | transitive |
| @svgr/hast-util-to-babel-ast | 8.0.0 | MIT | transitive |
| @svgr/plugin-jsx | 8.1.0 | MIT | transitive |
| @tanstack/react-virtual | 3.14.9 | MIT | transitive |
| @tanstack/virtual-core | 3.17.7 | MIT | transitive |
| @tybys/wasm-util | 0.10.4 | MIT | transitive, optional |
| @types/dom-mediacapture-transform | 0.1.12 | MIT | transitive |
| @types/dom-webcodecs | 0.1.13 | MIT | transitive |
| @types/eslint | 9.6.1 | MIT | transitive |
| @types/eslint-scope | 3.7.7 | MIT | transitive |
| @types/estree | 1.0.9 | MIT | transitive |
| @types/json-schema | 7.0.15 | MIT | transitive |
| @types/node | 26.6.3 | MIT | transitive |
| @webassemblyjs/ast | 1.14.1 | MIT | transitive |
| @webassemblyjs/floating-point-hex-parser | 1.13.2 | MIT | transitive |
| @webassemblyjs/helper-api-error | 1.13.2 | MIT | transitive |
| @webassemblyjs/helper-buffer | 1.14.1 | MIT | transitive |
| @webassemblyjs/helper-numbers | 1.13.2 | MIT | transitive |
| @webassemblyjs/helper-wasm-bytecode | 1.13.2 | MIT | transitive |
| @webassemblyjs/helper-wasm-section | 1.14.1 | MIT | transitive |
| @webassemblyjs/ieee754 | 1.13.2 | MIT | transitive |
| @webassemblyjs/leb128 | 1.13.2 | Apache-2.0 | transitive |
| @webassemblyjs/utf8 | 1.13.2 | MIT | transitive |
| @webassemblyjs/wasm-edit | 1.14.1 | MIT | transitive |
| @webassemblyjs/wasm-gen | 1.14.1 | MIT | transitive |
| @webassemblyjs/wasm-opt | 1.14.1 | MIT | transitive |
| @webassemblyjs/wasm-parser | 1.14.1 | MIT | transitive |
| @webassemblyjs/wast-printer | 1.14.1 | MIT | transitive |
| @xtuc/ieee754 | 1.2.0 | BSD-3-Clause | transitive |
| @xtuc/long | 4.2.2 | Apache-2.0 | transitive |
| acorn | 8.18.0 | MIT | transitive |
| acorn-import-phases | 1.0.4 | MIT | transitive |
| ajv | 8.20.0 | MIT | transitive |
| ajv-formats | 3.0.1 | MIT | transitive |
| ajv-keywords | 5.1.0 | MIT | transitive |
| argparse | 2.0.1 | Python-2.0 | transitive |
| ast-types | 0.16.1 | MIT | transitive |
| baseline-browser-mapping | 2.11.26 | Apache-2.0 | transitive |
| browserslist | 4.29.2 | MIT | transitive |
| buffer-from | 1.1.2 | MIT | transitive |
| callsites | 3.1.0 | MIT | transitive |
| camelcase | 6.3.0 | MIT | transitive |
| caniuse-lite | 1.0.30001813 | CC-BY-4.0 | transitive |
| chrome-trace-event | 1.0.4 | MIT | transitive |
| commander | 2.20.3 | MIT | transitive |
| convert-source-map | 2.0.0 | MIT | transitive |
| cosmiconfig | 8.3.6 | MIT | transitive |
| cross-spawn | 7.0.6 | MIT | transitive |
| css-loader | 7.1.4 | MIT | transitive |
| semver | 7.8.5 | ISC | transitive |
| cssesc | 3.0.0 | MIT | transitive |
| debug | 4.4.3 | MIT | transitive |
| define-lazy-prop | 2.0.0 | MIT | transitive |
| dot-case | 3.0.4 | MIT | transitive |
| dotenv | 17.3.1 | BSD-2-Clause | transitive |
| electron-to-chromium | 1.5.439 | ISC | transitive |
| enhanced-resolve | 5.25.1 | MIT | transitive |
| entities | 4.5.0 | BSD-2-Clause | transitive |
| error-ex | 1.3.4 | MIT | transitive |
| error-stack-parser | 2.1.4 | MIT | transitive |
| es-module-lexer | 2.3.2 | MIT | transitive |
| esbuild | 0.28.1 | MIT | transitive |
| escalade | 3.2.0 | MIT | transitive |
| eslint-scope | 5.1.1 | BSD-2-Clause | transitive |
| esprima | 4.0.1 | BSD-2-Clause | transitive |
| esrecurse | 4.3.0 | BSD-2-Clause | transitive |
| estraverse | 5.3.0 | BSD-2-Clause | transitive |
| estraverse | 4.3.0 | BSD-2-Clause | transitive |
| events | 3.3.0 | MIT | transitive |
| execa | 5.1.1 | MIT | transitive |
| fast-deep-equal | 3.1.3 | MIT | transitive |
| fast-uri | 3.1.8 | BSD-3-Clause | transitive |
| fs-monkey | 1.0.3 | Unlicense | transitive |
| gensync | 1.0.0-beta.2 | MIT | transitive |
| get-stream | 6.0.1 | MIT | transitive |
| glob-to-regexp | 0.4.1 | BSD-2-Clause | transitive |
| graceful-fs | 4.2.11 | ISC | transitive |
| has-flag | 4.0.0 | MIT | transitive |
| html-entities | 2.6.0 | MIT | transitive |
| human-signals | 2.1.0 | Apache-2.0 | transitive |
| icss-utils | 5.1.0 | ISC | transitive |
| import-fresh | 3.3.1 | MIT | transitive |
| is-arrayish | 0.2.1 | MIT | transitive |
| is-docker | 2.2.1 | MIT | transitive |
| is-stream | 2.0.1 | MIT | transitive |
| is-wsl | 2.2.0 | MIT | transitive |
| isexe | 2.0.0 | ISC | transitive |
| jest-worker | 27.5.1 | MIT | transitive |
| js-tokens | 4.0.0 | MIT | transitive |
| js-yaml | 4.3.2 | MIT | transitive |
| jsesc | 3.1.0 | MIT | transitive |
| json-parse-even-better-errors | 2.3.1 | MIT | transitive |
| json-schema-traverse | 1.0.0 | MIT | transitive |
| json5 | 2.2.3 | MIT | transitive |
| kiwi-schema | 0.5.0 | MIT | transitive |
| kleur | 3.0.3 | MIT | transitive |
| lines-and-columns | 1.2.4 | MIT | transitive |
| loader-runner | 4.3.2 | MIT | transitive |
| loose-envify | 1.4.0 | MIT | transitive |
| lower-case | 2.0.2 | MIT | transitive |
| lru-cache | 5.1.1 | ISC | transitive |
| mediabunny | 1.56.1 | MPL-2.0 | transitive |
| memfs | 3.4.3 | Unlicense | transitive |
| merge-stream | 2.0.0 | MIT | transitive |
| mime-db | 1.52.0 | MIT | transitive |
| mime-types | 2.1.35 | MIT | transitive |
| mimic-fn | 2.1.0 | MIT | transitive |
| minimist | 1.2.6 | MIT | transitive |
| ms | 2.1.3 | MIT | transitive |
| nanoid | 3.3.19 | MIT | transitive |
| neo-async | 2.6.2 | MIT | transitive |
| no-case | 3.0.4 | MIT | transitive |
| node-releases | 2.0.57 | MIT | transitive |
| npm-run-path | 4.0.1 | MIT | transitive |
| onetime | 5.1.2 | MIT | transitive |
| open | 8.4.2 | MIT | transitive |
| parent-module | 1.0.1 | MIT | transitive |
| parse-json | 5.2.0 | MIT | transitive |
| path-key | 3.1.1 | MIT | transitive |
| path-type | 4.0.0 | MIT | transitive |
| picocolors | 1.1.1 | ISC | transitive |
| postcss | 8.5.28 | MIT | transitive |
| postcss-modules-extract-imports | 3.1.0 | ISC | transitive |
| postcss-modules-local-by-default | 4.2.0 | MIT | transitive |
| postcss-modules-scope | 3.2.1 | ISC | transitive |
| postcss-modules-values | 4.0.0 | ISC | transitive |
| postcss-selector-parser | 7.1.6 | MIT | transitive |
| postcss-value-parser | 4.2.0 | MIT | transitive |
| prismjs | 1.30.0 | MIT | transitive |
| prompts | 2.4.2 | MIT | transitive |
| react | 18.3.1 | MIT | direct |
| react-dom | 18.3.1 | MIT | direct |
| react-refresh | 0.18.0 | MIT | transitive |
| recast | 0.23.21 | MIT | transitive |
| source-map | 0.6.1 | BSD-3-Clause | transitive |
| remotion | 4.0.529 | Remotion terms (LICENSE.md) | direct |
| require-from-string | 2.0.2 | MIT | transitive |
| resolve-from | 4.0.0 | MIT | transitive |
| scheduler | 0.23.2 | MIT | transitive |
| schema-utils | 4.5.0 | MIT | transitive |
| semver | 7.5.3 | ISC | transitive |
| lru-cache | 6.0.0 | ISC | transitive |
| yallist | 4.0.0 | ISC | transitive |
| shebang-command | 2.0.0 | MIT | transitive |
| shebang-regex | 3.0.0 | MIT | transitive |
| signal-exit | 3.0.7 | ISC | transitive |
| sisteransi | 1.0.5 | MIT | transitive |
| snake-case | 3.0.4 | MIT | transitive |
| source-map | 0.8.0 | BSD-3-Clause | transitive |
| source-map-js | 1.2.1 | BSD-3-Clause | transitive |
| source-map-support | 0.5.21 | MIT | transitive |
| source-map | 0.6.1 | BSD-3-Clause | transitive |
| stackframe | 1.3.4 | MIT | transitive |
| strip-final-newline | 2.0.0 | MIT | transitive |
| style-loader | 4.0.0 | MIT | transitive |
| supports-color | 8.1.1 | MIT | transitive |
| svg-parser | 2.1.0 | MIT | transitive |
| tapable | 2.3.3 | MIT | transitive |
| terser | 5.51.2 | BSD-2-Clause | transitive |
| terser-webpack-plugin | 5.6.1 | MIT | transitive |
| tiny-invariant | 1.3.3 | MIT | transitive |
| to-fast-properties | 2.0.0 | MIT | transitive |
| tslib | 2.8.1 | 0BSD | transitive |
| undici-types | 8.9.0 | MIT | transitive |
| update-browserslist-db | 1.3.3 | MIT | transitive |
| util-deprecate | 1.0.2 | MIT | transitive |
| watchpack | 2.5.2 | MIT | transitive |
| webpack | 5.105.0 | MIT | transitive |
| webpack-sources | 3.6.0 | MIT | transitive |
| which | 2.0.2 | ISC | transitive |
| ws | 8.21.0 | MIT | transitive |
| yallist | 3.1.1 | ISC | transitive |
| zod | 4.5.4 | MIT | transitive |

## deploy/music-check/requirements.txt (2)

| Python package | Version | License |
| --- | --- | --- |
| shazamio | 0.9.0 | MIT |
| shazamio-core | 2.0.0 | MIT |

## deploy/voice-tts/requirements.lock.txt (127)

| Python package | Version | License |
| --- | --- | --- |
| addict | 2.4.0 | MIT |
| annotated-doc | 0.0.5 | MIT |
| annotated-types | 0.8.0 | MIT |
| anyio | 4.16.0 | MIT |
| attrs | 26.1.0 | MIT |
| babel | 2.18.0 | BSD-3-Clause |
| blis | 1.3.4 | BSD |
| catalogue | 2.0.10 | MIT |
| certifi | 2026.10.23 | MPL-2.0 |
| cffi | 2.1.1 | MIT-0 |
| charset-normalizer | 3.5.2 | MIT |
| click | 8.5.1 | BSD-3-Clause |
| cloudpathlib | 0.26.0 | MIT |
| cloudpickle | 3.1.2 | BSD-3-Clause |
| confection | 1.3.4 | MIT |
| csvw | 4.2.0 | Apache 2.0 |
| cuda-bindings | 12.9.7 | LicenseRef-NVIDIA-SOFTWARE-LICENSE |
| cuda-pathfinder | 1.6.0 | Apache-2.0 |
| cuda-toolkit | 12.8.1 | NVIDIA component terms (check wheel and CUDA EULA) |
| curated-tokenizers | 0.0.10 | MIT |
| curated-transformers | 0.1.1 | MIT |
| cymem | 2.0.16 | MIT |
| dlinfo | 2.0.0 | MIT |
| docopt | 0.6.2 | MIT |
| einops | 0.8.2 | MIT |
| en-core-web-sm | 3.8.0 | MIT |
| espeakng-loader | 0.2.4 | REVIEW loader unstated, eSpeak NG GPL-3.0-or-later |
| fastapi | 0.162.0 | MIT |
| filelock | 4.2.4 | MIT |
| fsspec | 2026.9.0 | BSD-3-Clause |
| h11 | 0.16.0 | MIT |
| hf-xet | 1.8.0 | Apache-2.0 |
| httpcore | 1.0.9 | BSD-3-Clause |
| httpcore2 | 2.16.0 | BSD-3-Clause |
| httptools | 0.9.0 | MIT |
| httpx | 0.28.1 | BSD-3-Clause |
| httpx2 | 2.16.0 | BSD-3-Clause |
| huggingface-hub | 2.4.0 | Apache-2.0 |
| idna | 3.20 | BSD-3-Clause |
| isodate | 0.7.2 | BSD (variant unspecified) |
| jinja2 | 3.1.6 | BSD (variant unspecified) |
| joblib | 1.6.0 | BSD-3-Clause |
| jsonschema | 4.26.0 | MIT |
| jsonschema-specifications | 2025.9.1 | MIT |
| kokoro | 0.9.4 | Apache-2.0 |
| lameenc | 1.9.0 | LGPL-3.0-or-later |
| language-tags | 1.3.2 | MIT |
| loguru | 0.7.3 | MIT |
| markdown-it-py | 4.2.0 | MIT |
| markupsafe | 3.0.3 | BSD-3-Clause |
| mdurl | 0.1.2 | MIT |
| misaki | 0.9.4 | Apache-2.0 |
| mpmath | 1.3.0 | BSD |
| murmurhash | 1.0.16 | MIT |
| networkx | 3.7 | BSD-3-Clause |
| num2words | 0.5.14 | LGPL |
| numpy | 2.5.4 | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 |
| nvidia-cublas-cu12 | 12.8.4.1 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-cuda-cupti-cu12 | 12.8.90 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-cuda-nvrtc-cu12 | 12.8.93 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-cuda-runtime-cu12 | 12.8.90 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-cudnn-cu12 | 9.19.0.56 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-cufft-cu12 | 11.3.3.83 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-cufile-cu12 | 1.13.1.3 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-curand-cu12 | 10.3.9.90 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-cusolver-cu12 | 11.7.3.90 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-cusparse-cu12 | 12.5.8.93 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-cusparselt-cu12 | 0.7.1 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-nccl-cu12 | 2.28.9 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-nvjitlink-cu12 | 12.8.93 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-nvshmem-cu12 | 3.4.5 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-nvtx-cu12 | 12.8.90 | NVIDIA component terms (check wheel and CUDA EULA) |
| opentelemetry-api | 1.45.2 | Apache-2.0 |
| packaging | 26.3 | Apache-2.0 OR BSD-2-Clause |
| phonemizer-fork | 3.3.2 | GPL-3.0-or-later |
| preshed | 3.0.15 | MIT |
| pycparser | 3.12 | BSD-3-Clause |
| pydantic | 2.14.3 | MIT |
| pydantic-core | 2.50.4 | MIT |
| pygments | 2.21.0 | BSD-2-Clause |
| pyparsing | 3.3.3 | MIT |
| python-dateutil | 4.0.0 | BSD-3-Clause |
| python-dotenv | 1.2.4 | BSD-3-Clause |
| pyyaml | 6.0.3 | MIT |
| rdflib | 7.6.0 | BSD-3-Clause |
| referencing | 0.37.0 | MIT |
| regex | 2026.11.7 | Apache-2.0 AND CNRI-Python |
| requests | 2.34.2 | Apache-2.0 |
| rfc3986 | 1.5.0 | Apache 2.0 |
| rich | 15.0.0 | MIT |
| rpds-py | 2026.9.1 | MIT |
| safetensors | 0.8.0 | Apache-2.0 |
| segments | 2.4.0 | Apache 2.0 |
| setuptools | 78.1.0 | MIT |
| shellingham | 1.5.4 | ISC License |
| smart-open | 9.0.2 | MIT |
| snac | 1.2.1 | MIT |
| soundfile | 0.14.0 | BSD 3-Clause License |
| soxr | 1.1.0 | LGPL-2.1-or-later |
| spacy | 3.8.18 | MIT |
| spacy-curated-transformers | 0.3.1 | MIT |
| spacy-legacy | 3.0.12 | MIT |
| spacy-loggers | 1.0.5 | MIT |
| srsly | 2.5.6 | MIT |
| starlette | 1.10.0 | BSD-3-Clause |
| sympy | 1.14.0 | BSD |
| termcolor | 3.3.0 | MIT |
| thinc | 8.3.14 | MIT |
| tokenizers | 0.23.3 | Apache-2.0 |
| torch | 2.11.0+cu128 | BSD-3-Clause |
| tqdm | 4.70.1 | MPL-2.0 AND MIT |
| transformers | 5.22.2 | Apache-2.0 |
| triton | 3.6.0 | MIT |
| truststore | 0.10.5 | MIT |
| typer | 0.28.0 | MIT |
| typing-extensions | 4.16.0 | PSF-2.0 |
| typing-inspection | 0.4.5 | MIT |
| tzdata | 2026.6 | Apache-2.0 |
| uritemplate | 4.2.0 | BSD 3-Clause OR Apache-2.0 |
| urllib3 | 2.8.0 | MIT |
| uvicorn | 0.54.0 | BSD-3-Clause |
| uvloop | 0.23.0 | MIT and Apache-2.0 |
| wasabi | 1.1.3 | MIT |
| watchfiles | 1.3.0 | MIT |
| weasel | 1.0.1 | MIT |
| websockets | 17.4 | BSD-3-Clause |
| wrapt | 2.5.2 | BSD-2-Clause |

## deploy/voice-tts/engines/chatterbox/requirements.lock.txt (125)

| Python package | Version | License |
| --- | --- | --- |
| aiofiles | 24.1.0 | Apache-2.0 |
| annotated-doc | 0.0.5 | MIT |
| annotated-types | 0.8.0 | MIT |
| anyio | 4.16.0 | MIT |
| audioread | 3.1.0 | MIT |
| brotli | 1.2.1 | MIT |
| catalogue | 2.0.10 | MIT |
| certifi | 2026.10.23 | MPL-2.0 |
| cffi | 2.1.1 | MIT-0 |
| cfgv | 3.5.0 | MIT |
| charset-normalizer | 3.5.2 | MIT |
| chatterbox-tts | 0.1.7 | MIT |
| click | 8.5.1 | BSD-3-Clause |
| cloudpickle | 3.1.2 | BSD-3-Clause |
| conformer | 0.3.2 | MIT |
| decorator | 5.3.1 | BSD-2-Clause |
| deprecated | 3.0.1 | MIT |
| diffusers | 0.29.0 | Apache-2.0 |
| distlib | 0.4.4 | PSF-2.0 |
| einops | 0.8.2 | MIT |
| fastapi | 0.162.0 | MIT |
| ffmpy | 1.0.0 | MIT |
| filelock | 4.2.9 | MIT |
| fsspec | 2026.9.0 | BSD-3-Clause |
| gradio | 6.8.0 | Apache-2.0 |
| gradio-client | 2.2.0 | Apache-2.0 |
| groovy | 0.1.2 | MIT |
| h11 | 0.16.0 | MIT |
| hf-xet | 1.8.0 | Apache-2.0 |
| httpcore | 1.0.9 | BSD-3-Clause |
| httpx | 0.28.1 | BSD-3-Clause |
| huggingface-hub | 1.33.0 | Apache-2.0 |
| identify | 2.6.20 | MIT |
| idna | 3.20 | BSD-3-Clause |
| importlib-metadata | 10.1.0 | Apache-2.0 |
| jaconv | 0.5.0 | MIT |
| jinja2 | 3.1.6 | BSD (variant unspecified) |
| joblib | 1.6.0 | BSD-3-Clause |
| lazy-loader | 0.6 | BSD-3-Clause |
| librosa | 0.11.0 | ISC |
| llvmlite | 0.50.0 | BSD-2-Clause AND Apache-2.0 WITH LLVM-exception |
| markdown-it-py | 4.2.0 | MIT |
| markupsafe | 3.0.4 | BSD-3-Clause |
| mdurl | 0.1.2 | MIT |
| ml-dtypes | 0.5.4 | Apache-2.0 |
| mpmath | 1.3.0 | BSD |
| msgpack | 1.2.4 | Apache-2.0 |
| narwhals | 2.28.0 | MIT |
| networkx | 3.7 | BSD-3-Clause |
| nodeenv | 1.12.0 | BSD |
| numba | 0.68.1 | BSD |
| numpy | 1.26.4 | BSD (variant unspecified) |
| nvidia-cublas-cu12 | 12.4.5.8 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-cuda-cupti-cu12 | 12.4.127 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-cuda-nvrtc-cu12 | 12.4.127 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-cuda-runtime-cu12 | 12.4.127 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-cudnn-cu12 | 9.1.0.70 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-cufft-cu12 | 11.2.1.3 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-curand-cu12 | 10.3.5.147 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-cusolver-cu12 | 11.6.1.9 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-cusparse-cu12 | 12.3.1.170 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-cusparselt-cu12 | 0.6.2 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-nccl-cu12 | 2.21.5 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-nvjitlink-cu12 | 12.4.127 | NVIDIA component terms (check wheel and CUDA EULA) |
| nvidia-nvtx-cu12 | 12.4.127 | NVIDIA component terms (check wheel and CUDA EULA) |
| omegaconf | 2.4.0 | BSD (variant unspecified) |
| onnx | 1.23.2 | Apache-2.0 |
| opentelemetry-api | 1.45.2 | Apache-2.0 |
| orjson | 3.13.0 | MPL-2.0 AND (Apache-2.0 OR MIT) |
| packaging | 26.3 | Apache-2.0 OR BSD-2-Clause |
| pandas | 3.0.6 | BSD (variant unspecified) |
| pillow | 12.3.0 | MIT-CMU |
| platformdirs | 4.14.5 | MIT |
| pooch | 1.9.0 | BSD-3-Clause |
| pre-commit | 4.7.0 | MIT |
| protobuf | 7.36.2 | BSD-3-Clause |
| pycparser | 3.12 | BSD-3-Clause |
| pydantic | 2.14.3 | MIT |
| pydantic-core | 2.50.4 | MIT |
| pydub | 0.25.1 | MIT |
| pygments | 2.21.0 | BSD-2-Clause |
| pykakasi | 2.3.0 | GPL-3.0-or-later |
| pyloudnorm | 0.2.0 | MIT |
| python-dateutil | 4.0.0 | BSD-3-Clause |
| python-discovery | 1.9.5 | MIT |
| python-multipart | 0.0.33 | Apache-2.0 |
| pytz | 2026.6 | MIT |
| pyyaml | 6.0.3 | MIT |
| regex | 2026.11.7 | Apache-2.0 AND CNRI-Python |
| requests | 2.34.2 | Apache-2.0 |
| resemble-perth | 1.0.1 | MIT |
| rich | 15.0.0 | MIT |
| s3tokenizer | 0.3.0 | Apache-2.0 |
| safehttpx | 0.1.7 | MIT |
| safetensors | 0.5.3 | Apache-2.0 |
| scikit-learn | 1.9.1 | BSD-3-Clause |
| scipy | 1.17.1 | BSD (variant unspecified) |
| semantic-version | 2.10.0 | BSD |
| setuptools | 80.10.2 | MIT |
| shellingham | 1.5.4 | ISC License |
| snac | 1.2.1 | MIT |
| soundfile | 0.14.0 | BSD 3-Clause License |
| soxr | 1.1.0 | LGPL-2.1-or-later |
| spacy-pkuseg | 1.0.2 | MIT |
| srsly | 2.5.6 | MIT |
| starlette | 0.52.1 | BSD-3-Clause |
| sympy | 1.13.1 | BSD |
| threadpoolctl | 3.8.0 | BSD-3-Clause |
| tokenizers | 0.22.2 | Apache-2.0 |
| tomlkit | 0.13.3 | MIT |
| torch | 2.6.0 | BSD-3-Clause |
| torchaudio | 2.6.0 | BSD (variant unspecified) |
| tqdm | 4.70.1 | MPL-2.0 AND MIT |
| transformers | 5.2.0 | Apache-2.0 |
| triton | 3.2.0 | MIT |
| typer | 0.28.0 | MIT |
| typer-slim | 0.24.0 | MIT |
| typing-extensions | 4.16.0 | PSF-2.0 |
| typing-inspection | 0.4.5 | MIT |
| tzdata | 2026.6 | Apache-2.0 |
| urllib3 | 2.8.0 | MIT |
| uvicorn | 0.54.0 | BSD-3-Clause |
| virtualenv | 21.15.6 | MIT |
| wrapt | 2.5.2 | BSD-2-Clause |
| zipp | 4.1.2 | MIT |

## deploy/voice-tts/engines/phonon/requirements.lock.txt (2)

| Python package | Version | License |
| --- | --- | --- |
| numpy | 2.5.4 | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 |
| ptts | 0.6.0 | MIT OR Apache-2.0 |
