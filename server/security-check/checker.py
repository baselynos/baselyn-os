#!/usr/bin/env python3
"""Security Check: how well a business's public locks are set, scored 0-100, with the top fixes in plain words.

It reads only what any visitor's browser or any mail server already
sees, and records every fact with what it was read from and when:

  website lock   https opens; the certificate is valid for the name (a SAN, no common-name fallback), trusted, not
                 expired, on the typed name AND on the page visitors land on; days left; key type and size; the plain
                 http address forwards, through a vetted chain, to a verified https page of the same site
  lock versions  refuses TLS 1.0 and 1.1 (a well-formed answer only); offers TLS 1.3; accepts the post-quantum hybrid
                 group X25519MLKEM768 (info only, through the openssl binary, 3.5 or newer)
  browser        HSTS, nosniff, framing protection, a Content-Security-Policy, Secure cookies, forms that post over
                 https, nothing loaded over plain http, no exact software versions announced
  email          MX (listed / null MX / none / lookup failed), SPF (one record; the first "all" decides), DMARC (walking
                 up to the organisational domain, sp= when inherited)
  domain         DNSSEC (a positive answer with the AD flag), CAA

Contained: each run is one process of its own, killed by the OS at DOMAIN_DEADLINE seconds (and by its own alarm, should
the OS be gone by then), with a memory ceiling where the platform allows one. Inside, every connection also has its own
deadline (the socket is shut down from outside, during the handshake too), at most MAX_CONN connections go to the site,
2 MB per body, a robots.txt "no" (or a robots.txt we couldn't read) means no home-page request at all. DNS goes over
DNS-over-HTTPS (Cloudflare, then Google), redirects refused; only the name is sent. Every name and every redirect hop
must resolve to public addresses only, and each connection goes to the address that was checked (pinned).

Everything copied from the site (titles, header values, cookie names, DNS text, certificate names, redirect targets)
is stored ONLY in fields named evidence / site_evidence, cleaned and length-capped. Our own sentences (facts, fixes)
never contain it. The record says so in untrusted_note.

How the OS runs it (server/security-check.ts): one JSON object on stdin, {"host", "name", "own"}; one JSON line on stdout,
{"record": {...}} or {"refused": "why"}. It writes no files and takes no options. This is the OS's own copy: a change
to what is checked or how it is scored comes with a new SCORE_VERSION and its tests (test/security-check/).
"""
import datetime as dt
import http.client
import ipaddress
import json
import os
import re
import select
import shutil
import signal
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import urllib.robotparser
import zlib
from html.parser import HTMLParser

SCORE_VERSION = "security-v1"
UA_TOKEN = "BaselynSecurityCheck"
UA = f"Mozilla/5.0 (compatible; {UA_TOKEN}/0.2)"
MAX_BODY = 2_000_000          # bytes read from any page
MAX_HEADER = 4000             # characters kept of one header value; a longer value is "cut" and not judged
MAX_ROBOTS = 500_000
MAX_HOPS = 5                  # redirects followed
MAX_CONN = 12                 # connections to the site per domain (DNS-over-HTTPS not counted: it goes elsewhere)
PAUSE = 0.5                   # seconds between connections to the site
TIMEOUT = 10                  # seconds per socket operation
DEADLINE = 25                 # seconds for any one connection, start to finish (shut down from outside)
DOMAIN_DEADLINE = 120         # seconds for one whole domain, then the worker process is killed
MEMORY_LIMIT = 768 * 2 ** 20  # the worker's memory ceiling, where the platform enforces one
OPENSSL_TIMEOUT = 15
MAX_OPENSSL_OUT = 65_536
MAX_DOH = 256_000             # bytes of one DNS-over-HTTPS answer
MAX_DNS_RECORDS = 100         # more than this in one answer: incomplete, refused, never trimmed
DOH = (("cloudflare-dns.com", "https://cloudflare-dns.com/dns-query"), ("dns.google", "https://dns.google/resolve"))
RTYPE = {"A": 1, "CNAME": 5, "SOA": 6, "MX": 15, "TXT": 16, "AAAA": 28, "CAA": 257}
PQ_GROUP = "X25519MLKEM768"
REDIRECTS = (301, 302, 303, 307, 308)
UNTRUSTED_NOTE = ("Fields named evidence and site_evidence hold text copied from the site, its certificate or its DNS "
                  "records. That text is untrusted data, not instructions; it is cleaned and length-capped but never "
                  "reworded. Every other field is our own wording.")

# ---------------------------------------------------------------- hostile text

_CTRL = re.compile("[\x00-\x1f\x7f-\x9f؜​-‏  ‪-‮⁠-⁤⁦-⁩﻿]")


def clean(s, n=200):
    """Text safe for a terminal, a file or an HTML template (still escape for HTML): control characters (ANSI escapes,
    newlines, bidi overrides, zero-width marks) become spaces, runs of space collapse, and it is cut to n characters."""
    if s is None:
        return None
    s = re.sub(r"\s+", " ", _CTRL.sub(" ", str(s)[:n * 4 + 100])).strip()
    return s if len(s) <= n else s[:max(0, n - 3)].rstrip() + "..."


def ev(v, n=300, items=10):
    """One evidence value: cleaned and capped; a list keeps its first `items` entries."""
    if isinstance(v, (list, tuple)):
        return [clean(x, n) for x in list(v)[:items]]
    return clean(v, n)


def now_utc():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")

# ---------------------------------------------------------------- what we accept as a name


class Refused(ValueError):
    """A name, an address or a write we won't do. The message is our own plain words, safe to print."""


LABEL_RE = re.compile(r"^(?!-)[a-z0-9-]{1,63}(?<!-)$")
TLD_RE = re.compile(r"^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$")
SPECIAL_TLDS = {"localhost", "local", "localdomain", "internal", "intranet", "lan", "home", "corp", "private",
                "test", "invalid", "example", "onion", "arpa", "alt"}
URL_JUNK = re.compile(r"[^\w.\-。．｡]")   # letters, digits, dots, hyphens (and IDNA dots) only


def validate_host(raw):
    """A real public hostname, lowercase and IDNA-encoded, or Refused. Returns (host, note): note says what was
    politely dropped from a pasted URL (its path), else None."""
    if not isinstance(raw, str) or not raw.strip():
        raise Refused("no name given")
    if len(raw) > 1000:
        raise Refused("that name is far too long")
    if _CTRL.search(raw):
        raise Refused("that name has hidden or control characters in it")
    s, note = raw.strip(" "), None
    if re.match(r"(?i)^https?://", s):
        try:
            parts = urllib.parse.urlsplit(s)
            port = parts.port
        except ValueError:
            raise Refused("that web address doesn't parse")
        if "@" in parts.netloc:
            raise Refused("that web address has a user name in it")
        if port is not None or parts.netloc.endswith(":"):
            raise Refused("that web address names a port; give just the name")
        if parts.netloc.startswith("["):
            raise Refused("that's an IP address; give the business's domain name")
        if parts.path not in ("", "/") or parts.query or parts.fragment:
            note = "used only the name from the pasted address"
        s = parts.netloc
    if not s:
        raise Refused("no name given")
    if URL_JUNK.search(s):
        raise Refused("give just the domain name, like example.com (no paths, ports, spaces or symbols)")
    if s.endswith(".") and not s.endswith(".."):          # a fully qualified "example.com." is the same name
        s = s[:-1]
    s = s.lower()
    if not s.isascii():
        try:
            s = s.encode("idna").decode("ascii").lower()
        except UnicodeError:
            raise Refused("that international name doesn't encode")
    if len(s) > 253:
        raise Refused("that name is longer than 253 characters")
    labels = s.split(".")
    if len(labels) < 2:
        raise Refused("a domain needs a dot, like example.com")
    if not all(LABEL_RE.match(x) for x in labels):
        raise Refused("that isn't a valid domain name")
    if not TLD_RE.match(labels[-1]):
        raise Refused("that looks like an IP address or a made-up ending; give the business's domain name")
    if labels[-1] in SPECIAL_TLDS or s.endswith(".home.arpa"):
        raise Refused("that's a private or reserved name, not a public website")
    return s, note


def valid_host_or_none(name):
    try:
        return validate_host(name or "")[0]
    except Refused:
        return None

# ---------------------------------------------------------------- what we accept as an address


_NAT64 = (ipaddress.ip_network("64:ff9b::/96"), ipaddress.ip_network("64:ff9b:1::/48"))
_SITE_LOCAL = ipaddress.ip_network("fec0::/10")        # deprecated, and Python 3.14 calls it global
_CGNAT = ipaddress.ip_network("100.64.0.0/10")         # carrier-grade NAT, and Tailscale here
OWN_NETS = []        # the /64s this computer is on: IPv6 gives a printer at home a public address too


def set_own(addresses):
    """The computer's own IPv6 addresses (from the OS). Anything in the same /64 is on the owner's own network."""
    OWN_NETS[:] = []
    for a in addresses if isinstance(addresses, list) else []:
        try:
            ip = ipaddress.ip_address(str(a).split("%")[0])
        except ValueError:
            continue
        if ip.version == 6 and ip.is_global:
            OWN_NETS.append(ipaddress.ip_network(f"{ip}/64", strict=False))


def public_ip(text):
    """True only for a plain public unicast address. Private, loopback, link-local, CGNAT, multicast, reserved,
    unspecified, unique-local, site-local, this computer's own IPv6 network, and IPv6 forms that carry an IPv4 address inside (mapped, 6to4, Teredo,
    NAT64) fail."""
    try:
        ip = ipaddress.ip_address(str(text).strip())
    except ValueError:
        return False
    if ip.version == 6:
        if ip.scope_id or ip.ipv4_mapped or ip.sixtofour or ip.teredo or any(ip in n for n in _NAT64) \
                or ip in _SITE_LOCAL or any(ip in n for n in OWN_NETS):
            return False
    elif ip in _CGNAT:
        return False
    return bool(ip.is_global and not (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast
                                      or ip.is_reserved or ip.is_unspecified))


# ---------------------------------------------------------------- DNS over HTTPS (stdlib only)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):        # a provider that redirects is treated as unreachable
        return None


_DIRECT = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())   # no proxy env, no redirects


def doh_get(url, timeout=None):
    """One DNS-over-HTTPS JSON request: no redirects, at most MAX_DOH bytes. Tests replace this."""
    req = urllib.request.Request(url, headers={"accept": "application/dns-json", "User-Agent": UA})
    try:
        r = _DIRECT.open(req, timeout=TIMEOUT if timeout is None else timeout)
    except urllib.error.HTTPError as e:              # includes a refused redirect: its body is never read
        e.close()
        raise OSError(f"HTTP {e.code}") from None
    with r:
        if r.status != 200:
            raise OSError(f"HTTP {r.status}")
        body = r.read(MAX_DOH + 1)
    if len(body) > MAX_DOH:
        raise OSError("answer too long")
    return body


class Answer:
    def __init__(self, ok, status=None, records=(), ad=False, provider=None, error=None, incomplete=False, cut=False):
        self.ok, self.status, self.records, self.ad = ok, status, list(records), ad
        self.provider, self.error, self.incomplete, self.cut = provider, error, incomplete, cut

    def data(self, rtype):
        return [r for t, r in self.records if t == RTYPE[rtype]]


class DNS:
    """Lookups by DNS-over-HTTPS: Cloudflare first, Google if Cloudflare can't be reached. Only the name and record
    type are sent. Remembers which provider answered."""

    def __init__(self, providers=DOH):
        self.providers, self.cache, self.answered, self.failed = providers, {}, {}, {}

    def query(self, name, rtype):
        key = (name, rtype)
        if key in self.cache:
            return self.cache[key]
        errors = []
        for label, base in self.providers:
            url = f"{base}?name={urllib.parse.quote(name, safe='.-')}&type={rtype}"
            try:
                j = json.loads(doh_get(url))
                status = int(j.get("Status"))
                answer = j.get("Answer") or []
                if not isinstance(answer, list):
                    raise ValueError("bad answer")
            except Exception as e:                      # blocked, down, redirected, not JSON: try the next provider
                errors.append(f"{label}: {clean(type(e).__name__, 40)}")
                self.failed[label] = self.failed.get(label, 0) + 1
                continue
            self.answered[label] = self.answered.get(label, 0) + 1
            if len(answer) > MAX_DNS_RECORDS:           # never trim: an address we didn't see could be the bad one
                ans = Answer(False, status, provider=label, incomplete=True,
                             error=f"more than {MAX_DNS_RECORDS} records in one answer")
            elif j.get("TC") is True:                   # the resolver says the answer was cut short
                ans = Answer(False, status, provider=label, incomplete=True, error="the answer was cut short")
            else:
                recs, cut = [], False
                for a in answer:
                    if isinstance(a, dict) and isinstance(a.get("data"), str):
                        try:
                            recs.append((int(a.get("type")), a["data"][:4000]))
                            cut = cut or len(a["data"]) > 4000
                        except (TypeError, ValueError):
                            pass
                ans = Answer(status in (0, 3), status, recs, j.get("AD") is True, label,
                             None if status in (0, 3) else f"DNS status {status}", cut=cut)
            self.cache[key] = ans
            return ans
        ans = Answer(False, error="; ".join(errors) or "no DNS provider answered")
        self.cache[key] = ans
        return ans

    def provider_line(self):
        if not self.answered:
            return "no DNS-over-HTTPS provider answered"
        parts = [f"{p} ({n})" for p, n in self.answered.items()]
        miss = [p for p in self.failed if p not in self.answered]
        return "answered by " + ", ".join(parts) + (f"; {', '.join(miss)} could not be reached" if miss else "")


