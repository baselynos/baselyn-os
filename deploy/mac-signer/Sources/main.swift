// OS Signer: signs PDFs for Bruce Works OS with the CAC in this Mac's card reader. See deploy/mac-signer/README.md.
//   os-signer pair --server https://os.example.com --code ABCDE-FGHJK [--name "Bruce's MacBook"]
//   os-signer run --server https://os.example.com          (what the LaunchAgent runs)
//   os-signer list                                                   (the identities on the card, and which one signs)
//   os-signer unpair --server https://os.example.com
//   os-signer self-test
// Development only: --keychain <file> uses a throwaway keychain file instead of a card (and keeps the pairing beside it),
// and --yes skips the on-screen question; --yes works only with --keychain.
import Foundation

func usage() -> Never {
  print("""
    OS Signer \(VERSION): signs PDFs for Baselyn OS with the CAC in this Mac's card reader.
      os-signer pair --server <https://…> --code <ABCDE-FGHJK> [--name <this Mac>]
      os-signer run --server <https://…>
      os-signer list
      os-signer unpair --server <https://…>
      os-signer self-test
    Options: --allow-http (an http:// address on the LAN), --keychain <file> and --yes (development with a test keychain).
    """)
  exit(2)
}

var args = Array(CommandLine.arguments.dropFirst())
guard let command = args.first else { usage() }
args.removeFirst()
var opts: [String: String] = [:], flags = Set<String>()
while let a = args.first {
  args.removeFirst()
  guard a.hasPrefix("--") else { print("Unexpected: \(a)"); usage() }
  let k = String(a.dropFirst(2))
  if ["yes", "allow-http", "verbose"].contains(k) { flags.insert(k); continue }
  guard let v = args.first else { print("--\(k) needs a value"); usage() }
  args.removeFirst()
  opts[k] = v
}
@Sendable func fail(_ s: String) -> Never { FileHandle.standardError.write("os-signer: \(s)\n".data(using: .utf8)!); exit(1) }

let source: Source
do { source = try Source.open(opts["keychain"]) } catch { fail("\(error)") }
if flags.contains("yes") && !source.isDev { fail("--yes only works with a test keychain (--keychain). With a real card, every signature is confirmed on screen.") }
func server() -> Server {
  guard let s = opts["server"] else { fail("Say which OS: --server https://os.example.com") }
  do { return try Server(s, allowHTTP: flags.contains("allow-http")) } catch { fail("\(error)") }
}
func blocking(_ f: @escaping @Sendable () async -> Void) -> Never {
  Task { await f(); exit(0) }
  dispatchMain()
}

switch command {
case "version", "--version": print("OS Signer \(VERSION)")
case "self-test": exit(selfTest(source: source.isDev ? source : nil) ? 0 : 1)
case "list":
  let all = identities(source)
  if all.isEmpty { print(source.isDev ? "No identities in that keychain." : "No card found. Is the CAC in the reader, all the way in?") }
  for id in all {
    print("\(id.signing ? "SIGNS " : "      ") \(id.name)  \(id.kind.uppercased()) \(id.bits)  sha256:\(id.fingerprint.prefix(16))…\(id.token.map { "  token \($0)" } ?? "")\(id.signing ? "  issuers known here: \(id.chain.count)" : "")")
  }
  if !all.isEmpty && !all.contains(where: \.signing) { print("None of these is a signing certificate (key usage digitalSignature + nonRepudiation).") }
case "pair":
  let s = server()
  guard let code = opts["code"] else { fail("Give the pairing code from the OS: Settings → Signing → Pair a Mac.") }
  let name = opts["name"] ?? Host.current().localizedName ?? "Mac"
  blocking {
    do {
      let r = try await Client(s, secret: nil).call("POST", "/os/api/signer/pair", json: ["code": code, "name": name])
      guard r.status == 200, let secret = r.json["secret"] as? String, secret.hasPrefix("bws_") else { fail(r.error) }
      try saveSecret(secret, server: s.origin, source: source)
      print("Paired with \(s.origin) as “\(r.json["name"] as? String ?? name)”. The pairing is kept in \(source.isDev ? "a file beside the test keychain" : "this Mac's Keychain").")
    } catch { fail("Couldn't reach \(s.origin): \(error)") }
  }
case "unpair":
  let s = server()
  blocking {
    if let secret = loadSecret(server: s.origin, source: source) {
      let r = try? await Client(s, secret: secret).call("DELETE", "/os/api/signer/device")
      print(r?.status == 200 ? "The OS has forgotten this Mac." : "The OS couldn't be told (\(r?.error ?? "no answer")); unpair it in Settings → Signing too.")
    }
    print(deleteSecret(server: s.origin, source: source) ? "Removed the pairing from this Mac." : "There was no pairing on this Mac for \(s.origin).")
  }
case "run":
  let s = server()
  guard let secret = loadSecret(server: s.origin, source: source) else { fail("This Mac isn't paired with \(s.origin). Run install.sh with a pairing code from Settings → Signing.") }
  let agent = Agent(client: Client(s, secret: secret), source: source, autoYes: flags.contains("yes"))
  Task { await agent.run() }
  dispatchMain()
default: usage()
}
