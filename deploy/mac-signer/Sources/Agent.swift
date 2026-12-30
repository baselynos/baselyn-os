// OS Signer: the agent that runs in the owner's login session (a LaunchAgent). It watches the card readers, tells the OS
// which signing certificates are in them (certificates only), and long-polls the OS for signing jobs. For each job it
//   1. checks the bytes are signed attributes for a document, made for the card's own signing certificate;
//   2. shows its own confirmation on this Mac, naming the document and the OS asking;
//   3. asks the OS the job is still wanted, then asks the card to sign (macOS shows the PIN prompt);
//   4. posts the signature back.
// It never signs without a job that passed all of that, never starts on one older than its time limit (2 minutes),
// and keeps no keys: the private key is on the card, and the only secret here is the device secret in the Keychain.
import CoreFoundation
import Foundation

func log(_ s: String) {
  let line = "\(ISO8601DateFormatter().string(from: Date())) \(s)\n"
  FileHandle.standardError.write(line.data(using: .utf8)!)
}
/// Text from the OS that goes on screen: one line, no control characters, not too long.
func shown(_ v: Any?, _ max: Int = 160) -> String {
  let s = (v as? String ?? "").unicodeScalars.map { CharacterSet.controlCharacters.contains($0) ? " " : String($0) }.joined()
  let t = s.split(separator: " ", omittingEmptySubsequences: true).joined(separator: " ")
  return t.count > max ? String(t.prefix(max - 1)) + "…" : t
}

enum Answer { case sign, no, timedOut }
/// The Mac's own confirmation (CFUserNotification: no app needed). The default button signs; closing it, Don't sign
/// or letting the time run out doesn't.
func confirmOnScreen(title: String, message: String, seconds: Double) async -> Answer {
  await withCheckedContinuation { done in
    DispatchQueue.global(qos: .userInitiated).async {
      var flags: CFOptionFlags = 0
      let r = CFUserNotificationDisplayAlert(seconds, CFOptionFlags(kCFUserNotificationCautionAlertLevel), nil, nil, nil, title as CFString, message as CFString, "Sign" as CFString, "Don't sign" as CFString, nil, &flags)
      // responses: 0 default (Sign), 1 alternate (Don't sign), 2 other, 3 cancel (it timed out)
      done.resume(returning: r != 0 ? .no : flags & 0x3 == 0 ? .sign : flags & 0x3 == 3 ? .timedOut : .no)
    }
  }
}

final class Agent: @unchecked Sendable {
  let client: Client
  let source: Source
  let autoYes: Bool
  private var ids: [Identity] = []
  private var dirty = true, nextScan = Date.distantPast
  private var reported: [String]? = nil, logged: [String]? = nil
  private var poller: Task<Reply, Error>?
  private let lock = NSLock()
  private var watch: CardWatch?

  init(client: Client, source: Source, autoYes: Bool) { self.client = client; self.source = source; self.autoYes = autoYes }

  private func changed() {
    let p = lock.withLock { dirty = true; return poller }
    p?.cancel() // ask again now, with the new cards
  }
  private func rescan() {
    let due = lock.withLock { let d = dirty || Date() > nextScan; dirty = false; return d }
    guard due else { return }
    let all = identities(source)
    ids = all.filter(\.signing)
    nextScan = Date().addingTimeInterval(300)
    let fps = ids.map(\.fingerprint)
    if fps != logged {
      logged = fps
      log(ids.isEmpty ? (all.isEmpty ? "No card in the reader." : "A card is in, but none of its certificates is for signing.") : "Card in the reader: \(ids.map { "\($0.name) (\($0.kind.uppercased()) \($0.bits))" }.joined(separator: ", ")).")
    }
  }
  private func report() async throws {
    let cards = ids.map { ["cert": Data($0.der).base64EncodedString(), "chain": $0.chain.map { Data($0).base64EncodedString() }] }
    let r = try await client.call("PUT", "/os/api/signer/cards", json: ["cards": cards])
    guard r.status == 200 else { throw SignerError(r.error) }
    reported = ids.map(\.fingerprint)
  }