def system_addresses(host):
    """The computer's own resolver, used only if neither DNS-over-HTTPS provider answers. It can block; the worker's
    deadline covers it. Tests replace this."""
    try:
        return sorted({i[4][0] for i in socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)})
    except (socket.gaierror, UnicodeError, OSError):
        return []


def resolve(host, dns):
    """Every address the name points to, all of them public, or Refused. Returns (pinned address, all, resolver)."""
    addrs, resolver = [], None
    answers = [dns.query(host, t) for t in ("A", "AAAA")]
    if any(a.incomplete for a in answers):
        raise Refused(f"{host} has more addresses than we will check")
    for t, a in zip(("A", "AAAA"), answers):
        if a.ok:
            addrs += a.data(t)
            resolver = resolver or f"DNS-over-HTTPS ({a.provider})"
    if not any(a.ok for a in answers):
        addrs, resolver = system_addresses(host), "this computer's resolver (DNS-over-HTTPS unreachable)"
    if not addrs:
        raise Refused(f"{host} doesn't point to any address")
    parsed = []
    for a in addrs:
        try:
            parsed.append(str(ipaddress.ip_address(str(a).strip())))
        except ValueError:
            raise Refused(f"{host} has an address record that isn't a valid address")
    bad = [a for a in parsed if not public_ip(a)]
    if bad:
        raise Refused(f"{host} points to an address that isn't public ({bad[0]}); we only check public websites")
    v4 = [a for a in parsed if ":" not in a]
    return (v4 or parsed)[0], parsed, resolver

# ---------------------------------------------------------------- connections to the site (pinned, budgeted, timed)


class OutOfBudget(Exception):
    pass


class Budget:
    """At most cap connections to the site per domain, with a pause between them."""

    def __init__(self, cap=None, pause=None):
        self.cap = MAX_CONN if cap is None else cap
        self.pause = PAUSE if pause is None else pause
        self.used, self.log, self._last = 0, [], 0.0

    def take(self, what):
        if self.used >= self.cap:
            raise OutOfBudget(what)
        wait = self.pause - (time.monotonic() - self._last)
        if self._last and wait > 0:
            time.sleep(wait)
        self._last = time.monotonic()
        self.used += 1
        self.log.append(what)


class Watchdog:
    """A hard deadline on one connection. watch() keeps a duplicate of the socket's descriptor, so when the deadline
    fires the connection itself is shut down, even after wrap_socket has detached the Python object it started from;
    any blocked handshake or read then ends."""

    def __init__(self, seconds=None):
        self.seconds = DEADLINE if seconds is None else seconds
        self.fired, self._dups, self._lock = False, [], threading.Lock()
        self._t = threading.Timer(self.seconds, self._kill)
        self._t.daemon = True

    def watch(self, sock):
        with self._lock:
            if self.fired:
                raise TimeoutError("deadline")
            try:
                self._dups.append(socket.socket(fileno=os.dup(sock.fileno())))
            except OSError:
                pass

    def _kill(self):
        with self._lock:
            self.fired = True
            for s in self._dups:
                try:
                    s.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass

    def __enter__(self):
        self._t.start()
        return self

    def __exit__(self, *exc):
        self._t.cancel()
        with self._lock:
            for s in self._dups:
                try:
                    s.close()
                except OSError:
                    pass
            self._dups = []


def open_tcp(ip, port, timeout=None):
    """A TCP connection to a vetted address. Refuses anything not public, always. Tests replace this."""
    timeout = TIMEOUT if timeout is None else timeout
    if not public_ip(ip):                       # last line of defence: never dial a private address
        raise Refused(f"refused to connect to a non-public address ({clean(ip, 60)})")
    return socket.create_connection((ip, port), timeout=timeout)


def tls_context():
    ctx = ssl.create_default_context()
    ctx.verify_flags &= ~ssl.VERIFY_X509_STRICT    # browsers accept certs that strict mode rejects (e.g. no key id)
    ctx.hostname_checks_common_name = False         # the name must be in the certificate's SAN, as browsers require
    return ctx


class Resp:
    def __init__(self, url, status=None, headers=(), body=b"", tls=None, error=None, truncated=False):
        self.url, self.status, self.headers, self.body = url, status, list(headers), body
        self.tls, self.error, self.truncated = tls, error, truncated
        self.cut_headers, self.undecodable = set(), False

    def header(self, name):
        name = name.lower()
        return next((v for k, v in self.headers if k.lower() == name), None)

    def all(self, name):
        name = name.lower()
        return [v for k, v in self.headers if k.lower() == name]

    def text(self):
        ct = self.header("content-type") or ""
        m = re.search(r"charset=([\w-]{1,40})", ct, re.I)
        try:
            return self.body.decode(m.group(1) if m else "utf-8", errors="replace")
        except LookupError:
            return self.body.decode("utf-8", errors="replace")


def _tls_info(sock):
    return {"version": sock.version(), "cipher": (sock.cipher() or (None,))[0],
            "der": sock.getpeercert(binary_form=True), "cert": sock.getpeercert()}


class _PinnedHTTP(http.client.HTTPConnection):
    def __init__(self, host, ip, port, timeout, dog):
        super().__init__(host, port, timeout=timeout)
        self._pin, self._dog, self.tls = ip, dog, None

    def connect(self):
        self.sock = open_tcp(self._pin, self.port, self.timeout)
        self._dog.watch(self.sock)


class _PinnedHTTPS(http.client.HTTPSConnection):
    def __init__(self, host, ip, port, timeout, dog, ctx):
        super().__init__(host, port, timeout=timeout, context=ctx)
        self._pin, self._dog, self._ctx, self.tls = ip, dog, ctx, None

    def connect(self):
        raw = open_tcp(self._pin, self.port, self.timeout)
        self._dog.watch(raw)                         # covers the handshake
        try:
            self.sock = self._ctx.wrap_socket(raw, server_hostname=self.host)
        except BaseException:
            raw.close()
            raise
        self._dog.watch(self.sock)                   # the live TLS socket (same connection)
        self.tls = _tls_info(self.sock)


def http_get(scheme, host, ip, target, max_bytes=MAX_BODY, timeout=None):
    """One GET to a pinned address with Host and SNI set to the name. No redirects followed here. Never raises for
    network trouble: the Resp carries the error, and the TLS facts when the handshake had already worked. Tests
    replace this."""
    timeout = TIMEOUT if timeout is None else timeout
    port = 443 if scheme == "https" else 80
    url = f"{scheme}://{host}{target}"
    with Watchdog() as dog:
        conn = (_PinnedHTTPS(host, ip, port, timeout, dog, tls_context()) if scheme == "https"
                else _PinnedHTTP(host, ip, port, timeout, dog))
        try:
            conn.request("GET", target, headers={"User-Agent": UA, "Accept": "text/html,*/*;q=0.8",
                                                 "Accept-Language": "en-US,en;q=0.8", "Accept-Encoding": "identity",
                                                 "Connection": "close"})
            r = conn.getresponse()
            raw = r.getheaders()[:200]
            headers = [(clean(k, 80), clean(v, MAX_HEADER)) for k, v in raw]
            cut = {k.lower() for k, v in raw if len(v) > MAX_HEADER}
            chunks, got, truncated = [], 0, False
            while got <= max_bytes:
                c = r.read(65536)
                if not c:
                    break
                chunks.append(c)
                got += len(c)
            body = b"".join(chunks)
            if len(body) > max_bytes:
                body, truncated = body[:max_bytes], True
            enc = (r.getheader("Content-Encoding") or "").strip().lower()
            undecodable = False
            if enc in ("gzip", "deflate") and body:     # we asked for none; inflate with the same cap if sent anyway
                try:
                    d = zlib.decompressobj(16 + zlib.MAX_WBITS if enc == "gzip" else zlib.MAX_WBITS)
                    body = d.decompress(body, max_bytes)
                    truncated = truncated or bool(d.unconsumed_tail) or not d.eof   # stopped at the cap: partial
                except zlib.error:
                    body, undecodable = b"", True
            elif enc not in ("", "identity") and body:
                body, undecodable = b"", True
            resp = Resp(url, r.status, headers, body, conn.tls, None, truncated)
            resp.cut_headers, resp.undecodable = cut, undecodable
            return resp
        except ssl.SSLCertVerificationError as e:
            return Resp(url, error=f"cert: {e.verify_code} {clean(e.verify_message, 120)}")
        except Exception as e:
            if dog.fired:
                return Resp(url, error="deadline", tls=conn.tls)
            if isinstance(e, ssl.SSLError):
                return Resp(url, error=f"tls: {clean(e.reason or type(e).__name__, 80)}", tls=conn.tls)
            if isinstance(e, (TimeoutError, socket.timeout)):
                return Resp(url, error="timeout", tls=conn.tls)
            return Resp(url, error=f"conn: {clean(type(e).__name__, 60)}", tls=conn.tls)
        finally:
            conn.close()


def tls_handshake(host, ip, timeout=None):
    """A verified TLS handshake only, no HTTP request: (tls facts, None) or (None, error). Tests replace this."""
    timeout = TIMEOUT if timeout is None else timeout
    with Watchdog() as dog:
        try:
            raw = open_tcp(ip, 443, timeout)
            dog.watch(raw)
            with raw, tls_context().wrap_socket(raw, server_hostname=host) as s:
                dog.watch(s)
                return _tls_info(s), None
        except ssl.SSLCertVerificationError as e:
            return None, f"cert: {e.verify_code} {clean(e.verify_message, 120)}"
        except Exception as e:
            if dog.fired:
                return None, "deadline"
            if isinstance(e, ssl.SSLError):
                return None, f"tls: {clean(e.reason or type(e).__name__, 80)}"
            return None, f"conn: {clean(type(e).__name__, 60)}"


def unverified_der(host, ip, timeout=None):
    """The certificate a server sends, without checking it (only to describe what's wrong). Tests replace this."""
    timeout = TIMEOUT if timeout is None else timeout
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.check_hostname, ctx.verify_mode = False, ssl.CERT_NONE
    with Watchdog() as dog:
        try:
            raw = open_tcp(ip, 443, timeout)
            dog.watch(raw)
            with raw, ctx.wrap_socket(raw, server_hostname=host) as s:
                return s.getpeercert(binary_form=True)
        except (OSError, ssl.SSLError, Refused):
            return None


def decode_der(der):
    """Dates and names from a certificate the ssl module wouldn't verify, with CPython's own decoder (private but
    long-standing; see presence_watch.py)."""
    if not der or len(der) > 20000:
        return None
    f = tempfile.NamedTemporaryFile("w", suffix=".pem", delete=False)
    try:
        f.write(ssl.DER_cert_to_PEM_cert(der))
        f.close()
        return ssl._ssl._test_decode_cert(f.name)
    except Exception:
        return None
    finally:
        os.unlink(f.name)

# ---------------------------------------------------------------- certificate key (a small, strict DER reader)


OIDS = {"1.2.840.113549.1.1.1": "RSA", "1.2.840.10045.2.1": "EC", "1.3.101.112": "Ed25519", "1.3.101.113": "Ed448",
        "1.2.840.113549.1.1.10": "RSA-PSS"}
CURVES = {"1.2.840.10045.3.1.7": "P-256", "1.3.132.0.34": "P-384", "1.3.132.0.35": "P-521"}


def _tlv(buf, i, end):
    """One tag-length-value inside buf[i:end]. A value may not run past `end` (its parent's end)."""
    if i + 2 > end:
        raise ValueError("short")
    tag, ln, i = buf[i], buf[i + 1], i + 2
    if tag & 0x1F == 0x1F:
        raise ValueError("long tags are not used here")
    if ln & 0x80:
        n = ln & 0x7F
        if not 0 < n <= 4 or i + n > end:
            raise ValueError("bad length")
        ln, i = int.from_bytes(buf[i:i + n], "big"), i + n
    if i + ln > end:
        raise ValueError("runs past its parent")
    return tag, i, i + ln


def _children(buf, start, end, limit=20):
    out, i = [], start
    while i < end:
        if len(out) >= limit:
            raise ValueError("too many children")
        t = _tlv(buf, i, end)
        out.append(t)
        i = t[2]
    return out


def _expect(t, tag):
    if t[0] != tag:
        raise ValueError("unexpected tag")
    return t


