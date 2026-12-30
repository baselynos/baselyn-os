#!/bin/bash
# Builds the OS Signer helper with the Swift compiler from Xcode or the Command Line Tools: one binary, Apple's
# frameworks only (Security, CryptoTokenKit, CryptoKit, Foundation). Usage: ./build.sh [output folder] (default: ./build)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="${1:-$here/build}"
command -v swiftc >/dev/null || { echo "build.sh: swiftc isn't installed. Run: xcode-select --install" >&2; exit 1; }
mkdir -p "$out"
# BUILD_WARNINGS=1 shows the compiler's warnings (the two deprecated keychain-file calls are for --keychain, development only)
swiftc -O -swift-version 5 -module-name OSSigner $([ "${BUILD_WARNINGS:-}" = 1 ] || echo -suppress-warnings) -target "$(uname -m)-apple-macos13.0" \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$here/Info.plist" \
  -framework Security -framework CryptoTokenKit \
  -o "$out/os-signer" "$here"/Sources/*.swift
codesign --force --sign - --identifier net.bruceworks.os-signer "$out/os-signer" 2>/dev/null
echo "$out/os-signer"
