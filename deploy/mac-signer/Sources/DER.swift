// OS Signer: the little DER (X.690) it needs, read by hand. Two jobs only:
//   • a certificate's key usage (RFC 5280 §4.2.1.3), to pick the card's signing certificate;
//   • checking that what a job asks the card to sign really is CMS signed attributes for a document (RFC 5652 §5.4,
//     RFC 5035, ETSI EN 319 142-1) made for this very certificate, and nothing else.
import CryptoKit
import Foundation

struct TLV { let tag: UInt8; let start: Int; let head: Int; let end: Int }
struct DERError: Error {}

/// One element at `at`, inside `limit`. DER only: definite lengths, short tags.
func tlv(_ b: [UInt8], _ at: Int, _ limit: Int) throws -> TLV {
  guard at >= 0, at + 2 <= limit, limit <= b.count, b[at] & 0x1f != 0x1f else { throw DERError() }
  var len = Int(b[at + 1]), head = at + 2
  if len == 0x80 { throw DERError() }
  if len & 0x80 != 0 {
    let n = len & 0x7f
    guard n >= 1, n <= 4, head + n <= limit else { throw DERError() }
    len = 0
    for i in 0..<n { len = len * 256 + Int(b[head + i]) }
    head += n
  }
  guard len >= 0, head + len <= limit else { throw DERError() }
  return TLV(tag: b[at], start: at, head: head, end: head + len)
}
func kids(_ b: [UInt8], _ t: TLV) throws -> [TLV] {
  var out: [TLV] = [], p = t.head
  while p < t.end { let k = try tlv(b, p, t.end); out.append(k); p = k.end }
  return out
}
func body(_ b: [UInt8], _ t: TLV) -> [UInt8] { Array(b[t.head..<t.end]) }
func oidText(_ b: [UInt8], _ t: TLV) throws -> String {
  guard t.tag == 0x06, t.end > t.head else { throw DERError() }
  var ids: [Int] = [], n = 0
  for x in body(b, t) { n = n * 128 + Int(x & 0x7f); if x & 0x80 == 0 { ids.append(n); n = 0 } }
  guard let first = ids.first else { throw DERError() }
  let a = first < 80 ? first / 40 : 2
  return ([a, first - 40 * a] + ids.dropFirst()).map(String.init).joined(separator: ".")
}

// ── Writing (for the self-test's own samples) ──
func der(_ tag: UInt8, _ parts: [UInt8]...) -> [UInt8] {
  let content = parts.flatMap { $0 }, n = content.count
  let len: [UInt8] = n < 0x80 ? [UInt8(n)] : n < 0x100 ? [0x81, UInt8(n)] : [0x82, UInt8(n >> 8), UInt8(n & 0xff)]
  return [tag] + len + content
}
func oid(_ s: String) -> [UInt8] {
  let p = s.split(separator: ".").compactMap { Int($0) }
  var out: [UInt8] = [UInt8(p[0] * 40 + p[1])]
  for n in p.dropFirst(2) {
    var seven: [UInt8] = [UInt8(n & 0x7f)], v = n >> 7
    while v > 0 { seven.insert(UInt8((v & 0x7f) | 0x80), at: 0); v >>= 7 }
    out += seven
  }
  return der(0x06, out)
}

func sha256(_ b: [UInt8]) -> [UInt8] { Array(SHA256.hash(data: Data(b))) }
func hex(_ b: [UInt8]) -> String { b.map { String(format: "%02x", $0) }.joined() }

enum OID {
  static let data = "1.2.840.113549.1.7.1", contentType = "1.2.840.113549.1.9.3", messageDigest = "1.2.840.113549.1.9.4"
  static let signingTime = "1.2.840.113549.1.9.5", signingCertV2 = "1.2.840.113549.1.9.16.2.47", sha256 = "2.16.840.1.101.3.4.2.1"
  static let keyUsage = "2.5.29.15"
}