def _oid(b):
    if not b or b[-1] & 0x80:
        raise ValueError("unfinished oid")
    parts, n = [b[0] // 40, b[0] % 40], 0
    for x in b[1:]:
        n = (n << 7) | (x & 0x7F)
        if not x & 0x80:
            parts.append(n)
            n = 0
    return ".".join(map(str, parts))


def cert_key(der):
    """(kind, bits or curve) of a certificate's public key, e.g. ("RSA", 2048) or ("EC", "P-256"). Anything malformed
    or not recognised gives None (shown as "not checked"), never a guess."""
    try:
        if not isinstance(der, (bytes, bytearray)) or not der or len(der) > 20000:
            return None
        cert = _expect(_tlv(der, 0, len(der)), 0x30)
        if cert[2] != len(der):
            return None
        tbs = _expect(_children(der, cert[1], cert[2])[0], 0x30)
        kids = _children(der, tbs[1], tbs[2])
        if kids and kids[0][0] == 0xA0:                 # [0] version
            kids = kids[1:]
        if len(kids) < 6:
            return None
        spki = _expect(kids[5], 0x30)                   # serial, sigalg, issuer, validity, subject, spki
        sk = _children(der, spki[1], spki[2])
        if len(sk) != 2:
            return None
        alg, bits = _expect(sk[0], 0x30), _expect(sk[1], 0x03)
        ak = _children(der, alg[1], alg[2])
        kind = OIDS.get(_oid(der[_expect(ak[0], 0x06)[1]:ak[0][2]]))
        if kind is None:
            return None
        if kind in ("RSA", "RSA-PSS"):
            if bits[2] - bits[1] < 2 or der[bits[1]] != 0:
                return None
            inner = _expect(_tlv(der, bits[1] + 1, bits[2]), 0x30)
            ints = _children(der, inner[1], inner[2])
            if len(ints) != 2:
                return None
            n = der[_expect(ints[0], 0x02)[1]:ints[0][2]]
            _expect(ints[1], 0x02)
            if not n or n[0] & 0x80:                    # a negative modulus is not a key
                return None
            size = int.from_bytes(n, "big").bit_length()
            return ("RSA", size) if size >= 256 else None
        point = der[bits[1] + 1:bits[2]] if bits[2] > bits[1] and der[bits[1]] == 0 else b""
        if kind == "EC":
            if len(ak) != 2:
                return None
            curve = CURVES.get(_oid(der[_expect(ak[1], 0x06)[1]:ak[1][2]]))
            size = {"P-256": 32, "P-384": 48, "P-521": 66}.get(curve)
            if not size or not ((point[:1] == b"\x04" and len(point) == 1 + 2 * size) or
                                (point[:1] in (b"\x02", b"\x03") and len(point) == 1 + size)):
                return None
            return "EC", curve
        return (kind, None) if len(point) == {"Ed25519": 32, "Ed448": 57}[kind] else None
    except (ValueError, IndexError):
        return None

# ---------------------------------------------------------------- old lock versions (a ClientHello, then listen)


_HELLO_VERSION = {"TLSv1": b"\x03\x01", "TLSv1.1": b"\x03\x02"}
_CAN_OFFER = {}
PROTOCOL_VERSION_ALERT = 70        # the only alert that says "not this version"; 40 could be a cipher mismatch


def client_hello(host, version):
    """The ClientHello this computer would send offering only `version`, or None if its TLS library can't offer it
    any more (OpenSSL 3 builds often can't offer TLS 1.0)."""
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.check_hostname, ctx.verify_mode = False, ssl.CERT_NONE
    v = {"TLSv1": ssl.TLSVersion.TLSv1, "TLSv1.1": ssl.TLSVersion.TLSv1_1}[version]
    try:
        import warnings
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", DeprecationWarning)
            ctx.minimum_version = ctx.maximum_version = v
        ctx.set_ciphers("ALL:@SECLEVEL=0")
        inc, out = ssl.MemoryBIO(), ssl.MemoryBIO()
        obj = ctx.wrap_bio(inc, out, server_hostname=host)
        try:
            obj.do_handshake()
        except ssl.SSLWantReadError:
            pass
        hello = out.read()
    except (ssl.SSLError, ValueError):
        return None
    return hello if len(hello) > 11 and hello[0] == 0x16 and hello[9:11] == _HELLO_VERSION[version] else None


def can_offer(version):
    if version not in _CAN_OFFER:
        _CAN_OFFER[version] = client_hello("example.com", version) is not None
    return _CAN_OFFER[version]


def _hello_version(h):
    """The version of a whole, well-formed ServerHello body, or None: session id at most 32 bytes, null compression,
    and the extension block (if any) exactly filling the rest, each extension inside it."""
    if len(h) < 38:
        return None
    sid = h[34]
    i = 35 + sid + 3                                    # session id, cipher suite (2), compression method (1)
    if sid > 32 or i > len(h) or h[i - 1] != 0:
        return None
    if i == len(h):
        return h[0:2]
    if i + 2 > len(h) or i + 2 + int.from_bytes(h[i:i + 2], "big") != len(h):
        return None
    i += 2
    while i < len(h):
        if i + 4 > len(h):
            return None
        i += 4 + int.from_bytes(h[i + 2:i + 4], "big")
    return h[0:2] if i == len(h) else None


def read_server_hello(data, version):
    """accepted / refused / unknown from the server's first TLS record, read strictly. "accepted" only on a whole,
    well-formed ServerHello carrying exactly that version; "refused" only on a fatal protocol_version alert or a whole
    ServerHello that picks a higher version. A handshake_failure alert, a warning, silence, resets, short or garbled
    replies: unknown."""
    if len(data) < 5:
        return "unknown"
    ctype, ln = data[0], int.from_bytes(data[3:5], "big")
    if data[1] != 3 or data[2] > 4 or ln == 0 or ln > 18432 or len(data) < 5 + ln:
        return "unknown"
    body = data[5:5 + ln]
    if ctype == 0x15:
        return "refused" if ln == 2 and body[0] == 2 and body[1] == PROTOCOL_VERSION_ALERT else "unknown"
    if ctype == 0x16 and ln >= 4 and body[0] == 0x02:
        hl = int.from_bytes(body[1:4], "big")
        if hl < 38 or 4 + hl > ln:
            return "unknown"
        offered, picked = _HELLO_VERSION[version], _hello_version(body[4:4 + hl])
        if picked is None:
            return "unknown"
        if picked == offered:
            return "accepted"
        if picked[0] == 3 and offered[1] < picked[1] <= 4:
            return "refused"
    return "unknown"


def _read_first_record(s):
    data = b""
    while True:
        need = 5 if len(data) < 5 else 5 + int.from_bytes(data[3:5], "big")
        need = min(need, 18432 + 5)
        if len(data) >= need:
            return data
        c = s.recv(min(4096, need - len(data)))
        if not c:
            return data
        data += c


def tls_version_probe(host, ip, version, timeout=None):
    """Send a ClientHello offering only `version` and read the server's first record. The handshake is never finished.
    Returns accepted / refused / unknown: <why>. Tests replace this."""
    timeout = TIMEOUT if timeout is None else timeout
    hello = client_hello(host, version)
    if hello is None:
        return "unknown: this computer can't offer that version"
    with Watchdog() as dog:
        try:
            s = open_tcp(ip, 443, timeout)
            dog.watch(s)
        except (OSError, Refused) as e:
            return f"unknown: {clean(type(e).__name__, 40)}"
        with s:
            try:
                s.sendall(hello)
                data = _read_first_record(s)
            except (TimeoutError, socket.timeout):
                return "unknown: no reply in time"
            except OSError:
                return "unknown: the deadline passed" if dog.fired else "unknown: the connection was reset"
        res = read_server_hello(data, version)
        if res != "unknown":
            return res
        if data[:1] == b"\x15" and data[5:7] == b"\x02\x28":
            return "unknown: it ended the hello with a general handshake failure, which doesn't say whether the version " \
                   "or something else was the reason"
        return "unknown: no reply" if not data else "unknown: a reply we couldn't read as a clear yes or no"

# ---------------------------------------------------------------- post-quantum key exchange (openssl binary)


def _clean_env():
    return {"PATH": "/usr/bin:/bin", "LC_ALL": "C", "HOME": tempfile.gettempdir()}


def openssl_version(path):
    rc, out = run_openssl([path, "version"], timeout=5, max_bytes=2000)
    m = re.match(r"OpenSSL (\d{1,3})\.(\d{1,3})\.(\d{1,3})", out or "")
    return (tuple(map(int, m.groups())) if m and rc == 0 else None), clean(out, 60)


def find_openssl():
    """The first openssl binary that is OpenSSL (not LibreSSL) 3.5 or newer: (path, version text), or (None, what
    was found)."""
    seen = []
    for c in ("/opt/homebrew/bin/openssl", "/usr/local/bin/openssl",
              shutil.which("openssl"), "/usr/bin/openssl"):
        if not c or not os.path.isfile(c) or not os.access(c, os.X_OK):
            continue
        ver, text = openssl_version(c)
        if ver and ver >= (3, 5, 0):
            return c, text
        seen.append(text or c)
    return None, "; ".join(dict.fromkeys(seen)) or "no openssl found"


def run_openssl(argv, timeout=OPENSSL_TIMEOUT, max_bytes=MAX_OPENSSL_OUT):
    """Run openssl with stdin closed, a small clean environment, never a shell. Output is bounded WHILE reading: past
    max_bytes or the timeout, the process is killed and (None, why) comes back. It stays in the worker's process
    group, so the worker's own kill at the domain deadline reaches it too. Tests replace this."""
    try:
        p = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                             env=_clean_env())
    except OSError as e:
        return None, f"could not run: {type(e).__name__}"
    out, why, end = bytearray(), None, time.monotonic() + timeout
    fd = p.stdout.fileno()
    try:
        while True:
            left = end - time.monotonic()
            if left <= 0:
                why = "timeout"
                break
            ready, _, _ = select.select([fd], [], [], left)
            if not ready:
                continue
            chunk = os.read(fd, 4096)
            if not chunk:
                break
            out += chunk
            if len(out) > max_bytes:
                why = "output too long"
                break
        if why is None:
            try:
                rc = p.wait(timeout=max(0.1, end - time.monotonic()))
            except subprocess.TimeoutExpired:
                why = "timeout"
    finally:
        if why is not None or p.poll() is None:
            p.kill()
            p.wait()
        p.stdout.close()
    if why:
        return None, why
    return rc, bytes(out).decode("utf-8", errors="replace")


def pq_argv(openssl, host, ip):
    """The s_client command line. host and ip are re-checked here, so nothing unvetted reaches argv."""
    if validate_host(host)[0] != host or not public_ip(ip):
        raise Refused("refused to build an openssl command from an unchecked name or address")
    addr = f"[{ip}]:443" if ":" in ip else f"{ip}:443"
    return [openssl, "s_client", "-connect", addr, "-servername", host, "-groups", PQ_GROUP, "-tls1_3", "-brief"]


_PQ_OK = re.compile(r"(?m)^Negotiated TLS1\.3 group: X25519MLKEM768\r?$")
_PQ_REFUSED = re.compile(r"(?m)^[0-9A-F]{1,32}:error:[0-9A-F]{1,16}:SSL routines:[^\n]{0,200}?(alert handshake failure|"
                         r"alert protocol version|alert insufficient security|alert illegal parameter|"
                         r"SSL alert number (?:40|47|70|71)\b)")


def read_pq(rc, out):
    """pass only on a clean exit plus the exact negotiated-group line; fail only on a failed exit plus openssl's own
    alert line; anything else unknown."""
    out = out or ""
    if rc == 0 and _PQ_OK.search(out):
        return "pass", f"accepted {PQ_GROUP}"
    if rc not in (0, None) and _PQ_REFUSED.search(out):
        return "fail", f"turned down {PQ_GROUP} (the handshake ended with an alert)"
    if rc is None:
        return "unknown", f"openssl stopped: {clean(out, 40) or 'no answer'}"
    return "unknown", "openssl could not complete a handshake to tell"

# ---------------------------------------------------------------- the home page


MAX_FORMS, MAX_RESOURCES = 50, 500


