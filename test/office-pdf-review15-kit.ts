// Round 15's shared fixture: a signed file whose signature dictionary spells its names with #xx escapes, signed again
// over what it then holds (test/office-pdf-review15*.test.ts).
import { sign as rsaSign } from "node:crypto";
import { der, oid, type Who } from "./office-cac-helpers.ts";

/** A CMS (SignedData, detached, no signed attributes: RFC 5652) over `ranges`, signed with `who`'s key. */
export function cms(who: Who, ranges: Buffer[]): Buffer {
  const sig = rsaSign("sha256", Buffer.concat(ranges), who.key), seq = (...p: Uint8Array[]) => der(0x30, ...p), sha = seq(oid("2.16.840.1.101.3.4.2.1"));
  const sid = seq(seq(), der(2, Buffer.from([1]))); // (an issuer and serial that name nobody: the check then tries the certificate the CMS carries)
  const si = seq(der(2, Buffer.from([1])), sid, sha, seq(oid("1.2.840.113549.1.1.1"), Buffer.from([5, 0])), der(4, sig));
  return seq(oid("1.2.840.113549.1.7.2"), der(0xa0, seq(der(2, Buffer.from([1])), der(0x31, sha), seq(oid("1.2.840.113549.1.7.1")), der(0xa0, who.der), der(0x31, si))));
}
/** `signed` (made by server/office-sign.ts) with its signature dictionary saying /Byte#52ange and /Cont#65nts, signed
 *  again over what it now holds (same length: the padding after the byte ranges gives up the four characters). */
export function respell(signed: Buffer, who: Who): Buffer {
  const pdf = Buffer.from(signed), at = pdf.lastIndexOf("/ByteRange"), m = /^\/ByteRange \[0 (\d+) (\d+) (\d+)\](\s+)\/Contents </.exec(pdf.toString("latin1", at, at + 120));
  if (!m || m[4].length < 5) throw new Error("not laid out as office-sign writes it");
  const [gs, ge] = [Number(m[1]), Number(m[2])];
  pdf.write(`/Byte#52ange [0 ${m[1]} ${m[2]} ${m[3]}]${m[4].slice(4)}/Cont#65nts <`, at, "latin1");
  const hex = cms(who, [pdf.subarray(0, gs), pdf.subarray(ge)]).toString("hex");
  if (hex.length > ge - gs - 2) throw new Error("no room");
  pdf.write(hex.padEnd(ge - gs - 2, "0"), gs + 1, "latin1");
  return pdf;
}
