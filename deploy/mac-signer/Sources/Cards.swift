// OS Signer: the card's identities, through Apple's Security framework only. A smart card's certificates and keys show
// up as keychain items from CryptoTokenKit (kSecAttrAccessGroupToken, each with a kSecAttrTokenID); the private key
// stays on the card, and SecKeyCreateSignature asks the card to sign. macOS shows its own PIN prompt for that: nothing
// about the PIN passes through this program. For development, --keychain <file> uses a throwaway keychain file instead.
import CryptoTokenKit
import Foundation
import Security

struct Identity {
  let ref: SecIdentity
  let der: [UInt8]
  let fingerprint: String // SHA-256 of the certificate, the OS's name for it
  let name: String // the certificate's subject summary (on a CAC: LAST.FIRST.MIDDLE.EDIPI)
  let token: String? // kSecAttrTokenID: which card it's on
  let kind: String // "rsa" or "ec"
  let bits: Int
  let signing: Bool // keyUsage digitalSignature + nonRepudiation: the PIV "digital signature" certificate
  let chain: [[UInt8]] // what this Mac's keychains say issued it, leaf left out (certificates only)
  var algorithm: SecKeyAlgorithm { kind == "ec" ? .ecdsaSignatureMessageX962SHA256 : .rsaSignatureMessagePKCS1v15SHA256 }
  var jobAlgorithm: String { kind == "ec" ? "ecdsa-sha256" : "rsa-pkcs1-sha256" }
}

/// Where identities come from: the card reader (CryptoTokenKit), or a throwaway keychain file for development.
enum Source {
  case cards
  case keychain(SecKeychain, String)

  static func open(_ path: String?) throws -> Source {
    guard let path else { return .cards }
    var kc: SecKeychain?
    let st = SecKeychainOpen(path, &kc)
    guard st == errSecSuccess, let kc, FileManager.default.fileExists(atPath: path) else { throw SignerError("Couldn't open the keychain file \(path) (\(st)).") }
    return .keychain(kc, path)
  }
  var isDev: Bool { if case .keychain = self { return true } else { return false } }
}

struct SignerError: Error, CustomStringConvertible { let description: String; init(_ s: String) { description = s } }

func certificateDER(_ c: SecCertificate) -> [UInt8] { [UInt8](SecCertificateCopyData(c) as Data) }

/// What this Mac's keychains know about who issued `cert` (DoD ID CA, DoD Root CA, after DoD InstallRoot), without
/// asking the network. Certificates only; trust isn't the question here, the OS server checks every link itself.
func issuers(of cert: SecCertificate, source: Source) -> [[UInt8]] {
  var trust: SecTrust?, extra: [SecCertificate] = []
  if case .keychain(let kc, _) = source { // a test keychain isn't searched by default: offer its certificates outright
    var out: CFTypeRef?
    let q: [String: Any] = [kSecClass as String: kSecClassCertificate, kSecMatchSearchList as String: [kc], kSecReturnRef as String: true, kSecMatchLimit as String: kSecMatchLimitAll]
    if SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let all = out as? [SecCertificate] { extra = all }
  }
  guard SecTrustCreateWithCertificates(([cert] + extra) as CFArray, SecPolicyCreateBasicX509(), &trust) == errSecSuccess, let trust else { return [] }
  SecTrustSetNetworkFetchAllowed(trust, false)
  _ = SecTrustEvaluateWithError(trust, nil)
  let chain = (SecTrustCopyCertificateChain(trust) as? [SecCertificate]) ?? []
  return chain.dropFirst().prefix(5).map(certificateDER)
}

