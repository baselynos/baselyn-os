# OS Signer: sign PDFs in the OS with your CAC

The OS Signer is a small helper that runs on your Mac, where the card reader is. When you sign a PDF in the OS with **Sign digitally** and choose **Your CAC**, the OS hands the job to the helper. The helper asks you on the Mac, macOS asks for your PIN, and the card signs. The private key never leaves the card. The OS saves the signed PDF as a new file.

It works from any browser (Safari, the OS as a Safari web app, Chrome) and from your phone. A job started on the phone waits up to 10 minutes for the Mac and the card.

## How one signature goes
1. In the OS: open the PDF, **Sign digitally**, drag a box. With the card in the reader, the dialog already shows **Your CAC: BALDWIN.MORGAN…**. Press **Sign with your CAC**.
2. The OS lays out the signature field and works out exactly what the card has to sign (the PAdES signed attributes, a few hundred bytes).
3. The helper on the Mac picks the job up. It checks those bytes really are a document signature for your card's signing certificate, then shows **Sign with your CAC?** with the document's name and the OS that's asking.
4. You press **Sign**. macOS asks for your PIN. The card signs.
5. The OS checks the card's signature against its certificate, adds the DoD CA chain when it can get it, puts the signature into the PDF, checks the whole file again and saves it as `… (signed).pdf`.

## What it can and can't do
- It only signs jobs from the OS it's paired with, only after you press **Sign** on the Mac, and only with the card's **signing** certificate (key usage digitalSignature + nonRepudiation). It never uses the card's login (PIV authentication) or email-encryption certificates.
- It won't start on a job more than 2 minutes after it got it. The OS takes no answer after 3 minutes.
- It refuses anything that isn't a document signature for your own certificate (a login challenge, a bare hash, someone else's certificate).
- It never sees your PIN. macOS asks for it and hands it to the card. A CAC locks after a few wrong PINs, and only an ID card office (RAPIDS) can unlock it.
- It keeps no keys. The only secret on the Mac is its pairing with the OS, kept in your login Keychain. The OS keeps only a hash of it.
- It only calls out to the OS. Nothing listens on the Mac.
- A signature goes to the Mac you picked, and only that Mac can fetch it, ask about it or answer it. If the same card ever shows up on two Macs, Settings → Signing and the signing dialog say so and make you pick: unpair the one you don't know.

## Install (once)
You need macOS 13 or later, the Command Line Tools (`xcode-select --install`, if `swiftc` isn't there yet) and a CAC reader.
1. In the OS: **Settings → Signing → Pair a Mac**. It shows a one-time code (good for 10 minutes) and the command to run.
2. In Terminal, in this folder:
   ```bash
   ./install.sh --server https://os.example.com --code ABCDE-FGHJK
   ```
   It builds the helper, checks it, pairs it, and starts it at every login. Add `--dry-run` first if you want to see what it will do.
3. Put the card in the reader. Within a few seconds, **Settings → Signing** shows the card under your Mac.

Its log is `~/Library/Logs/OS Signer.log`. To take it off: `./uninstall.sh`. That stops it, unpairs it and removes it.

## Test plan with the real card (do this once after installing)
1. **The card is seen.** Run `"$HOME/Library/Application Support/OS Signer/os-signer" list`. One line should start with `SIGNS` and show your name (`BALDWIN.MORGAN…`). If you see only lines without `SIGNS`, the card's signing certificate isn't showing up: tell Claude what it printed.
2. **The OS sees it.** **Settings → Signing** shows your Mac as online, with the card in the reader.
3. **Sign a test PDF.** Use a throwaway PDF, not a real form. Open it in the OS (on the Mac first), **Sign digitally**, drag a box, check it says **Your CAC: BALDWIN.MORGAN…**, then press **Sign with your CAC**. The Mac shows **Sign with your CAC?** with the file's name. Press **Sign**, then enter your PIN. The new file `… (signed).pdf` opens by itself.
4. **It checks out.** The new file's banner says "Digitally signed by BALDWIN.MORGAN… Not changed since it was signed." Open it in Acrobat Reader too. With the DoD roots installed (below), Acrobat should say the signature is valid.
5. **Saying no works.** Sign again and press **Don't sign** on the Mac. The OS should say you chose not to sign, and no file is written. Do the same with **Cancel** at the PIN prompt. **Don't type a wrong PIN on purpose.**
6. **From the phone.** Do step 3 from your phone while the Mac is awake with the card in. The phone should say "Confirm on your Mac", and the Mac asks.
7. **Card out.** Take the card out and start a signature. The OS should say it's waiting for the card. Put the card back in, and the Mac asks.

## Acrobat and the DoD roots
Acrobat trusts a CAC signature only when the DoD root certificates are installed on the computer that opens the file (DoD InstallRoot, or Acrobat's own trusted certificates). Without them, Acrobat shows the signature as "validity unknown", even though nothing is wrong with it. The OS's own check confirms the file hasn't changed since it was signed. It doesn't check certificate authorities, and it says so.

## When something's off
- **The OS says the helper isn't running**: is the Mac awake and on the network? Run `launchctl print gui/$(id -u)/net.bruceworks.os-signer | head`, and check the log.
- **The OS says it's waiting for the card**: reseat the card. `os-signer list` should show it.
- **"The OS doesn't know this Mac"** in the log: it was unpaired. Make a new code in Settings → Signing and run `install.sh` again.
- **A Keychain prompt after an update** ("os-signer wants to use … OS Signer"): a rebuilt helper is a new program to the Keychain. Choose **Always Allow**.

## For developers
- `./build.sh` builds `build/os-signer` with `swiftc` (Apple frameworks only: Security, CryptoTokenKit, CryptoKit, Foundation). `build/os-signer self-test` runs its own checks: the DER reader, what may be signed, key usage, the OS address.
- **Without a card**: `./dev-keychain.sh make ~/Projects/.office-fixtures/cac` makes a throwaway keychain file with a test CA, an RSA and an EC signing identity, and an authentication-only one. It never touches the login keychain or the keychain search list. Then, against a dev OS (`node --watch server/index.ts`, port from `bwos.config.json`):
  ```bash
  KC=~/Projects/.office-fixtures/cac/os-signer-test.keychain-db
  build/os-signer self-test --keychain $KC            # signs with each test identity and checks it
  build/os-signer pair --server http://127.0.0.1:4150 --code <from Settings → Signing> --keychain $KC
  build/os-signer run --server http://127.0.0.1:4150 --keychain $KC --yes
  ```
  `--yes` skips the on-screen question. It's refused without `--keychain`. With `--keychain`, the pairing is kept in a file beside the test keychain (`….pairing.json`, mode 600), not in any keychain, so a rebuilt helper doesn't stop at a Keychain prompt. `./dev-keychain.sh remove <folder>` deletes it all.
- Server side: `server/office-cac.ts`, routes `/os/api/signer/*` (the helper) and `/os/api/office/cac/*`, tests `test/office-cac*.test.ts`. How it was built is recorded in `docs/OFFICE-CLEAN-ROOM.md`.

Files: `Sources/` (the Swift code), `Info.plist` (its name, put into the binary), `build.sh`, `install.sh`, `uninstall.sh`, `dev-keychain.sh`.