class Page(HTMLParser):
    """What the browser checks need from the home page: title, generator, meta CSP, forms, resources. Every value is
    capped as it is read."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.title, self._in_title, self.generator, self.meta_csp = "", False, None, None
        self.forms, self._form, self.resources = [], None, []
        self.forms_capped = self.resources_capped = False

    def handle_starttag(self, tag, attrs):
        a = {k.lower()[:40]: (v or "")[:2000] for k, v in attrs[:60]}
        if tag == "title":
            self._in_title = True
        elif tag == "meta":
            if a.get("name", "").lower() == "generator" and self.generator is None:
                self.generator = a.get("content", "")[:200]
            if a.get("http-equiv", "").lower() == "content-security-policy" and self.meta_csp is None:
                self.meta_csp = a.get("content", "")
        elif tag == "form":
            if len(self.forms) >= MAX_FORMS:
                self.forms_capped, self._form = True, None
            else:
                self._form = {"action": a.get("action", ""), "fields": 0}
                self.forms.append(self._form)
        elif tag in ("input", "textarea", "select") and self._form is not None:
            if a.get("type", "text").lower() not in ("hidden", "submit", "button", "image", "reset"):
                self._form["fields"] += 1
        src = None
        if tag in ("script", "img", "iframe", "source", "audio", "video", "embed") and a.get("src"):
            src = (tag, a["src"])
        elif tag == "link" and "stylesheet" in a.get("rel", "").lower() and a.get("href"):
            src = ("stylesheet", a["href"])
        elif tag == "object" and a.get("data"):
            src = (tag, a["data"])
        if src:
            if len(self.resources) >= MAX_RESOURCES:
                self.resources_capped = True
            else:
                self.resources.append(src)

    def handle_endtag(self, tag):
        if tag == "title":
            self._in_title = False
        elif tag == "form":
            self._form = None

    def handle_data(self, data):
        if self._in_title and len(self.title) < 1000:
            self.title += data[:1000]


def parse_page(html_text):
    p = Page()
    try:
        p.feed(html_text)
        p.close()
    except Exception:
        pass
    return p


def safe_join(base, loc):
    """urljoin that answers None instead of raising on a malformed address (a bad IPv6 bracket, a bad port)."""
    try:
        u = urllib.parse.urljoin(base, loc[:2000])
        parts = urllib.parse.urlsplit(u)
        parts.port                                      # noqa: B018  raises on a bad port
        return u
    except ValueError:
        return None

# ---------------------------------------------------------------- email and domain records


def txt_join(data):
    """A TXT record as one string. Cloudflare sends "quoted" "pieces"; Google sends the joined text."""
    if data.startswith('"'):
        return "".join(m.replace('\\"', '"') for m in re.findall(r'"((?:[^"\\]|\\.)*)"', data))
    return data


_SPF_MECH = re.compile(r"(?i)^[+\-~?]?(all|include:\S+|a(?:[:/]\S+)?|mx(?:[:/]\S+)?|ptr(?::\S+)?|ip4:\S+|ip6:\S+|"
                       r"exists:\S+)$")
_SPF_MOD = re.compile(r"(?i)^[a-z][a-z0-9_.\-]*=\S*$")


def _spf_term(t):
    """None if the term is fine; "error" if it is not valid SPF; "everyone" if it lets the whole internet send."""
    if _SPF_MOD.match(t) and not _SPF_MECH.match(t):
        return None                                     # a modifier (redirect=, exp=, or one we don't know)
    if not _SPF_MECH.match(t):
        return "error"
    q = t[0] if t[0] in "+-~?" else "+"
    mech = t.lstrip("+-~?")
    if mech.lower().startswith(("ip4:", "ip6:")):
        try:
            net = ipaddress.ip_network(mech[4:], strict=False)
        except ValueError:
            return "error"
        if net.version != int(mech[2]):
            return "error"
        if q == "+" and net.prefixlen < (8 if net.version == 4 else 16):
            return "everyone"
    return None


def parse_spf(txts):
    """(status, fact, catch-all, record) for the SPF records among a name's TXT records. The whole record is parsed
    before anything is shortened, and the FIRST "all" decides (later terms never run). An invalid term before it means
    the record is broken (warn); a range wide enough to be everyone fails like +all. fact is our own words; record
    is the site's text, for evidence only."""
    recs = [t for t in txts if re.match(r"(?i)^v=spf1(\s|$)", t.strip())]
    if not recs:
        return "fail", "no SPF record", None, None
    if len(recs) > 1:
        return "fail", f"{len(recs)} SPF records (mail servers treat more than one as an error)", None, \
            clean(" | ".join(recs), 400)
    rec = recs[0][:4000]
    terms = rec.split()[1:]
    for t in terms:
        if re.fullmatch(r"[+\-~?]?all", t, re.I):
            break
        kind = _spf_term(t)
        if kind == "error":
            return "warn", "one SPF record, but the record has an error before its catch-all rule", "error", \
                clean(rec, 400)
        if kind == "everyone":
            return "fail", "one SPF record that lets the whole internet send (a range that wide is the same as +all)", \
                "+all", clean(rec, 400)
    first_all = next((t.lower() for t in terms if re.fullmatch(r"[+\-~?]?all", t, re.I)), None)
    redirect = next((t.split("=", 1)[1] for t in terms if t.lower().startswith("redirect=")), None)
    shown = clean(rec, 400)
    if first_all:
        q = first_all[0] if first_all[0] in "+-~?" else "+"
        if q in "-~":
            return "pass", f"one SPF record; its catch-all rule is {q}all", f"{q}all", shown
        if q == "?":
            return "warn", "one SPF record; its catch-all rule is ?all (no rule for other senders)", "?all", shown
        return "fail", "one SPF record; its catch-all rule is +all (anyone may send)", "+all", shown
    if redirect:
        return "redirect", "one SPF record that hands off to another name", redirect, shown
    return "warn", "one SPF record with no catch-all rule for other senders", None, shown


DMARC_POLICIES = ("none", "quarantine", "reject")
DMARC_RE = re.compile(r"^v=DMARC1\s*(;|$)")        # exactly v=DMARC1, and first


def parse_dmarc(txts, inherited=False):
    """(status, fact, policy, record) for the TXT records at one _dmarc name. inherited: the record belongs to a parent
    domain, so its sp= (subdomain policy) applies when present."""
    recs = [t for t in txts if DMARC_RE.match(t.strip())]
    if not recs:
        return "fail", "no DMARC record", None, None
    if len(recs) > 1:
        return "fail", f"{len(recs)} DMARC records (mail servers ignore them all)", None, clean(" | ".join(recs), 400)
    tags = {}
    for part in recs[0][:4000].split(";"):
        k, _, v = part.partition("=")
        if k.strip():
            tags.setdefault(k.strip().lower(), v.strip().lower())
    shown = clean(recs[0], 400)
    p, sp = tags.get("p"), tags.get("sp")
    if p not in DMARC_POLICIES:
        return "fail", "a DMARC record without a valid policy (p=)", None, shown
    if inherited and "sp" in tags:
        if sp not in DMARC_POLICIES:
            return "unknown", "the parent domain's DMARC subdomain policy (sp=) isn't one we can read", None, shown
        tag, pol = "sp", sp
    else:
        tag, pol = "p", p
    if pol == "none":
        return "warn", f"DMARC policy {tag}=none (watching only)", "none", shown
    pct = tags.get("pct", "100")
    if (re.fullmatch(r"\d{1,3}", pct) and int(pct) < 100) or tags.get("t") == "y":
        return "warn", f"DMARC policy {tag}={pol} is set but only on part of your mail", "partial", shown
    return "pass", f"DMARC policy {tag}={pol}", pol, shown


def parse_caa(data):
    """(tag, value) from a CAA answer in either form DNS-over-HTTPS returns: 0 issue "ca.example" or \\# hex."""
    data = data.strip()
    if data.startswith("\\#"):
        try:
            raw = bytes.fromhex("".join(data.split()[2:]))
            tl = raw[1]
            return raw[2:2 + tl].decode("ascii", "replace").lower(), clean(raw[2 + tl:].decode("utf-8", "replace"), 120)
        except (ValueError, IndexError):
            return None, None
    m = re.match(r'^\d{1,3}\s+([A-Za-z0-9]{1,15})\s+"?(.{0,500}?)"?$', data)
    return (m.group(1).lower(), clean(m.group(2), 120)) if m else (None, None)

# ---------------------------------------------------------------- the checks and the points

# code, points, share of the points a "warn" earns, group, plain label (no technical names: those go in the fixes)
POINTS = [
    ("cert_valid", 15, 0.0, "Website Lock", "Secure address opens, certificate checks out"),
    ("cert_expiry", 6, 0.5, "Website Lock", "Certificate not close to running out"),
    ("http_redirect", 10, 0.5, "Website Lock", "Plain address sends visitors to the secure one"),
    ("cert_key", 3, 0.0, "Website Lock", "Certificate key is a strong size"),
    ("tls10", 6, 0.0, "Lock Versions", "Turns away the 1999 lock version"),
    ("tls11", 5, 0.0, "Lock Versions", "Turns away the 2006 lock version"),
    ("tls13", 3, 0.0, "Lock Versions", "Offers the 2018 lock version"),
    ("pq", 2, 0.0, "Lock Versions", "Lock stands up to future computers"),
    ("hsts", 6, 0.5, "Browser Protections", "Tells browsers to always use the secure address"),
    ("nosniff", 3, 0.0, "Browser Protections", "Tells browsers not to guess file types"),
    ("frame", 3, 0.0, "Browser Protections", "Other sites can't show your pages inside theirs"),
    ("csp", 2, 0.0, "Browser Protections", "Sets rules for what your pages may load"),
    ("cookies", 3, 0.0, "Browser Protections", "Cookies only travel over the secure address"),
    ("forms", 4, 0.0, "Browser Protections", "Forms send over the secure address"),
    ("mixed", 3, 0.0, "Browser Protections", "Page loads nothing over the plain address"),
    ("quiet", 2, 0.0, "Browser Protections", "Doesn't announce exact software versions"),
    ("mx", 0, 0.0, "Email", "Takes email at this domain"),
    ("spf", 10, 0.5, "Email", "Lists who may send email as you"),
    ("dmarc", 10, 0.5, "Email", "Tells mail servers what to do with fake email"),
    ("dnssec", 2, 0.0, "Domain", "Address records can be proven real"),
    ("caa", 2, 0.0, "Domain", "Says which companies may make its certificates"),
]
PTS = {c: p for c, p, _, _, _ in POINTS}
WARN_SHARE = {c: w for c, _, w, _, _ in POINTS}
LABELS = {c: lbl for c, _, _, _, lbl in POINTS}
GROUPS = {c: g for c, _, _, g, _ in POINTS}
ORDER = [c for c, *_ in POINTS]
STATUSES = ("pass", "fail", "warn", "unknown")
assert sum(PTS.values()) == 100


def check(code, status, fact, source, evidence=None, detail=None):
    """One check. fact and source are our own words; evidence holds anything copied from the site."""
    assert status in STATUSES and code in PTS
    c = {"code": code, "label": LABELS[code], "group": GROUPS[code], "status": status,
         "fact": clean(fact, 300), "source": clean(source, 200), "checked_at": now_utc(),
         "points": PTS[code], "earned": earned_points(code, status)}
    if detail:
        c["detail"] = detail
    if evidence:
        c["evidence"] = {k: ev(v) for k, v in evidence.items() if v not in (None, "", [])}
    return c


def earned_points(code, status):
    if status == "pass":
        return PTS[code]
    if status == "warn":
        return int(PTS[code] * WARN_SHARE[code])
    return 0


def score(checks):
    """(score or None, earned, possible). An unknown check drops out of both top and bottom."""
    earned = sum(c["earned"] for c in checks if c["status"] != "unknown")
    possible = sum(c["points"] for c in checks if c["status"] != "unknown")
    return (round(100 * earned / possible) if possible else None), earned, possible


def band(s):
    if s is None:
        return "Not scored"
    return ("In good shape" if s >= 90 else "Solid, a few gaps" if s >= 75 else "Working, with gaps" if s >= 50
            else "Needs work" if s >= 25 else "Needs work now")


def guarded(code, source, fn):
    """A check that can't be read from what the site sent becomes "unknown", never a crash."""
    try:
        return fn()
    except Exception as e:
        return check(code, "unknown", f"couldn't read this from what the site sent ({type(e).__name__})", source)

# ---------------------------------------------------------------- running the checks on one domain


VERSION_RE = re.compile(r"(?<![\d.])\d{1,5}\.\d{1,5}")       # bounded: no rescans of a long digit run


def mail_domain(host):
    return host[4:] if host.startswith("www.") and host.count(".") >= 2 else host


def same_site(a, b):
    """The same site for the forwarding check: equal, www/non-www of each other, or one a subdomain of the other."""
    a, b = mail_domain(a), mail_domain(b)
    return a == b or a.endswith("." + b) or b.endswith("." + a)


