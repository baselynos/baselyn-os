// PDFKit check (Mac only, for building Office): opens a PDF with PDFKit, Apple's PDF engine (what Preview and Safari
// use), and prints what it sees as one JSON object. No window is opened and no app is driven.
//
//   swift scripts/pdfkit-check.swift <file.pdf> [--password <pw>] [--png <dir>] [--scale <n>]
//   (or compiled once: swiftc -O scripts/pdfkit-check.swift -o <bin>; test/office-pdf-readers.ts does that)
//
// What it prints: whether it opened (and whether it's encrypted or still locked), the page count, each page's media
// and crop box and rotation, its text (the first 4,000 characters), every annotation's type, rectangle and contents,
// and for a form field its name, kind (/Tx /Btn /Ch /Sig), control (check box, radio, push button), value and
// check box / radio state (on, off or mixed, and the on state's name). With --png, each page drawn at --scale (default
// 1) pixels per point to <dir>/page-<n>.png, white behind it, its rotation applied.
// Exit 0 = opened (and unlocked), 1 = it didn't, 2 = usage.
import AppKit
import Foundation
import PDFKit

var args = Array(CommandLine.arguments.dropFirst())
func option(_ name: String) -> String? {
  guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
  let v = args[i + 1]
  args.removeSubrange(i...(i + 1))
  return v
}
let password = option("--password"), pngDir = option("--png"), scale = Double(option("--scale") ?? "1") ?? 1
guard let path = args.first, FileManager.default.fileExists(atPath: path) else {
  FileHandle.standardError.write("usage: swift scripts/pdfkit-check.swift <file.pdf> [--password <pw>] [--png <dir>] [--scale <n>]\n".data(using: .utf8)!)
  exit(2)
}

func emit(_ o: [String: Any], _ code: Int32) -> Never {
  let data = try! JSONSerialization.data(withJSONObject: o, options: [.prettyPrinted, .sortedKeys])
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write("\n".data(using: .utf8)!)
  exit(code)
}
func rect(_ r: CGRect) -> [Double] { [r.minX, r.minY, r.width, r.height].map { (Double($0) * 1000).rounded() / 1000 } }

var out: [String: Any] = ["file": path]
guard let doc = PDFDocument(url: URL(fileURLWithPath: path)) else { out["opened"] = false; emit(out, 1) }
out["opened"] = true
out["encrypted"] = doc.isEncrypted
if doc.isLocked, let pw = password { _ = doc.unlock(withPassword: pw) }
out["locked"] = doc.isLocked
if doc.isLocked { emit(out, 1) }
out["pageCount"] = doc.pageCount
// what the file lets whoever opened it do (an encrypted file's /P, unless it was opened with the permissions password)
out["access"] = doc.permissionsStatus == .owner ? "owner" : doc.permissionsStatus == .user ? "user" : "none"
out["allows"] = ["printing": doc.allowsPrinting, "copying": doc.allowsCopying, "changes": doc.allowsDocumentChanges, "assembly": doc.allowsDocumentAssembly, "commenting": doc.allowsCommenting, "formFilling": doc.allowsFormFieldEntry, "accessibility": doc.allowsContentAccessibility]

var pages: [[String: Any]] = []
for i in 0..<doc.pageCount {
  guard let page = doc.page(at: i) else { pages.append(["missing": true]); continue }
  var p: [String: Any] = ["media": rect(page.bounds(for: .mediaBox)), "crop": rect(page.bounds(for: .cropBox)), "rotation": page.rotation]
  p["text"] = String((page.string ?? "").prefix(4000))
  var annots: [[String: Any]] = []
  for a in page.annotations {
    var o: [String: Any] = ["type": a.type ?? "", "rect": rect(a.bounds)]
    if let c = a.contents, !c.isEmpty { o["contents"] = c }
    if (a.type ?? "") == "Widget" {
      o["field"] = a.fieldName ?? ""
      o["kind"] = a.widgetFieldType.rawValue
      if a.widgetFieldType == .button {
        switch a.widgetControlType { // (only a button's control type means anything)
        case .checkBoxControl: o["control"] = "check box"
        case .radioButtonControl: o["control"] = "radio"
        case .pushButtonControl: o["control"] = "push button"
        default: break
        }
        o["state"] = a.buttonWidgetState == .onState ? "on" : a.buttonWidgetState == .mixedState ? "mixed" : "off"
        o["onState"] = a.buttonWidgetStateString
      } else if let v = a.widgetStringValue { o["value"] = v }
    }
    annots.append(o)
  }
  p["annotations"] = annots
  if let dir = pngDir {
    let box = page.bounds(for: .cropBox), turned = page.rotation % 180 != 0
    let w = Int((Double(turned ? box.height : box.width) * scale).rounded(.up)), h = Int((Double(turned ? box.width : box.height) * scale).rounded(.up))
    if w > 0, h > 0, w * h <= 100_000_000, let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) {
      ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
      ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
      ctx.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
      page.draw(with: .cropBox, to: ctx) // (its rotation applied, its crop box at the origin)
      if let img = ctx.makeImage(), let png = NSBitmapImageRep(cgImage: img).representation(using: .png, properties: [:]) {
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let f = (dir as NSString).appendingPathComponent("page-\(i + 1).png")
        if (try? png.write(to: URL(fileURLWithPath: f))) != nil { p["png"] = f; p["pngSize"] = [w, h] }
      }
    }
  }
  pages.append(p)
}
out["pages"] = pages
emit(out, 0)
