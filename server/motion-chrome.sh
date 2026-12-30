#!/bin/sh
# The headless Chrome that runs a model-written composition on this server (Studio → Motion's check, note pictures and
# render; Remotion's renderer and HyperFrames are pointed at this file instead of their Chrome). Same Chrome
# (BWOS_CHROME_REAL), with the network fenced, so nothing the composition does can reach the home network or the
# internet: every request goes to a proxy that isn't there (127.0.0.1:9), except Google's fonts and this machine's
# own loopback (where Remotion and HyperFrames serve the page); no other host name resolves; WebRTC can't go around
# the proxy. The page's own policy (FENCE in server/motion.ts) keeps it to its own server on this machine. Fails
# closed: no Chrome given, nothing runs. Codex review round 3, 2026-11-15.
real="${BWOS_CHROME_REAL:-}"
if [ -z "$real" ] || [ ! -x "$real" ]; then
  echo "motion-chrome: no Chrome to run (BWOS_CHROME_REAL)" >&2
  exit 1
fi
# the renderers' own proxy settings (Remotion passes --no-proxy-server and --proxy-bypass-list=*) are taken out
for a in "$@"; do
  shift
  case "$a" in
    --no-proxy-server|--proxy-server=*|--proxy-bypass-list=*|--proxy-pac-url=*|--host-resolver-rules=*|--proxy-auto-detect) ;;
    *) set -- "$@" "$a" ;;
  esac
done
exec "$real" "$@" \
  --proxy-server=http://127.0.0.1:9 \
  "--proxy-bypass-list=fonts.gstatic.com;fonts.googleapis.com" \
  "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1, EXCLUDE [::1], EXCLUDE fonts.gstatic.com, EXCLUDE fonts.googleapis.com" \
  --force-webrtc-ip-handling-policy=disable_non_proxied_udp \
  --dns-prefetch-disable