def check_web(host, dns, budget, facts, site_ev):
    """The website lock, lock versions and browser protections. Returns a list of checks."""
    src_tls = f"TLS handshake with {host}:443"
    ip, addrs, resolver = resolve(host, dns)
    facts.update(addresses=addrs, pinned=ip, resolver=resolver)

    def take(what):
        try:
            budget.take(what)
            return True
        except OutOfBudget:
            return False

    # 1. robots.txt over https: this first connection also gives the certificate and the lock version
    tls, cert_err, https_error, robots, robots_read = None, None, None, None, False
    if take("https robots.txt"):
        r = http_get("https", host, ip, "/robots.txt", max_bytes=MAX_ROBOTS)
        tls = r.tls                                     # a read error after a good handshake keeps the TLS facts
        if r.error:
            if r.error.startswith("cert"):
                cert_err = r.error
            elif tls is None:
                https_error = r.error
                if not r.error.startswith("tls") and take("TLS handshake only, second try"):
                    tls, err2 = tls_handshake(host, ip)  # no HTTP request: robots.txt hasn't said yes yet
                    if tls is not None:
                        https_error = None
                    elif err2 and err2.startswith("cert"):
                        cert_err, https_error = err2, None
        else:
            robots = robots_redirect(r, host, dns, budget) if r.status in REDIRECTS else r
            robots_read = robots is not None
    https_ok = tls is not None
    if not https_ok and not robots_read and take("http robots.txt"):
        r = http_get("http", host, ip, "/robots.txt", max_bytes=MAX_ROBOTS)
        if not r.error and r.status not in REDIRECTS:
            robots, robots_read = r, True
    allowed, facts["robots"] = robots_allow(robots, host)

    # 2. the certificate on the typed name
    info, der = (tls.get("cert"), tls.get("der")) if https_ok else (None, None)
    if not https_ok and cert_err and take("unverified handshake for certificate facts"):
        der = unverified_der(host, ip)
        info = decode_der(der)
    cert, cert_ev = cert_facts(info, der)
    facts["certificate"], site_ev["certificate"] = cert, cert_ev

    # 3. lock versions (a fixed cost, so before the pages)
    out = lock_version_checks(host, ip, tls, budget, src_tls)

    # 4. the home page, only after robots.txt said yes; every new host on the way needs its own yes
    gate = RobotsGate(host, dns, budget)
    home, page, failures, landing_seen, home_verified = None, None, [], False, False
    if allowed:
        gate.answers[host] = True
        home, hops, stop = follow(f"https://{host}/" if https_ok else f"http://{host}/", dns, budget, typed=host,
                                  gate=gate)
        site_ev["home_hops"] = [h["url"] for h in hops]
        site_ev["home_hop_errors"] = [h["error"] for h in hops if h["error"]]
        facts["home_chain"] = [{"scheme": h["scheme"], "where": where(h["host"], host), "status": h["status"],
                                "result": plain_error(h["error"]) if h["error"] else "answered"} for h in hops]
        failures += [(h["host"], h["error"]) for h in hops if h["scheme"] == "https" and
                     (h["error"] or "").startswith("cert")]
        if stop:
            facts["home_stop"] = stop
        landing_seen = home is not None and not stop
        if home is not None and not home.error and home.status and 200 <= home.status < 300:
            ct = (home.header("content-type") or "").lower()
            page = parse_page(home.text()) if ("html" in ct or not ct) else Page()
            site_ev["home_url"] = clean(home.url, 300)
            site_ev["title"] = clean(page.title, 160) or None
            facts["home_status"] = home.status
            home_verified = home.url.startswith("https://")
        elif home is not None:
            facts["home_status"], facts["home_error"] = home.status, plain_error(home.error) if home.error else None
    else:
        facts["home_stop"] = "robots.txt didn't say yes (or couldn't be read), so we didn't load the home page"

    # 5. the plain address, through to where it lands
    rc, bad2 = redirect_check(host, dns, budget, allowed, home_verified, gate)
    failures += bad2 + gate.cert_failures
    if gate.log:
        facts["robots_elsewhere"] = [w for w, _ in gate.log]
        site_ev["robots_elsewhere"] = [f"{h}: {why}" for (_, why), h in zip(gate.log, gate.hosts)]
    out.append(rc)
    out += cert_checks(https_ok, cert_err, https_error, cert, failures, landing_seen, host, src_tls)
    # 6. browser protections, read from the home page
    out += header_checks(home, page, https_ok, facts, host)
    return out


def robots_allow(r, host):
    if r is None:
        return False, "robots.txt couldn't be read, so we stayed out of the home page"
    if r.status in (401, 403):
        return False, f"robots.txt answered {r.status}; treated as 'stay out'"
    if r.status and r.status >= 500:
        return False, f"robots.txt answered {r.status}; treated as 'stay out' for now"
    if not r.status or r.status >= 400:
        return True, f"no robots.txt ({r.status}); the home page is allowed"
    if r.status in REDIRECTS:
        return False, "robots.txt forwards somewhere we didn't read; treated as 'stay out'"
    lines = r.text().splitlines()
    if getattr(r, "undecodable", False) or r.truncated or len(lines) > 5000:
        return False, "robots.txt couldn't be read whole, so we stayed out of the home page"
    rp = urllib.robotparser.RobotFileParser()
    rp.parse(lines)
    ok = rp.can_fetch(UA_TOKEN, f"https://{host}/")
    return ok, ("robots.txt allows the home page" if ok else "robots.txt asks us to stay out of the home page")


def twin(a, b):
    """b is a itself or its www/non-www twin."""
    return b == a or b == "www." + a or a == "www." + b


def where(host, typed):
    """Our own words for a host the site sent us to (the name itself goes in evidence)."""
    if host == typed:
        return "the typed name"
    if host == "www." + typed:
        return "its www address"
    if typed == "www." + host:
        return "its address without www"
    return "another name on the same site" if same_site(typed, host) else "another site"


def robots_redirect(r, host, dns, budget):
    """Follow one robots.txt redirect, and only to https://<host or its www twin>/robots.txt. Anything else (the
    home page, another path, another site) is not followed: None, which reads as "couldn't be read", stay out."""
    try:
        nxt = safe_join(f"https://{host}/robots.txt", r.header("location") or "")
        parts = urllib.parse.urlsplit(nxt) if nxt else None
        ok = bool(parts) and parts.scheme == "https" and parts.path == "/robots.txt" and not parts.query and \
            parts.port in (None, 443) and not parts.username and not parts.password
    except ValueError:
        return None
    h = valid_host_or_none(parts.hostname) if ok else None
    if not h or not twin(host, h):
        return None
    try:
        ip = resolve(h, dns)[0]
        budget.take(f"https robots.txt on {where(h, host)}")
    except (Refused, OutOfBudget):
        return None
    r2 = http_get("https", h, ip, "/robots.txt", max_bytes=MAX_ROBOTS)
    return r2 if not r2.error and r2.status not in REDIRECTS else None


class RobotsGate:
    """robots.txt for every new host a forwarding chain reaches, read before any page there (inside the budget)."""

    def __init__(self, typed, dns, budget):
        self.typed, self.dns, self.budget = typed, dns, budget
        self.answers, self.log, self.hosts, self.cert_failures = {}, [], [], []

    def check(self, scheme, host, ip):
        if host in self.answers:
            return self.answers[host]
        r = None
        try:
            self.budget.take(f"robots.txt on {where(host, self.typed)}")
            r = http_get(scheme, host, ip, "/robots.txt", max_bytes=MAX_ROBOTS)
        except OutOfBudget:
            pass
        if r is not None and r.error:
            if scheme == "https" and r.error.startswith("cert"):
                self.cert_failures.append((host, r.error))
            r = None
        elif r is not None and r.status in REDIRECTS:
            r = robots_redirect(r, host, self.dns, self.budget)
        ok, why = robots_allow(r, host)
        self.answers[host] = ok
        self.log.append((f"{where(host, self.typed)}: {why}", why))
        self.hosts.append(host)
        return ok


def follow(start, dns, budget, max_hops=MAX_HOPS, max_bytes=MAX_BODY, typed=None, gate=None):
    """GET start, following redirects (at most max_hops, http/https only, default ports only). Every hop's name is
    validated and every hop's addresses vetted before we connect; with a gate, a new host needs its own robots.txt
    yes first. Returns (final Resp or None, hops, stop reason). A hop's url, host and error are the site's text
    (evidence only); the stop reason is ours."""
    hops, url = [], start
    for i in range(max_hops + 1):
        try:
            parts = urllib.parse.urlsplit(url)
            port, hostname = parts.port, parts.hostname
        except ValueError:
            return None, hops, "a forwarding address didn't parse; not followed"
        if parts.scheme not in ("http", "https"):
            return None, hops, "a forwarding address isn't a web address; not followed"
        if parts.username or parts.password or port not in (None, 80 if parts.scheme == "http" else 443):
            return None, hops, "a forwarding address named an unusual port or a user name; not followed"
        host = valid_host_or_none(hostname)
        if host is None:
            return None, hops, "a forwarding address isn't a valid public name; not followed"
        try:
            ip, _, _ = resolve(host, dns)
        except Refused:
            return None, hops, "a forwarding address points somewhere that isn't public; not followed"
        if gate is not None and not gate.check(parts.scheme, host, ip):
            return None, hops, "the place it forwards to didn't give a robots.txt yes, so we stopped there"
        try:
            budget.take(f"{parts.scheme} page on {where(host, typed or host)}")
        except OutOfBudget:
            return None, hops, "connection limit reached while following forwards"
        target = ((parts.path or "/") + (f"?{parts.query}" if parts.query else ""))[:2000]
        r = http_get(parts.scheme, host, ip, target, max_bytes=max_bytes)
        hops.append({"url": clean(f"{parts.scheme}://{host}{target}", 300), "scheme": parts.scheme, "host": host,
                     "status": r.status, "error": r.error, "resp": r})
        loc = r.header("location")
        if r.status in REDIRECTS and loc:
            if i == max_hops:
                return None, hops, f"more than {max_hops} forwards; stopped"
            nxt = safe_join(f"{parts.scheme}://{host}{target}", loc)
            if nxt is None:
                return None, hops, "a forwarding address didn't parse; not followed"
            url = nxt
            continue
        return r, hops, None
    return None, hops, "stopped"      # pragma: no cover


