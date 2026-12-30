#!/bin/bash
# Development only: a throwaway keychain FILE with test identities that stand in for a CAC, so the OS Signer can be
# run end to end without a card (os-signer … --keychain <file>). Never touches the login keychain, and leaves the
# keychain search list exactly as it found it. It must never show a dialog: the keychain is unlocked here from the shell,
# its keys are open to any program (test keys only), and the helper keeps its pairing in a file beside it (--keychain).
#   ./dev-keychain.sh make  <folder>   test CA, a signing identity (RSA), one with an EC key, and a PIV-authentication-like
#                                      one (digitalSignature only, which the helper must leave alone); prints the path
#   ./dev-keychain.sh unlock <folder>  unlock it again (keychains lock themselves after a while)
#   ./dev-keychain.sh remove <folder>  delete the keychain file and the test files
set -euo pipefail
cmd="${1:-}"; dir="${2:-}"
[ -n "$cmd" ] && [ -n "$dir" ] || { echo "usage: $0 make|unlock|remove <folder>" >&2; exit 2; }
mkdir -p "$dir"; dir="$(cd "$dir" && pwd)"
kc="$dir/os-signer-test.keychain-db"
pw="os-signer-test-only" # a test keychain's password: it holds nothing real
list_before="$(security list-keychains -d user | sed -e 's/^ *"//' -e 's/"$//')"
restore_list() { # put the search list back exactly as it was
  local now; now="$(security list-keychains -d user | sed -e 's/^ *"//' -e 's/"$//')"
  if [ "$now" != "$list_before" ]; then
    local -a keep=(); while IFS= read -r line; do [ -n "$line" ] && keep+=("$line"); done <<< "$list_before"
    security list-keychains -d user -s "${keep[@]}"
  fi
}
trap restore_list EXIT

case "$cmd" in
make)
  [ -e "$kc" ] && { echo "$kc is already there (remove it first)" >&2; exit 1; }
  ssl="$(command -v /opt/homebrew/bin/openssl || command -v openssl)"
  cd "$dir"
  cat > ext.cnf <<'EOF'
[ca]
basicConstraints = critical, CA:true
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
[sign]
basicConstraints = CA:false
keyUsage = critical, digitalSignature, nonRepudiation
subjectAltName = email:test.signer@example.test
authorityKeyIdentifier = keyid
[auth]
basicConstraints = CA:false
keyUsage = critical, digitalSignature
authorityKeyIdentifier = keyid
EOF
  "$ssl" req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.pem -days 30 -subj "/C=US/O=OS Signer Test/CN=OS SIGNER TEST CA" -addext "basicConstraints=critical,CA:true" -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null
  leaf() { # name, key args, extension section, subject
    "$ssl" req -new -newkey "$2" ${3:+-pkeyopt "$3"} -nodes -keyout "$1.key" -out "$1.csr" -subj "$5" 2>/dev/null
    "$ssl" x509 -req -in "$1.csr" -CA ca.pem -CAkey ca.key -CAcreateserial -days 30 -extfile ext.cnf -extensions "$4" -out "$1.pem" 2>/dev/null
    "$ssl" pkcs12 -export -inkey "$1.key" -in "$1.pem" -name "$1" -passout "pass:$pw" -out "$1.p12" -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 2>/dev/null \
      || "$ssl" pkcs12 -export -inkey "$1.key" -in "$1.pem" -name "$1" -passout "pass:$pw" -out "$1.p12"
  }
  leaf signing rsa:2048 "" sign "/C=US/O=OS Signer Test/CN=TEST.SIGNER.Q.0000000001"
  leaf signing-ec ec ec_paramgen_curve:P-256 sign "/C=US/O=OS Signer Test/CN=TEST.SIGNER.Q.0000000001"
  leaf auth rsa:2048 "" auth "/C=US/O=OS Signer Test/CN=TEST.SIGNER.Q.0000000001"
  security create-keychain -p "$pw" "$kc"
  restore_list
  security set-keychain-settings "$kc" # no auto-lock
  security unlock-keychain -p "$pw" "$kc"
  for n in signing signing-ec auth; do security import "$n.p12" -k "$kc" -P "$pw" -A >/dev/null; done # -A: any app may use these test keys
  # and an unsigned or rebuilt helper may too, so no "allow access" dialog ever appears for them
  security set-key-partition-list -S apple-tool:,apple:,unsigned: -s -k "$pw" "$kc" >/dev/null
  security import ca.pem -k "$kc" >/dev/null
  rm -f ./*.key ./*.csr ./*.srl ./*.p12 ext.cnf
  echo "$kc"
  ;;
unlock) security unlock-keychain -p "$pw" "$kc" ;;
remove)
  [ -e "$kc" ] && security delete-keychain "$kc" 2>/dev/null || rm -f "$kc"
  rm -f "$dir"/{ca,signing,signing-ec,auth}.pem "$kc.pairing.json"
  echo "removed $kc"
  ;;
*) echo "usage: $0 make|unlock|remove <folder>" >&2; exit 2 ;;
esac
