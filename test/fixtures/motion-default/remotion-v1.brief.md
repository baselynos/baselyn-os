# Motion brief — job JOBID, version 1

## What Bruce asked for
A 4-second lower third: BRUCE WORKS / OP-01 launch week, for his channel

## Format — the server renders exactly this
- 1080×1920 (9:16, Shorts, Reels, Stories) · 30 fps · 4 s = 120 frames
- Engine: Remotion 4 (React 18 → MP4)
- Entry src/index.ts → src/Root.tsx. Register exactly ONE <Composition id="Main"> and give it {...JOB} from src/job.ts (width, height, fps, durationInFrames) — the server renders "Main" at exactly those values.
- Build with src/brand.ts (tokens + motion helpers) and src/components/FieldManual.tsx (motifs); add components under src/ as needed, don't delete those two.
- Only remotion, @remotion/google-fonts and react are installed. Keep the font imports in brand.ts (module BigShoulders, not BigShouldersDisplay).
- Images only from public/ via staticFile(). No remote URLs, no fetch().
- Don't add remotion.config.ts, .env or package changes — the server removes them.

## Images you can use
- The crew (apollo, jade, mira, otto, vulcan): staticFile('bots/otto.png') and the others in public/bots/ — white-background cel-shade art; always inside a photo panel, never floating on dark.
- Bruce: staticFile('brand/bruce-full.jpg'), staticFile('brand/bruce-poses.jpg')
- Logo: staticFile('brand/logo-reversed.svg') (on dark grounds), staticFile('brand/logo-brand.svg')
- Bruce's reference images — look at them and use them the way he described:
  - staticFile('refs/1-ref.png')

## The Field Manual, short (SKILL.md has all of it — it wins)
- Grounds: Night Ops #15181C by default, Bone #E8E4DA for document-style shots. Olive #3A4139 lines and panels.
- Signal Yellow #FEB019 marks ONE hero element per shot. Alert Red #C7392B only for section numbers and warnings.
- Type: Big Shoulders 800 ALL CAPS display (never wraps — shorten or step down), Barlow body, Barlow Condensed chips, IBM Plex Mono labels (caps, tracked).
- Motion: STAMP, TYPE-ON, WIPE, SLIDE-CLIP, TICK, CUT — nothing else. One ease. Animate in, then HOLD. No spring(), bounces, fades between shots, blur, glow, Ken Burns or rotation tweens.
- Square corners, flat fills, no gradients or shadows (the hazard and texture stripes are the only patterns). 64px gutters.
- Voice: mission-brief copy, OP-NN // TOPIC tags, no hype words, no emoji. Placeholder numbers and dates are TBD, never invented.