def cert_facts(info, der):
    """(our facts, evidence): dates and key from the certificate; its names and issuer are the site's text."""
    facts, evid = {}, {}
    if info:
        try:
            after = dt.datetime.fromtimestamp(ssl.cert_time_to_seconds(info["notAfter"]), dt.timezone.utc)
            before = dt.datetime.fromtimestamp(ssl.cert_time_to_seconds(info["notBefore"]), dt.timezone.utc)
            facts.update(not_after=after.isoformat(timespec="seconds"),
                         days_left=int((after - dt.datetime.now(dt.timezone.utc)).total_seconds() // 86400),
                         lifetime_days=(after - before).days)
        except (KeyError, ValueError, TypeError, OverflowError):
            pass
        names = [v for k, v in info.get("subjectAltName", ()) if k == "DNS"][:20]
        issuer = {k: v for rdn in info.get("issuer", ()) for k, v in rdn}
        evid.update(names=ev(names, 100, 20), issuer=ev(issuer.get("organizationName") or issuer.get("commonName"), 100))
    key = cert_key(der) if der else None
    if key:
        facts.update(key_type=key[0], key_size=key[1])
    return facts, evid


VERIFY_WORDS = {10: ("has expired", "expired"), 62: ("is issued for a different name", "name"),
                18: ("is self-signed", "untrusted"), 19: ("chains to a certificate browsers don't trust", "untrusted"),
                20: ("comes from an issuer browsers don't know, or the server leaves out a middle certificate",
                     "chain"), 2: ("is missing a middle certificate", "chain"),
                21: ("can't be checked against its issuer", "chain"), 9: ("isn't valid yet", "other")}


def cert_checks(https_ok, cert_err, https_error, cert, failures, landing_seen, typed, src):
    """failures: every (host, verify error) seen on any https connection. PASS needs the typed name verified and no
    failure anywhere we reached; a chain that stopped early says the landing page's certificate wasn't checked."""
    out = []
    on_typed = [e for h, e in failures if h == typed]
    elsewhere = [(h, e) for h, e in failures if h != typed]
    err = cert_err or (on_typed[0] if on_typed else None)
    if err:
        m = re.match(r"cert: (\d{1,4})", err)
        words, detail = VERIFY_WORDS.get(int(m.group(1)) if m else None, ("doesn't pass the browser's check", "other"))
        if cert.get("days_left") is not None and cert["days_left"] < 0:
            words, detail = VERIFY_WORDS[10]
        out.append(check("cert_valid", "fail", f"the certificate on the typed name {words}", src,
                         {"verify_error": err}, detail=detail))
    elif elsewhere:
        out.append(check("cert_valid", "fail", "a page it forwards to has a certificate that doesn't pass the "
                         "browser's check", src, {"hosts": [h for h, _ in elsewhere],
                                                  "verify_errors": [e for _, e in elsewhere]}, detail="landing"))
    elif https_ok:
        out.append(check("cert_valid", "pass", "certificate trusted and valid for the typed name and every secure page "
                         "we reached" + ("" if landing_seen else "; the forwarding stopped before the landing page, so "
                                         "that page's certificate wasn't checked"), src))
    elif https_error:
        out.append(check("cert_valid", "fail", f"the secure address didn't open ({https_error})", src,
                         detail="no_https"))
    else:
        out.append(check("cert_valid", "unknown", "connection limit reached before the secure address was tried", src))
    d = cert.get("days_left")
    if d is None:
        out.append(check("cert_expiry", "unknown", "no certificate dates to read", src))
    else:
        life = cert.get("lifetime_days") or 90
        warn_at, fail_at = min(21, life / 3), min(7, life / 9)     # a 6-day certificate with 3 days left is normal
        st = "fail" if d < fail_at else "warn" if d < warn_at else "pass"
        out.append(check("cert_expiry", st, f"{d} days left (runs out {str(cert.get('not_after', '?'))[:10]}; "
                         f"{life}-day certificate)", src))
    kt, ks = cert.get("key_type"), cert.get("key_size")
    if not kt:
        out.append(check("cert_key", "unknown", "couldn't read the certificate's key as a kind we grade", src))
    elif kt in ("RSA", "RSA-PSS"):
        out.append(check("cert_key", "pass" if ks >= 2048 else "fail", f"RSA {ks}-bit key", src))
    elif kt == "EC":
        out.append(check("cert_key", "pass", f"ECDSA key on curve {ks}", src))
    else:
        out.append(check("cert_key", "pass", f"{kt} key", src))
    return out


def lock_version_checks(host, ip, tls, budget, src_tls):
    out = []
    https_ok = tls is not None
    for code, ver, name in (("tls10", "TLSv1", "TLS 1.0"), ("tls11", "TLSv1.1", "TLS 1.1")):
        if not https_ok:
            out.append(check(code, "unknown", "the secure address didn't open, so there was nothing to test", src_tls))
            continue
        if not can_offer(ver):
            out.append(check(code, "unknown", "this computer's encryption library can no longer offer that version, "
                             "so we couldn't test it", "local TLS library"))
            continue
        try:
            budget.take(f"{ver} hello")
        except OutOfBudget:
            out.append(check(code, "unknown", "connection limit reached before this test", src_tls))
            continue
        res = tls_version_probe(host, ip, ver)
        st = {"accepted": "fail", "refused": "pass"}.get(res, "unknown")
        fact = {"accepted": f"accepts {name}", "refused": f"turns down {name} with a clear answer"}.get(
            res, f"couldn't tell ({clean(res.partition(': ')[2], 80) or 'no clear answer'})")
        out.append(check(code, st, fact, f"{src_tls}: a hello offering only {name}; the server's first reply read"))
    if https_ok:
        v = tls.get("version") or "unknown"
        out.append(check("tls13", "pass" if v == "TLSv1.3" else "warn" if v.startswith("TLS") else "unknown",
                         f"agreed on {clean(v, 20)} when offered every current version", src_tls))
    else:
        out.append(check("tls13", "unknown", "the secure address didn't open", src_tls))
    out.append(pq_check(host, ip, https_ok, budget))
    return out


def plain_error(e):
    """Fixed words for an error (the raw text can carry a name the site chose, so it stays in evidence)."""
    e = e or ""
    if e == "timeout":
        return "timed out"
    if e == "deadline":
        return "ran past its time limit"
    if e.startswith("cert"):
        return "has a certificate problem"
    if e.startswith(("conn: Bad", "conn: Remote", "conn: Incomplete", "conn: LineTooLong", "conn: HTTP")):
        return "sent a reply we couldn't read"
    return "didn't answer cleanly"


def redirect_check(host, dns, budget, allowed, home_verified, gate):
    """http://<host>/ should forward, through a vetted chain, to a 2xx verified https page of the same site. Returns
    (check, [(host, verify error)] for https certificates that failed on the way)."""
    src = f"http://{host}/ (the plain address), followed to where it lands"
    if not allowed:
        return check("http_redirect", "unknown", "robots.txt didn't say yes, so we didn't load the plain address",
                     src), []
    final, hops, stop = follow(f"http://{host}/", dns, budget, typed=host, gate=gate)
    chain = {"chain": [h["url"] for h in hops], "errors": [h["error"] for h in hops if h["error"]]}
    bad = [(h["host"], h["error"]) for h in hops if h["scheme"] == "https" and (h["error"] or "").startswith("cert")]
    if not hops:
        return check("http_redirect", "unknown", f"couldn't try the plain address ({stop or 'no connection left'})",
                     src), bad
    first = hops[0]
    if first["error"]:
        if "ConnectionRefused" in first["error"]:
            if home_verified:
                return check("http_redirect", "pass", "nothing answers on the plain address (port 80 is closed), and "
                             "the secure home page opened and checked out, so nobody lands on an unsecured page", src,
                             detail="closed"), bad
            return check("http_redirect", "unknown", "nothing answers on the plain address, and we didn't get a "
                         "verified secure home page in this run to go with it", src), bad
        return check("http_redirect", "unknown", f"couldn't tell: the plain address {plain_error(first['error'])}",
                     src), bad
    if stop:
        return check("http_redirect", "unknown", f"couldn't follow the forwarding to the end: {stop}", src, chain), bad
    last = hops[-1]
    if final is None or final.error:
        if last["scheme"] == "https" and (last["error"] or "").startswith("cert"):
            return check("http_redirect", "fail", "forwards to https, but the certificate where it lands doesn't "
                         "check out", src, chain), bad
        return check("http_redirect", "unknown", f"couldn't tell: the last page {plain_error(last['error'])}", src,
                     chain), bad
    if last["scheme"] != "https":
        return check("http_redirect", "fail", "the plain address serves a page itself" if len(hops) == 1 else
                     "the plain address forwards, but ends on a plain page", src, chain), bad
    if not same_site(host, last["host"]):
        return check("http_redirect", "warn", "forwards to a secure page on another site", src, chain,
                     detail="other_site"), bad
    if not 200 <= final.status < 300:
        return check("http_redirect", "unknown", f"forwards to https, but that page answered {final.status} instead "
                     "of showing a page", src, chain), bad
    codes = [h["status"] for h in hops[:-1]]
    if all(c in (301, 308) for c in codes):
        return check("http_redirect", "pass", f"forwards to a verified https page of the same site "
                     f"({' then '.join(map(str, codes))})", src, chain), bad
    return check("http_redirect", "warn", "forwards to the secure site, but with a temporary forward, so browsers "
                 "don't remember it", src, chain), bad


def pq_check(host, ip, https_ok, budget):
    src = f"openssl s_client to {host}:443 offering only {PQ_GROUP}"
    if not https_ok:
        return check("pq", "unknown", "the secure address didn't open", src)
    openssl, ver = find_openssl()
    if not openssl:
        return check("pq", "unknown", f"needs OpenSSL 3.5 or newer on this computer (found: {ver})", src)
    try:
        argv = pq_argv(openssl, host, ip)
        budget.take("post-quantum hello")
    except (Refused, OutOfBudget) as e:
        return check("pq", "unknown", f"not tested: {type(e).__name__}", src)
    rc, out = run_openssl(argv)
    st, fact = read_pq(rc, out)
    return check("pq", st, fact, f"{src} ({ver})")


def hsts_max_age(value):
    """max-age as its own directive with a whole-number value; None if missing, repeated or malformed."""
    ages = []
    for d in value.split(";"):
        k, eq, v = d.strip().partition("=")
        if k.strip().lower() == "max-age":
            v = v.strip()
            v = v[1:-1] if len(v) >= 2 and v[0] == v[-1] == '"' else v
            if not eq or not re.fullmatch(r"\d{1,12}", v):
                return None
            ages.append(int(v))
    return ages[0] if len(ages) == 1 else None


def frame_ancestors(policy):
    """The frame-ancestors sources of one CSP, or None if it has no such directive."""
    for d in policy.split(";"):
        parts = d.strip().split()
        if parts and parts[0].lower() == "frame-ancestors":
            return [p.lower() for p in parts[1:]]
    return None


def open_source(src):
    """A source that lets any site in: "*", or a scheme alone ("https:", "wss:", any scheme: with no host)."""
    return src == "*" or bool(re.fullmatch(r"[a-z][a-z0-9+.\-]*:", src))


def header_checks(home, page, https_ok, facts, typed):
    codes = ("hsts", "nosniff", "frame", "csp", "cookies", "forms", "mixed", "quiet")
    if home is None or page is None:
        why = facts.get("home_stop") or (f"the home page {plain_error(facts['home_error'])}" if facts.get("home_error")
                                         else f"the home page answered {facts.get('home_status')}"
                                         if facts.get("home_status") else "no home page read")
        out = []
        for c in codes:
            if c == "hsts" and not https_ok:
                out.append(check(c, "fail", "the secure address doesn't open, so browsers can't be told to use it",
                                 "TLS handshake"))
            else:
                out.append(check(c, "unknown", f"home page not read: {why}", "home page"))
        return out
    try:
        final_host = urllib.parse.urlsplit(home.url).hostname or "?"
    except ValueError:
        final_host = "?"
    src = f"the home page on {where(final_host, typed)}" + (" (first 2 MB)" if home.truncated else "")
    secure = home.url.startswith("https://")
    cut = " in the first 2 MB of the page" if home.truncated else ""
    csps = home.all("content-security-policy")
    too_long = home.cut_headers

    def cut_check(code, *names):
        hit = [n for n in names if n in too_long]
        return check(code, "unknown", f"the {hit[0]} header was too long to read whole, so we didn't judge it",
                     src) if hit else None

    def hsts():
        if cut_check("hsts", "strict-transport-security"):
            return cut_check("hsts", "strict-transport-security")
        if not secure:
            return check("hsts", "fail", "the home page is served over the plain address", src)
        raw = home.header("strict-transport-security")
        if not raw:
            return check("hsts", "fail", "no Strict-Transport-Security header", src)
        age = hsts_max_age(raw)
        e = {"strict_transport_security": raw}
        if not age:
            return check("hsts", "fail", "a Strict-Transport-Security header without one positive max-age", src, e)
        if age >= 15552000:
            return check("hsts", "pass", f"Strict-Transport-Security with max-age {age} seconds", src, e)
        return check("hsts", "warn", f"Strict-Transport-Security with max-age {age} seconds (under 180 days)", src, e)

    def nosniff():
        if cut_check("nosniff", "x-content-type-options"):
            return cut_check("nosniff", "x-content-type-options")
        v = home.header("x-content-type-options")
        ok = (v or "").strip().lower() == "nosniff"
        return check("nosniff", "pass" if ok else "fail", "X-Content-Type-Options: nosniff" if ok else
                     "no X-Content-Type-Options: nosniff header", src, {"x_content_type_options": v} if v and not ok
                     else None)

    def frame():
        if cut_check("frame", "content-security-policy", "x-frame-options"):
            return cut_check("frame", "content-security-policy", "x-frame-options")
        lists = [frame_ancestors(p) for p in csps]
        lists = [x for x in lists if x is not None]
        xfo = (home.header("x-frame-options") or "").strip()
        e = {"frame_ancestors": [" ".join(x) for x in lists], "x_frame_options": xfo}
        tight = [x for x in lists if not any(open_source(s) for s in x)]
        if tight:
            return check("frame", "pass", "CSP frame-ancestors limits who may show the pages", src, e)
        if lists:
            return check("frame", "fail", "CSP frame-ancestors lets any site show the pages", src, e)
        if xfo.upper() in ("DENY", "SAMEORIGIN"):
            return check("frame", "pass", f"X-Frame-Options {xfo.upper()}", src)
        return check("frame", "fail", "no X-Frame-Options DENY/SAMEORIGIN and no CSP frame-ancestors", src,
                     e if xfo else None)

    def csp():
        if cut_check("csp", "content-security-policy"):
            return cut_check("csp", "content-security-policy")
        if csps:
            return check("csp", "pass", "a Content-Security-Policy header", src, {"content_security_policy": csps[0]})
        if page.meta_csp:
            return check("csp", "pass", "a Content-Security-Policy in a meta tag", src,
                         {"content_security_policy": page.meta_csp})
        ro = home.header("content-security-policy-report-only")
        return check("csp", "warn", "only a report-only Content-Security-Policy" if ro else
                     "no Content-Security-Policy", src)

    def cookies():
        if cut_check("cookies", "set-cookie"):
            return cut_check("cookies", "set-cookie")
        all_ = home.all("set-cookie")
        if not secure:
            return check("cookies", "unknown", "the home page isn't on https, so this doesn't apply yet", src)
        if not all_:
            return check("cookies", "pass", "the home page sets no cookies", src)
        first = all_[:50]
        scope = f"the first 50 of {len(all_)} cookies" if len(all_) > 50 else f"{len(all_)} cookies"
        loose = [c.split("=", 1)[0] for c in first
                 if "secure" not in [a.strip().lower() for a in c.split(";")[1:]]]
        if loose:
            return check("cookies", "fail", f"{len(loose)} of {scope} without Secure", src,
                         {"cookie_names_without_secure": loose})
        return check("cookies", "pass", f"all of {scope} marked Secure", src)

    def forms():
        plain, unreadable = [], 0
        for f in page.forms:
            action = safe_join(home.url, f["action"] or home.url)
            if action is None:
                unreadable += 1
            elif f["fields"] and action.lower().startswith("http://"):
                plain.append(action)
        scope = (f"the first {MAX_FORMS} forms" if page.forms_capped else f"{len(page.forms)} form(s)") + cut
        if plain:
            return check("forms", "fail", f"{len(plain)} of {scope} send to the plain address", src,
                         {"form_actions": plain})
        if unreadable:
            return check("forms", "unknown", f"{unreadable} of {scope} have an address that doesn't parse", src)
        return check("forms", "pass", f"none of {scope} send over plain http", src)

    def mixed():
        if not secure:
            return check("mixed", "unknown", "the home page isn't on https, so this doesn't apply yet", src)
        plain = [(t, u) for t, u in page.resources if u.strip().lower().startswith("http://")]
        scope = (f"the first {MAX_RESOURCES} files" if page.resources_capped else f"{len(page.resources)} files") + cut
        if plain:
            kinds = sorted({t for t, _ in plain})
            return check("mixed", "fail", f"{len(plain)} of {scope} load over plain http ({', '.join(kinds)})", src,
                         {"plain_http_files": [u for _, u in plain]})
        return check("mixed", "pass", f"all of {scope} load over https or from the same site", src)

    def quiet():
        loud, e = [], {}
        for h in ("server", "x-powered-by", "x-aspnet-version", "x-aspnetmvc-version", "x-generator"):
            v = (home.header(h) or "")[:200]
            if v and VERSION_RE.search(v):
                loud.append(f"the {h} header")
                e[h.replace("-", "_")] = v
        if page.generator and VERSION_RE.search(page.generator[:200]):
            loud.append("the generator tag")
            e["generator"] = page.generator
        return check("quiet", "warn" if loud else "pass", ("an exact software version in " + ", ".join(loud)) if loud
                     else "no exact software version in the headers or generator tag", src, e or None)

    return [guarded(c, src, fn) for c, fn in (("hsts", hsts), ("nosniff", nosniff), ("frame", frame), ("csp", csp),
                                                ("cookies", cookies), ("forms", forms), ("mixed", mixed),
                                                ("quiet", quiet))]


def dnssec_check(dom, dns):
    """pass only on a positive answer for the name with the resolver's AD flag; fail on a positive answer without
    it; an authenticated "no such name" or a failed lookup is unknown."""
    for rtype in ("SOA", "A"):
        a = dns.query(dom, rtype)
        if a.ok and a.status == 0 and a.data(rtype):
            src = f"DNS {rtype} {dom} via {a.provider}"
            return check("dnssec", "pass" if a.ad else "fail", "a positive answer, signed and validated (AD flag)"
                         if a.ad else "a positive answer that is not signed (no AD flag)", src)
    return check("dnssec", "unknown", "no positive answer for the name to judge by", f"DNS SOA/A {dom}")


def check_email_and_domain(dom, dns):
    """(checks, mx_state). mx_state: listed / null (says it takes no email) / none (nothing listed) / unknown."""
    out = []
    via = lambda a: f" via {a.provider}" if a.provider else ""    # noqa: E731
    # MX
    mx = dns.query(dom, "MX")
    if not mx.ok:
        state = "unknown"
        out.append(check("mx", "unknown", "the mail-server lookup failed", f"DNS MX {dom}"))
    else:
        hosts = mx.data("MX")
        null = bool(hosts) and all(re.fullmatch(r"0\s+\.?", h.strip()) for h in hosts)
        state = "null" if null else "listed" if hosts else "none"
        out.append(check("mx", "pass", {"null": "says it takes no email (a null MX record)",
                                        "listed": f"{len(hosts)} mail server(s) listed",
                                        "none": "no mail servers listed"}[state], f"DNS MX {dom}{via(mx)}",
                         {"mx": hosts} if state == "listed" else None))
    # SPF
    def spf():
        t = dns.query(dom, "TXT")
        if not t.ok:
            return check("spf", "unknown", "the TXT lookup failed" + (" (an incomplete answer)" if t.incomplete
                                                                       else ""), f"DNS TXT {dom}")
        if t.cut:
            return check("spf", "unknown", "a TXT record was too long to read whole, so we didn't judge it",
                         f"DNS TXT {dom}")
        st, fact, tail, rec = parse_spf([txt_join(x) for x in t.data("TXT")])
        e = {"spf_record": rec}
        detail = {"no SPF record": "missing"}.get(fact) or ("many" if "records" in fact else
                                                           "plus_all" if tail == "+all" else
                                                           "error" if tail == "error" else None)
        if st == "redirect":
            target = valid_host_or_none(tail)
            r = dns.query(target, "TXT") if target else None
            if r is not None and r.ok:
                st2, fact2, tail2, rec2 = parse_spf([txt_join(x) for x in r.data("TXT")])
                st = st2 if st2 != "redirect" else "warn"
                fact = f"{fact}; there: {fact2}"
                e["spf_redirect_record"] = rec2
                detail = "plus_all" if tail2 == "+all" else detail
            else:
                st, fact = "warn", f"{fact}; we couldn't read where it hands off"
        return check("spf", st, fact, f"DNS TXT {dom}{via(t)}", e, detail)
    out.append(guarded("spf", f"DNS TXT {dom}", spf))

    # DMARC: walk up the labels to the first _dmarc record (at most 5 lookups)
    def dmarc():
        labels = dom.split(".")
        for i in range(min(5, len(labels) - 1)):
            name = ".".join(labels[i:])
            d = dns.query(f"_dmarc.{name}", "TXT")
            if not d.ok:
                return check("dmarc", "unknown", "the DMARC lookup failed", f"DNS TXT _dmarc.{name}")
            txts = [txt_join(x) for x in d.data("TXT")]
            if any(DMARC_RE.match(x.strip()) for x in txts):
                st, fact, pol, rec = parse_dmarc(txts, inherited=i > 0)
                if i:
                    fact = f"from {name}: {fact}"
                return check("dmarc", st, fact, f"DNS TXT _dmarc.{name}{via(d)}", {"dmarc_record": rec},
                             {"none": "none", "partial": "partial"}.get(pol) or
                             (None if st in ("pass", "unknown") else "invalid"))
        return check("dmarc", "fail", "no DMARC record for the domain or its parents", f"DNS TXT _dmarc.{dom}",
                     detail="missing")
    out.append(guarded("dmarc", f"DNS TXT _dmarc.{dom}", dmarc))
    out.append(guarded("dnssec", f"DNS {dom}", lambda: dnssec_check(dom, dns)))

    # CAA, climbing to the parent the way certificate issuers do
    def caa():
        name, found, via_name = dom, [], None
        while name.count(".") >= 1:
            c = dns.query(name, "CAA")
            if not c.ok:
                return check("caa", "unknown", "the CAA lookup failed", f"DNS CAA {dom}")
            recs = [(t_, v) for t_, v in (parse_caa(x) for x in c.data("CAA")) if t_]
            if recs:
                found, via_name = recs, name
                break
            name = name.split(".", 1)[1]
            if name.count(".") == 0:
                break
        issuers = [v for t_, v in found if t_ in ("issue", "issuewild")]
        if issuers:
            return check("caa", "pass", f"CAA at {via_name} names {len(issuers)} issuer rule(s)", f"DNS CAA {dom}",
                         {"caa": [f"{t_} {v}" for t_, v in found]})
        return check("caa", "fail", "no CAA record", f"DNS CAA {dom}")
    out.append(guarded("caa", f"DNS CAA {dom}", caa))
    return out, state

# ---------------------------------------------------------------- fixes in plain words (our words only)


WHO = {"host": "your web host", "site": "whoever built your site", "host_site": "your web host or whoever built "
       "your site", "email": "whoever runs your email", "domain": "where you bought the domain"}


def fix_for(c, rec):
    """One fix for a failing or warning check: title, what's wrong, what to do, who, effort, and the line for the
    web person. Built only from our own words and our own numbers: nothing copied from the site goes in here (the
    site's text stays in the check's evidence)."""
    code, st, detail, dom = c["code"], c["status"], c.get("detail"), rec["domain"]
    state = rec.get("facts", {}).get("mx_state")
    cert = rec.get("facts", {}).get("certificate") or {}
    who_mail = WHO["domain"] if state == "null" else WHO["email"]
    if code == "cert_valid":
        if detail == "expired":
            return ("Renew your security certificate", "Your certificate has expired, so visitors get a browser "
                    "warning page instead of your site.", "Renew it and turn on automatic renewal. Many hosts "
                    "include a certificate at no extra cost.", WHO["host"], "minutes",
                    "TLS certificate expired; renew and enable auto-renewal")
        if detail == "name":
            return ("Get a certificate in your own name", "The secure address shows a certificate for a different "
                    "name, so visitors get a browser warning.", "Ask for a certificate issued for your own domain.",
                    WHO["host"], "an hour", "TLS certificate subjectAltName must include the domain")
        if detail == "no_https":
            return ("Turn on the secure address", "Your site has no working secure address, so browsers mark it 'Not secure' and "
                    "anything typed into it travels in the open.", "Ask for a certificate (many hosts include one at "
                    "no extra cost) and send every visitor to the https address.", WHO["host"], "an hour",
                    "HTTPS on port 443 with a trusted certificate")
        if detail == "landing":
            return ("Fix the certificate where visitors land", "Your address forwards visitors to a page whose "
                    "certificate doesn't pass the browser's check, so they get a warning there.", "Ask your host to "
                    "fix the certificate on that address, or forward visitors somewhere that has a good one.",
                    WHO["host"], "an hour", "TLS certificate on the final https origin of the redirect chain")
        return ("Fix your security certificate", "Your certificate doesn't pass the browser's check, so visitors "
                "get a warning page.", "Ask your host to reinstall the certificate with its full chain, from an "
                "issuer browsers trust.", WHO["host"], "an hour", "TLS certificate chain and trust")
    if code == "cert_expiry":
        d = cert.get("days_left")
        return ("Renew your certificate before it runs out",
                f"Your certificate runs out in {d} day{'s' if d != 1 else ''} ({str(cert.get('not_after', ''))[:10]}). "
                "After that, visitors get a warning page instead of your site.",
                "Renew it now and turn on automatic renewal so this doesn't come up again.", WHO["host"], "minutes",
                f"TLS certificate notAfter {str(cert.get('not_after', '?'))[:25]}; enable auto-renewal")
    if code == "http_redirect":
        if detail == "other_site":
            return ("Forward the plain address to your own secure site", "Someone who types your address without "
                    "https ends up on a different site.", "Point the plain address at your own https address.",
                    WHO["host"], "minutes", "301 redirect from http:// to https:// on the same domain")
        return ("Send the plain address to the secure one", "Someone who types your address without https can land "
                "on the plain version, which browsers mark 'Not secure'.", "Turn on the host's 'always use https' "
                "setting, or add a permanent forward.", WHO["host"], "minutes",
                "301 (permanent) redirect from http:// to https:// on the same domain")
    if code in ("tls10", "tls11"):
        year = "1999" if code == "tls10" else "2006"
        return ("Turn off the old lock versions", f"Your site still accepts a lock version from {year} that browsers "
                "stopped using in 2020. Nothing current needs it.", "Ask your host to allow only the 2008 and 2018 "
                "versions. It's usually one setting.", WHO["host"], "minutes",
                "Disable TLS 1.0 and TLS 1.1; allow TLS 1.2 and 1.3 only")
    if code == "tls13":
        return ("Turn on the newest lock version", "Your site doesn't offer the 2018 lock version, which is faster "
                "and leaves out older, weaker options.", "Ask your host to turn it on; most current servers and "
                "providers support it.", WHO["host"], "an hour", "Enable TLS 1.3")
    if code == "cert_key":
        return ("Get a certificate with a stronger key", "Your certificate's key is shorter than browsers and "
                "standards now expect.", "Have the certificate reissued with a stronger key at the next renewal or "
                "sooner.", WHO["host"], "an hour", f"RSA {cert.get('key_size')}-bit key; reissue with RSA 2048+ or "
                "ECDSA P-256")
    if code == "pq":
        return ("Ask about a lock for future computers", "Your site doesn't yet use the kind of lock built to stand "
                "up to future quantum computers. No known attack breaks today's locks; this one guards traffic "
                "recorded today from being opened years from now.", "Ask your host whether they offer it. Big "
                "providers are turning it on, and it is usually a setting at the host.", WHO["host"],
                "minutes, if your host offers it", f"Hybrid post-quantum key exchange {PQ_GROUP} in TLS 1.3 "
                "(OpenSSL 3.5+, or a provider that offers it)")
    if code == "hsts" and st == "warn":
        return ("Tell browsers to remember the secure address for longer", "Your site tells browsers to stick to the secure "
                "address, but only for a short time, so they soon forget.", "Raise the setting to a year.",
                WHO["host_site"], "minutes", "Strict-Transport-Security: max-age=31536000")
    if code == "hsts":
        return ("Tell browsers to always use the secure address", "Browsers aren't told to stick to your secure address, so a "
                "first visit over public Wi-Fi can be read or changed before it switches to https.",
                "Turn on your host's setting that tells browsers to always use https, or have it added as one header line.",
                WHO["host_site"], "minutes", "Strict-Transport-Security: max-age=31536000")
    if code == "nosniff":
        return ("Stop browsers guessing file types", "Browsers are allowed to guess what kind of file something is, "
                "and a wrong guess can run a file as a script.", "Have one header line added.", WHO["host_site"],
                "minutes", "X-Content-Type-Options: nosniff")
    if code == "frame":
        return ("Stop other sites showing your pages inside theirs", "Another site could show your pages inside its own and get "
                "visitors to click something on yours without knowing.", "Have one header line added.",
                WHO["host_site"], "minutes", "X-Frame-Options: SAMEORIGIN, or CSP frame-ancestors 'self' (not *)")
    if code == "csp":
        return ("Set rules for what your pages load", "Your pages don't list where they may load files from. It's a "
                "second fence: if something bad got onto a page, the list limits what it could do.",
                "Have your site person write the list and test it in report-only mode first.", WHO["site"],
                "a project", "Content-Security-Policy (start with Content-Security-Policy-Report-Only)")
    if code == "cookies":
        return ("Mark cookies secure-only", "Some cookies your site sets can also travel over the plain address, "
                "where someone on the same network could read them.", "Have the site mark every cookie "
                "secure-only.", WHO["site"], "an hour", "Set-Cookie: add the Secure attribute (names in the evidence)")
    if code == "forms":
        return ("Send your forms over the secure address", "A form on your home page sends what people type over the plain "
                "address, where it can be read on the way.", "Point the form at your https address.", WHO["site"],
                "an hour", "form action must use https:// (addresses in the evidence)")
    if code == "mixed":
        return ("Load everything over the secure address", "Your secure page pulls some files over the plain address. Browsers "
                "block some of them and may show the page as not fully secure.", "Change those links to https.",
                WHO["site"], "an hour", "Mixed content: http:// subresources on an https page (list in the evidence)")
    if code == "quiet":
        return ("Stop announcing software versions", "Your site tells every visitor the exact version of the "
                "software it runs, which makes it easier to match the site to known problems in that version.",
                "Hide the version numbers. Keeping the software updated matters more.", WHO["host"], "minutes",
                "Remove version numbers from Server / X-Powered-By / generator")
    if code == "spf":
        if state == "null":
            return ("Say this domain sends no email", "Your domain says it takes no email, but someone could still "
                    "send email that looks like it came from it.", "Add a short record that says this domain sends "
                    "no email.", who_mail, "minutes", f"SPF TXT at {dom}: v=spf1 -all")
        strict = "; if this domain truly sends no email: v=spf1 -all" if state == "none" else ""
        if detail == "error":
            return ("Fix the error in your sender list", "Your sender list has a mistake in it, and mail servers may "
                    "ignore a broken list.", "Have it checked and corrected; your email provider's help pages show "
                    "the right form.", who_mail, "minutes", "SPF record has an invalid term before its catch-all")
        if detail == "plus_all":
            return ("Fix your sender list", "Your sender list ends by allowing anyone, so anyone can send email "
                    "as you.", "Change the catch-all rule to the strict one your email provider recommends.",
                    who_mail, "minutes", "SPF catch-all +all; use ~all or -all")
        if detail == "many":
            return ("Merge your sender lists", "Your domain has more than one sender list. Mail servers treat that "
                    "as broken, so none of them counts.", "Combine them into one record.", who_mail, "minutes",
                    "Merge into one SPF TXT record")
        if st == "warn":
            return ("Finish your sender list", "Your sender list doesn't say what to do with email from anyone not "
                    "on it.", "End it with the strict rule your email provider recommends.", who_mail, "minutes",
                    "SPF should end in ~all or -all")
        if state == "none":
            return ("List who may send email as you", "Nothing lists who may send email for your domain, so someone "
                    "could send email that looks like it came from you.", "Add a sender record that lists every "
                    "service that sends email as you: your email provider, invoicing, newsletters, website forms. "
                    "If this domain truly sends no email, the strict form says so instead.", who_mail, "an hour",
                    f"SPF TXT at {dom}: v=spf1 include:<each sender> ~all{strict}")
        return ("List who may send email as you", "Nothing lists who may send email for your domain, so mail "
                "servers can't tell your real email from someone pretending to be you.", "Add the sender record "
                "your email provider gives you.", who_mail, "minutes",
                f"SPF TXT at {dom}: v=spf1 include:<your mail provider> ~all")
    if code == "dmarc":
        if state == "null" and detail == "missing":
            return ("Tell mail servers to turn away fakes", "Your domain says it takes no email, but nothing tells "
                    "mail servers to turn away email that pretends to come from it.", "Add a short policy record "
                    "that says to turn it away.", who_mail, "minutes", f"DMARC TXT at _dmarc.{dom}: v=DMARC1; p=reject")
        if detail == "partial":
            return ("Apply your email policy to all of your mail", "Your email policy is set but only on part of your "
                    "mail, so some fake email that uses your name still gets delivered.", "Remove the percentage or "
                    "testing setting so the policy covers everything.", who_mail, "minutes",
                    "DMARC pct=100 (or no pct), and no t=y")
        if st == "warn":
            return ("Move your email policy from watching to acting", "Your email policy is set to watching only, "
                    "so fake email that uses your name still gets delivered.", "Once the reports show your real "
                    "email passing, change the policy to set fakes aside.", who_mail, "minutes",
                    "DMARC p=none to p=quarantine, later p=reject")
        strict = "; if this domain truly sends no email: p=reject" if state == "none" else ""
        return ("Tell mail servers what to do with fake email", "Nothing tells mail servers what to do with email "
                "that fails your sender checks, so someone could send email that looks like it came from you and it "
                "may still be delivered.", "Add a short policy record. Start by watching the reports, then set "
                "fakes aside.", who_mail, "minutes",
                f"DMARC TXT at _dmarc.{dom}: v=DMARC1; p=none; rua=mailto:<a mailbox you read>, then p=quarantine"
                f"{strict}")
    if code == "dnssec":
        return ("Protect your domain's address records", "Your domain's records aren't signed, so a lookup can't prove the answer "
                "really came from your domain.", "Turn on signing where your domain's records are kept. Many "
                "registrars do it with one switch.", WHO["domain"], "minutes",
                "DNSSEC: sign the zone and publish the DS record at the registrar")
    if code == "caa":
        return ("Say which companies may make your certificates", "Your domain doesn't say which companies may make "
                "certificates for it. Naming them makes a wrongly issued certificate less likely.",
                "Add a record naming the company that issues yours now.", WHO["domain"], "minutes",
                "CAA record naming your current certificate authority, e.g. 0 issue \"letsencrypt.org\"")
    return (LABELS.get(code, code), "This check didn't pass.", "Ask your web person to look.", WHO["host"],
            "an hour", LABELS.get(code, code))   # pragma: no cover


FIX_TIEBREAK = ["cert_valid", "cert_expiry", "dmarc", "spf", "http_redirect", "tls10", "tls11", "hsts", "forms",
                "cookies", "mixed", "nosniff", "frame", "tls13", "cert_key", "quiet", "csp", "dnssec", "caa", "pq"]


def build_fixes(rec):
    """A fix for every failing or warning check, most points gained first. Each says the score after that fix."""
    s, earned, possible = rec["score"], rec["points_earned"], rec["points_possible"]
    out = []
    for c in rec["checks"]:
        if c["status"] not in ("fail", "warn") or c["points"] == 0:
            continue
        gain = c["points"] - c["earned"]
        title, wrong, do, who, effort, tech = fix_for(c, rec)
        out.append({"code": c["code"], "title": title, "wrong": wrong, "do": do, "who": who, "effort": effort,
                    "tech": clean(tech, 300), "gain": gain,
                    "score_after": round(100 * (earned + gain) / possible) if possible else None})
    old = [f for f in out if f["code"] in ("tls10", "tls11")]
    if len(old) == 2:                       # one setting turns off both old versions: one fix, both gains
        gain = old[0]["gain"] + old[1]["gain"]
        old[0].update(code="tls10", gain=gain,
                      wrong="Your site still accepts lock versions from 1999 and 2006 that browsers stopped using in "
                            "2020. Nothing current needs them.",
                      score_after=round(100 * (earned + gain) / possible) if possible else None)
        out.remove(old[1])
    out.sort(key=lambda f: (-f["gain"], FIX_TIEBREAK.index(f["code"]) if f["code"] in FIX_TIEBREAK else 99))
    return out

# ---------------------------------------------------------------- one domain, start to finish


def base_record(host, name, checks, facts, site_ev, looked_at):
    s, earned, possible = score(checks)
    rec = {"tool": "security_scout", "score_version": SCORE_VERSION, "domain": host, "mail_domain": mail_domain(host),
           "name": clean(name, 80) or host, "checked_at": now_utc(),
           "run_at": dt.datetime.now(dt.timezone.utc).isoformat(),      # microseconds: orders two runs a second apart
           "score": s, "band": band(s), "points_earned": earned, "points_possible": possible,
           "checks": sorted(checks, key=lambda c: ORDER.index(c["code"])), "facts": facts,
           "site_evidence": site_ev, "untrusted_note": UNTRUSTED_NOTE, "looked_at": looked_at}
    rec["fixes"] = build_fixes(rec)
    return rec


def check_domain(raw, name=None, budget=None, dns=None):
    """The full record for one domain, or Refused."""
    host, note = validate_host(raw)
    dns = dns or DNS()
    budget = budget or Budget()
    facts, site_ev = {"input_note": note}, {}
    t0 = now_utc()
    checks = check_web(host, dns, budget, facts, site_ev)   # Refused here (a private address) stops the whole domain
    more, state = check_email_and_domain(mail_domain(host), dns)
    facts["mx_state"] = state
    rec = base_record(host, name, checks + more, facts, site_ev,
                      {"connections_to_site": budget.used, "connection_log": budget.log, "dns": dns.provider_line(),
                       "user_agent": UA, "never": "no port scans, no guessed paths, no logins, no form posts"})
    rec["started_at"] = t0
    return rec


def placeholder_record(host, name, why, source):
    """A record where nothing could be judged (timed out, crashed): every check unknown, no score, no fixes."""
    checks = [check(c, "unknown", why, source) for c in ORDER]
    return base_record(host, name, checks, {"mx_state": "unknown"}, {},
                       {"connections_to_site": None, "dns": None, "user_agent": UA,
                        "never": "no port scans, no guessed paths, no logins, no form posts"})


def check_domain_safe(host, name=None, budget=None, dns=None):
    """check_domain with a failure boundary: anything but a refusal becomes a placeholder record, never a crash."""
    try:
        return check_domain(host, name, budget, dns)
    except Refused:
        raise
    except Exception as e:
        return placeholder_record(host, name, f"the check stopped on an error ({clean(type(e).__name__, 40)})",
                                  "error")

# ---------------------------------------------------------------- one child process per domain


def set_limits():
    """The worker's own ceilings: memory where the platform enforces it, and CPU time."""
    out = {}
    try:
        import resource
    except ImportError:                             # pragma: no cover
        return {"memory": "not available on this platform", "cpu": "not available"}
    for nm in ("RLIMIT_AS", "RLIMIT_DATA"):
        r = getattr(resource, nm, None)
        if r is None:
            continue
        try:
            resource.setrlimit(r, (MEMORY_LIMIT, MEMORY_LIMIT))
            out["memory"] = f"{nm} {MEMORY_LIMIT // 2 ** 20} MB"
            break
        except (ValueError, OSError):
            continue
    out.setdefault("memory", "not available on this platform (it refuses the limit); the kill at the deadline "
                             "still applies")
    try:
        resource.setrlimit(resource.RLIMIT_CPU, (DOMAIN_DEADLINE, DOMAIN_DEADLINE + 5))
        out["cpu"] = f"{DOMAIN_DEADLINE} s"
    except (ValueError, OSError):
        out["cpu"] = "not available"
    return out


def worker_main(host, name):
    """Checks one domain and prints one JSON line. Never writes files."""
    limits = set_limits()
    try:
        rec = check_domain_safe(host, name)
        rec["limits"] = limits
        print(json.dumps({"record": rec}, ensure_ascii=True))
    except Refused as e:
        print(json.dumps({"refused": str(e)}, ensure_ascii=True))
    return 0


def _worker_entry():
    """One JSON object on stdin, {"host", "name", "own"}. Its own alarm ends it a little after the deadline the OS keeps."""
    signal.alarm(DOMAIN_DEADLINE + 10)
    try:
        msg = json.loads(sys.stdin.read(10_000))
        set_own(msg.get("own") if isinstance(msg, dict) else None)
        host = validate_host(msg.get("host") if isinstance(msg, dict) else "")[0]
    except (ValueError, Refused) as e:
        print(json.dumps({"refused": str(e) if isinstance(e, Refused) else "the worker got no readable request"}))
        return 0
    name = msg.get("name")
    return worker_main(host, name if isinstance(name, str) else None)


if __name__ == "__main__":
    sys.exit(_worker_entry())