/// digitalSignature and nonRepudiation from the certificate's key usage; nil when it has none (or can't be read).
func keyUsage(_ cert: [UInt8]) -> (digitalSignature: Bool, nonRepudiation: Bool)? {
  guard let c = try? tlv(cert, 0, cert.count), let top = try? kids(cert, c), let tbs = top.first,
        let fields = try? kids(cert, tbs), let ext = fields.first(where: { $0.tag == 0xa3 }),
        let list = try? kids(cert, ext).first, let all = try? kids(cert, list) else { return nil }
  for e in all {
    guard let p = try? kids(cert, e), p.count >= 2, (try? oidText(cert, p[0])) == OID.keyUsage, let value = p.last, value.tag == 0x04 else { continue }
    let inner = body(cert, value)
    guard let bits = try? tlv(inner, 0, inner.count), bits.tag == 0x03, bits.end - bits.head >= 2 else { return nil }
    let first = inner[bits.head + 1]
    return (first & 0x80 != 0, first & 0x40 != 0)
  }
  return nil
}

/// What a job hands the card must be CMS signed attributes for a document, made for `cert`: a SET of single-valued
/// attributes with content type id-data, a 32-byte (SHA-256) message digest and signing-certificate-v2 whose first
/// certHash is this certificate's SHA-256; signing-time may also be there; nothing else may. Nil = fine, else why not.
func checkSignedAttributes(_ a: [UInt8], cert: [UInt8]) -> String? {
  guard a.count >= 16, a.count <= 4096 else { return "the bytes to sign are the wrong size for signed attributes" }
  guard let set = try? tlv(a, 0, a.count), set.tag == 0x31, set.end == a.count, let attrs = try? kids(a, set) else { return "the bytes to sign aren't a set of signed attributes" }
  var found: [String: [UInt8]] = [:]
  for attr in attrs {
    guard attr.tag == 0x30, let p = try? kids(a, attr), p.count == 2, let type = try? oidText(a, p[0]), p[1].tag == 0x31,
          let values = try? kids(a, p[1]), values.count == 1 else { return "an attribute isn't shaped like one" }
    guard [OID.contentType, OID.messageDigest, OID.signingCertV2, OID.signingTime].contains(type) else { return "an attribute that has no place in a document signature (\(type))" }
    guard found[type] == nil else { return "an attribute is there twice" }
    found[type] = Array(a[values[0].start..<values[0].end])
  }
  guard let ct = found[OID.contentType], let t = try? tlv(ct, 0, ct.count), (try? oidText(ct, t)) == OID.data else { return "the content type isn't a document's (id-data)" }
  guard let md = found[OID.messageDigest], let m = try? tlv(md, 0, md.count), m.tag == 0x04, m.end - m.head == 32, m.end == md.count else { return "the message digest isn't a SHA-256 digest" }
  // SigningCertificateV2 ::= SEQUENCE { certs SEQUENCE OF ESSCertIDv2, … }; ESSCertIDv2 ::= SEQUENCE { hashAlgorithm DEFAULT sha256, certHash, … }
  guard let ess = found[OID.signingCertV2], let s = try? tlv(ess, 0, ess.count), s.tag == 0x30, let certs = try? kids(ess, s).first, certs.tag == 0x30,
        let id = try? kids(ess, certs).first, id.tag == 0x30, var fields = try? kids(ess, id), !fields.isEmpty else { return "there's no signing-certificate-v2 naming the certificate" }
  if fields[0].tag == 0x30 { // an explicit hash algorithm: it has to be SHA-256
    guard let alg = try? kids(ess, fields[0]).first, (try? oidText(ess, alg)) == OID.sha256 else { return "signing-certificate-v2 uses a hash other than SHA-256" }
    fields.removeFirst()
  }
  guard let hash = fields.first, hash.tag == 0x04, body(ess, hash) == sha256(cert) else { return "signing-certificate-v2 names a different certificate" }
  return nil
}