  func run() async -> Never {
    if case .cards = source { watch = CardWatch { [weak self] in self?.changed() } }
    log("OS Signer \(VERSION) is running for \(client.server.origin)\(source.isDev ? " (test keychain)" : "").")
    var wait = 2.0
    while true {
      rescan()
      do {
        if reported != ids.map(\.fingerprint) { try await report() }
        let path = "/os/api/signer/jobs?cards=\(ids.map(\.fingerprint).joined(separator: ","))&wait=25"
        let t = Task { [client] in try await client.call("GET", path, timeout: 45) }
        let again = lock.withLock { poller = t; return dirty }
        if again { t.cancel() }
        let r = try await t.value
        lock.withLock { poller = nil }
        switch r.status {
        case 200:
          if wait > 2 { log("Connected to the OS again.") }
          wait = 2
          if r.json["need"] as? String == "cards" { reported = nil; continue }
          if let job = r.json["job"] as? [String: Any] { await handle(job) }
        case 403:
          log("The OS doesn't know this Mac (it was unpaired, or the pairing is for another OS). Pair it again with install.sh.")
          try? await Task.sleep(nanoseconds: 120_000_000_000)
        default:
          log("The OS said: \(r.error). Trying again in \(Int(wait)) s.")
          try? await Task.sleep(nanoseconds: UInt64(wait * 1e9)); wait = min(wait * 2, 30)
        }
      } catch {
        lock.withLock { poller = nil }
        if error is CancellationError || (error as? URLError)?.code == .cancelled { continue }
        log("Can't reach the OS (\((error as? URLError)?.localizedDescription ?? String(describing: error))). Trying again in \(Int(wait)) s.")
        try? await Task.sleep(nanoseconds: UInt64(wait * 1e9)); wait = min(wait * 2, 30)
      }
    }
  }

  func handle(_ j: [String: Any]) async {
    let received = Date()
    guard let id = j["id"] as? String, id.range(of: "^[a-f0-9]{16}$", options: .regularExpression) != nil,
          let b64 = j["attrs"] as? String, let attrs = Data(base64Encoded: b64).map({ [UInt8]($0) }),
          let card = j["card"] as? String, let alg = j["alg"] as? String else { log("A job came without its parts, so it was ignored."); return }
    let ttl = min(max((j["ttl"] as? Double ?? 0) / 1000, 0), 120), deadline = received.addingTimeInterval(ttl)
    func refuse(_ why: String, _ detail: String = "") async {
      let r = try? await client.call("POST", "/os/api/signer/jobs/\(id)", json: ["refused": why, "detail": detail])
      log("Job \(id): not signed (\(why)\(detail.isEmpty ? "" : ": \(detail)")). \(shown(r?.json["message"], 300))")
    }
    guard ttl > 0 else { await refuse("expired"); return }
    lock.withLock { dirty = true }
    rescan() // the card in the reader right now is what counts
    guard let me = ids.first(where: { $0.fingerprint == card }) else { await refuse("card"); return }
    guard me.jobAlgorithm == alg else { await refuse("error", "the OS asked for \(alg), and this card signs with \(me.jobAlgorithm)"); return }
    if let bad = checkSignedAttributes(attrs, cert: me.der) { await refuse("error", "OS Signer won't sign this: \(bad)"); return }

    let doc = shown(j["doc"]), name = shown(j["name"]), place = shown(j["where"]), reason = shown(j["reason"]), page = j["page"] as? Int ?? 0
    let os = shown(j["os"], 60).isEmpty ? "The OS" : shown(j["os"], 60), asker = shown(j["asker"], 40)
    let message = """
      \(os) (\(client.server.host)) is asking your CAC to sign a PDF.

      Document: \(doc)
      Saved as: \(name)\(place.isEmpty ? "" : " in \(place)")
      Page \(page)\(reason.isEmpty ? "" : ". Reason: \(reason)")
      Certificate: \(me.name)\(asker.isEmpty ? "" : "\nAsked from: \(asker)")

      If you didn't just ask for this, choose Don't sign. If you sign, macOS asks for your card's PIN next.
      """
    log("Job \(id): \(doc) → \(name). Asking on screen.")
    let answer: Answer
    if autoYes { log("Test keychain: --yes, so the on-screen question is skipped."); answer = .sign }
    else { answer = await confirmOnScreen(title: "Sign with your CAC?", message: message, seconds: max(1, deadline.timeIntervalSinceNow)) }
    switch answer {
    case .no: await refuse("declined"); return
    case .timedOut: await refuse("expired"); return
    case .sign: break
    }
    guard let still = try? await client.call("GET", "/os/api/signer/jobs/\(id)"), still.status == 200, still.json["state"] as? String == "confirm" else {
      log("Job \(id): called off in the OS before the card signed. Nothing was signed."); return
    }
    guard Date() < deadline else { await refuse("expired"); return }
    switch cardSign(me, attrs) {
    case .failure(.pinCancelled): await refuse("pin-cancelled")
    case .failure(.pin): await refuse("pin")
    case .failure(.card): await refuse("card")
    case .failure(.error(let why)): await refuse("error", why)
    case .success(let sig):
      guard verifies(me, attrs, sig) else { await refuse("error", "the card's signature didn't check out on this Mac"); return }
      do {
        let r = try await client.call("POST", "/os/api/signer/jobs/\(id)", json: ["signature": Data(sig).base64EncodedString()], timeout: 120)
        log("Job \(id): \(shown(r.json["message"], 300).isEmpty ? r.error : shown(r.json["message"], 300))")
      } catch { log("Job \(id): the card signed, but the OS couldn't be told (\(error)). It will time out there; sign again.") }
    }
  }
}
