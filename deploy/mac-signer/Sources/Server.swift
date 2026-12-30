// OS Signer: talking to the OS. Outbound only (this Mac asks; nothing listens here), JSON over HTTPS, or plain HTTP to
// a dev server on this Mac. Every call but pairing carries the device secret; no cookies, no cache.
import Foundation

let VERSION = "1.0.0"

struct Server {
  let origin: String // scheme://host[:port], nothing after it

  /// https anywhere; http only to this Mac itself (a dev server), unless --allow-http says the LAN is fine.
  init(_ raw: String, allowHTTP: Bool = false) throws {
    guard let u = URLComponents(string: raw.trimmingCharacters(in: .whitespaces)), let scheme = u.scheme?.lowercased(), let host = u.host, !host.isEmpty,
          scheme == "https" || scheme == "http", u.user == nil, u.password == nil else { throw SignerError("The OS's address should look like https://os.example.com") }
    let local = ["127.0.0.1", "localhost", "::1"].contains(host.lowercased())
    if scheme == "http" && !local && !allowHTTP { throw SignerError("Use the OS's https:// address. Plain http would send the pairing over the network unprotected (add --allow-http to do it anyway).") }
    origin = "\(scheme)://\(host.contains(":") ? "[\(host)]" : host)\(u.port.map { ":\($0)" } ?? "")"
  }
  var host: String { URLComponents(string: origin)?.host ?? origin }
}

struct Reply { let status: Int; let json: [String: Any]; var error: String { json["error"] as? String ?? "the OS answered \(status)" } }

final class Client {
  let server: Server
  var secret: String?
  private let session: URLSession

  init(_ server: Server, secret: String?) {
    self.server = server
    self.secret = secret
    let c = URLSessionConfiguration.ephemeral
    c.httpCookieStorage = nil
    c.urlCache = nil
    c.waitsForConnectivity = false
    c.timeoutIntervalForRequest = 60
    session = URLSession(configuration: c)
  }

  func call(_ method: String, _ path: String, json: [String: Any]? = nil, timeout: TimeInterval = 30) async throws -> Reply {
    guard let url = URL(string: server.origin + path) else { throw SignerError("bad path") }
    var r = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
    r.httpMethod = method
    r.setValue("OS Signer/\(VERSION)", forHTTPHeaderField: "User-Agent")
    r.setValue("application/json", forHTTPHeaderField: "Accept")
    if let secret { r.setValue("Bearer \(secret)", forHTTPHeaderField: "Authorization") }
    if let json {
      r.httpBody = try JSONSerialization.data(withJSONObject: json)
      r.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    let (data, res) = try await session.data(for: r)
    let status = (res as? HTTPURLResponse)?.statusCode ?? 0
    let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    return Reply(status: status, json: obj)
  }
}