/// Every identity on the cards in the readers (or in the dev keychain), the signing ones first.
func identities(_ source: Source) -> [Identity] {
  var q: [String: Any] = [
    kSecClass as String: kSecClassIdentity,
    kSecReturnRef as String: true,
    kSecReturnAttributes as String: true,
    kSecMatchLimit as String: kSecMatchLimitAll,
  ]
  switch source {
  case .cards: q[kSecAttrAccessGroup as String] = kSecAttrAccessGroupToken
  case .keychain(let kc, _): q[kSecMatchSearchList as String] = [kc]
  }
  var out: CFTypeRef?
  guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let rows = out as? [[String: Any]] else { return [] }
  var seen = Set<String>(), list: [Identity] = []
  for row in rows {
    guard let any = row[kSecValueRef as String], CFGetTypeID(any as CFTypeRef) == SecIdentityGetTypeID() else { continue }
    let id = any as! SecIdentity
    var cert: SecCertificate?
    guard SecIdentityCopyCertificate(id, &cert) == errSecSuccess, let cert else { continue }
    let token = row[kSecAttrTokenID as String] as? String
    if case .cards = source, token == nil { continue } // a card's identity always names its token
    let bytes = certificateDER(cert), fp = hex(sha256(bytes))
    guard !seen.contains(fp), let key = SecCertificateCopyKey(cert), let attrs = SecKeyCopyAttributes(key) as? [String: Any] else { continue }
    seen.insert(fp)
    let type = attrs[kSecAttrKeyType as String] as? String
    let kind = type == (kSecAttrKeyTypeECSECPrimeRandom as String) ? "ec" : type == (kSecAttrKeyTypeRSA as String) ? "rsa" : "other"
    let ku = keyUsage(bytes)
    let signing = kind != "other" && ku?.digitalSignature == true && ku?.nonRepudiation == true
    list.append(Identity(
      ref: id, der: bytes, fingerprint: fp, name: (SecCertificateCopySubjectSummary(cert) as String?) ?? "Unnamed certificate", token: token,
      kind: kind, bits: (attrs[kSecAttrKeySizeInBits as String] as? Int) ?? 0, signing: signing, chain: signing ? issuers(of: cert, source: source) : []))
  }
  return list.sorted { $0.signing && !$1.signing }
}

/// Why the card didn't sign, in the words the OS server knows (server/office-cac.ts REFUSED).
enum Refusal: Error { case pinCancelled, pin, card, error(String) }

/// Ask the card (or the dev keychain) to sign `data`. macOS shows its own PIN prompt here when the card wants it.
func cardSign(_ id: Identity, _ data: [UInt8]) -> Result<[UInt8], Refusal> {
  var key: SecKey?
  let st = SecIdentityCopyPrivateKey(id.ref, &key)
  guard st == errSecSuccess, let key else { return .failure(.card) }
  guard SecKeyIsAlgorithmSupported(key, .sign, id.algorithm) else { return .failure(.error("the card's key can't do \(id.jobAlgorithm)")) }
  var err: Unmanaged<CFError>?
  if let sig = SecKeyCreateSignature(key, id.algorithm, Data(data) as CFData, &err) { return .success([UInt8](sig as Data)) }
  guard let e = err?.takeRetainedValue() else { return .failure(.error("no answer from the card")) }
  let ns = e as Error as NSError
  switch (ns.domain, ns.code) {
  case (NSOSStatusErrorDomain, Int(errSecUserCanceled)), (TKErrorDomain, TKError.Code.canceledByUser.rawValue): return .failure(.pinCancelled)
  case (NSOSStatusErrorDomain, Int(errSecAuthFailed)), (TKErrorDomain, TKError.Code.authenticationFailed.rawValue): return .failure(.pin)
  case (TKErrorDomain, TKError.Code.tokenNotFound.rawValue), (TKErrorDomain, TKError.Code.communicationError.rawValue),
       (TKErrorDomain, TKError.Code.objectNotFound.rawValue), (NSOSStatusErrorDomain, Int(errSecItemNotFound)): return .failure(.card)
  default: return .failure(.error("\(ns.domain) \(ns.code)"))
  }
}

/// Check a signature against the certificate's public key (the self-test, and a last look before it's sent).
func verifies(_ id: Identity, _ data: [UInt8], _ sig: [UInt8]) -> Bool {
  guard let c = SecCertificateCreateWithData(nil, Data(id.der) as CFData), let pub = SecCertificateCopyKey(c) else { return false }
  return SecKeyVerifySignature(pub, id.algorithm, Data(data) as CFData, Data(sig) as CFData, nil)
}

/// Tells `changed` whenever a card goes into or comes out of a reader.
final class CardWatch {
  private let watcher = TKTokenWatcher()
  init(_ changed: @escaping () -> Void) {
    watcher.setInsertionHandler { [weak self] tokenID in
      changed()
      self?.watcher.addRemovalHandler({ _ in changed() }, forTokenID: tokenID)
    }
  }
  var tokens: [String] { watcher.tokenIDs }
}
