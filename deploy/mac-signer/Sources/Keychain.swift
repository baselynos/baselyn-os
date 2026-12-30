// OS Signer: the device secret the OS gave this Mac when it was paired, kept in the login Keychain (a generic password:
// service net.bruceworks.os-signer, account = the OS's address). Never printed or logged.
// Development (--keychain <file>): the secret goes into a file beside that throwaway keychain (mode 600) instead, so the
// login keychain is never touched, and a rebuilt helper isn't stopped by a Keychain prompt for an item an earlier
// build made (the Keychain ties an item to the exact program that made it).
import Foundation
import Security

let SERVICE = "net.bruceworks.os-signer"

private func devFile(_ source: Source) -> URL? { if case .keychain(_, let path) = source { return URL(fileURLWithPath: path + ".pairing.json") } else { return nil } }
private func devSecrets(_ f: URL) -> [String: String] { (try? JSONSerialization.jsonObject(with: Data(contentsOf: f))) as? [String: String] ?? [:] }
private func writeDev(_ f: URL, _ all: [String: String]) throws {
  let data = try JSONSerialization.data(withJSONObject: all)
  FileManager.default.createFile(atPath: f.path, contents: nil, attributes: [.posixPermissions: 0o600])
  try data.write(to: f)
}

func saveSecret(_ secret: String, server: String, source: Source) throws {
  if let f = devFile(source) { var all = devSecrets(f); all[server] = secret; try writeDev(f, all); return }
  deleteSecret(server: server, source: source)
  let q: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: SERVICE, kSecAttrAccount as String: server,
    kSecAttrLabel as String: "OS Signer (\(server))", kSecValueData as String: Data(secret.utf8),
  ]
  let st = SecItemAdd(q as CFDictionary, nil)
  guard st == errSecSuccess else { throw SignerError("Couldn't keep the pairing in the Keychain (\(st)).") }
}

func loadSecret(server: String, source: Source) -> String? {
  if let f = devFile(source) { return devSecrets(f)[server] }
  let q: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: SERVICE, kSecAttrAccount as String: server,
    kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne,
  ]
  var out: CFTypeRef?
  guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
  return String(data: data, encoding: .utf8)
}

@discardableResult
func deleteSecret(server: String, source: Source) -> Bool {
  if let f = devFile(source) { var all = devSecrets(f); guard all.removeValue(forKey: server) != nil else { return false }; try? writeDev(f, all); return true }
  let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: SERVICE, kSecAttrAccount as String: server]
  return SecItemDelete(q as CFDictionary) == errSecSuccess
}
