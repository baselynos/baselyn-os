// OS Signer: its own checks, run with `os-signer self-test`. They need no card and no network: the DER reader, the
// rule about what may be signed, key usage, the OS's address. With --keychain <file> it also signs with each signing
// identity there and checks the signature against the certificate, which is the same call a card answers.
import Foundation

struct Checks {
  var passed = 0, failed: [String] = []
  mutating func that(_ ok: Bool, _ what: String) { if ok { passed += 1 } else { failed.append(what) } }
}

func selfTest(source: Source?) -> Bool {
  var c = Checks()
  // DER: read what's written, refuse what isn't DER
  let sample = der(0x30, oid("1.2.840.113549.1.9.16.2.47"), der(0x04, [1, 2, 3]))
  if let t = try? tlv(sample, 0, sample.count), let k = try? kids(sample, t) {
    c.that(k.count == 2 && (try? oidText(sample, k[0])) == "1.2.840.113549.1.9.16.2.47" && body(sample, k[1]) == [1, 2, 3], "DER: a written OID and octet string read back")
  } else { c.that(false, "DER: a written sequence reads back") }
  c.that((try? tlv([0x30, 0x80, 0, 0], 0, 4)) == nil, "DER: indefinite length refused")
  c.that((try? tlv([0x30, 0x05, 1], 0, 3)) == nil, "DER: a length past the end refused")
  c.that((try? tlv([0x1f, 0x01, 0], 0, 3)) == nil, "DER: long-form tags refused")
  let long = der(0x04, [UInt8](repeating: 9, count: 300))
  c.that((try? tlv(long, 0, long.count))?.end == long.count, "DER: two-byte lengths")

  // what may be signed: signed attributes for a document, for this certificate only
  let cert = Array("stand-in for a card's certificate".utf8), other = Array("someone else's".utf8)
  let ct = der(0x30, oid(OID.contentType), der(0x31, oid(OID.data)))
  let md = der(0x30, oid(OID.messageDigest), der(0x31, der(0x04, [UInt8](repeating: 7, count: 32))))
  let ess = { (c: [UInt8], alg: [UInt8]) in der(0x30, oid(OID.signingCertV2), der(0x31, der(0x30, der(0x30, der(0x30, alg, der(0x04, sha256(c))))))) }
  let st = der(0x30, oid(OID.signingTime), der(0x31, der(0x17, Array("261011120000Z".utf8))))
  let set = { (parts: [[UInt8]]) in der(0x31, parts.flatMap { $0 }) }
  c.that(checkSignedAttributes(set([ct, ess(cert, []), md]), cert: cert) == nil, "attributes: PAdES content type, signing-certificate-v2, digest")
  c.that(checkSignedAttributes(set([ct, st, md, ess(cert, [])]), cert: cert) == nil, "attributes: a signing time may come along")
  c.that(checkSignedAttributes(set([ct, ess(cert, der(0x30, oid(OID.sha256))), md]), cert: cert) == nil, "attributes: SHA-256 named outright")
  let refused: [(String, [UInt8])] = [
    ("another certificate's attributes", set([ct, ess(other, []), md])),
    ("a SHA-1 certificate hash", set([ct, ess(cert, der(0x30, oid("1.3.14.3.2.26"))), md])),
    ("no signing-certificate-v2", set([ct, md])),
    ("no content type", set([ess(cert, []), md])),
    ("content type not id-data", set([der(0x30, oid(OID.contentType), der(0x31, oid("1.2.840.113549.1.7.2"))), ess(cert, []), md])),
    ("a 20-byte digest", set([ct, ess(cert, []), der(0x30, oid(OID.messageDigest), der(0x31, der(0x04, [UInt8](repeating: 1, count: 20))))])),
    ("an attribute with no place here", set([ct, ess(cert, []), md, der(0x30, oid("1.2.3.4"), der(0x31, der(0x05)))])),
    ("the same attribute twice", set([ct, ct, ess(cert, []), md])),
    ("two values in one attribute", set([der(0x30, oid(OID.contentType), der(0x31, oid(OID.data), oid(OID.data))), ess(cert, []), md])),
    ("bytes after the set", set([ct, ess(cert, []), md]) + [0]),
    ("a sequence, not a set", der(0x30, ct, ess(cert, []), md)),
    ("a bare hash (a login challenge)", [UInt8](repeating: 0xab, count: 32)),
    ("a DigestInfo", der(0x30, der(0x30, oid(OID.sha256), der(0x05)), der(0x04, [UInt8](repeating: 1, count: 32)))),
    ("too big", set([ct, ess(cert, []), md, der(0x30, oid(OID.signingTime), der(0x31, der(0x04, [UInt8](repeating: 0, count: 4100))))])),
  ]
  for (what, bytes) in refused { c.that(checkSignedAttributes(bytes, cert: cert) != nil, "attributes refused: \(what)") }

  // key usage, from a certificate's extensions
  let certWith = { (bits: [UInt8]) in der(0x30, der(0x30, der(0xa0, der(0x02, [2])), der(0x02, [1]), der(0xa3, der(0x30, der(0x30, oid(OID.keyUsage), der(0x01, [0xff]), der(0x04, der(0x03, bits)))))), der(0x30), der(0x03, [0])) }
  let sign = keyUsage(certWith([6, 0xc0])), auth = keyUsage(certWith([7, 0x80])), none = keyUsage(der(0x30, der(0x30, der(0x02, [1])), der(0x30), der(0x03, [0])))
  c.that(sign?.digitalSignature == true && sign?.nonRepudiation == true, "key usage: the signing certificate")
  c.that(auth?.digitalSignature == true && auth?.nonRepudiation == false, "key usage: PIV authentication isn't for signing")
  c.that(none == nil, "key usage: none at all")

  // the OS's address
  c.that((try? Server("https://os.example.com/whatever"))?.origin == "https://os.example.com", "address: https, path dropped")
  c.that((try? Server("http://127.0.0.1:4150"))?.origin == "http://127.0.0.1:4150", "address: plain http to this Mac")
  c.that((try? Server("http://192.168.50.13:3000")) == nil, "address: plain http over the LAN needs --allow-http")
  c.that((try? Server("http://192.168.50.13:3000", allowHTTP: true)) != nil, "address: … and works with it")
  c.that((try? Server("ftp://os.local")) == nil && (try? Server("https://user:pw@os.local")) == nil && (try? Server("os.local")) == nil, "address: anything else refused")

  // the same signing call a card answers, with the test keychain's identities
  if let source {
    let all = identities(source), signing = all.filter(\.signing)
    c.that(!signing.isEmpty, "test keychain: a signing identity is there")
    for id in signing {
      let attrs = set([ct, ess(id.der, []), md])
      c.that(checkSignedAttributes(attrs, cert: id.der) == nil, "test keychain: attributes for \(id.name)")
      switch cardSign(id, attrs) {
      case .success(let sig): c.that(verifies(id, attrs, sig), "test keychain: \(id.name) signs (\(id.jobAlgorithm)) and it checks out")
      case .failure(let why): c.that(false, "test keychain: \(id.name) didn't sign (\(why))")
      }
    }
    for id in all where !id.signing { print("  not for signing (left alone): \(id.name)") }
  }

  print("self-test: \(c.passed) checks passed\(c.failed.isEmpty ? "" : ", \(c.failed.count) failed")")
  for f in c.failed { print("  FAILED: \(f)") }
  return c.failed.isEmpty
}
