#!/usr/bin/env python3
"""Tests for the Security Check's checker (server/security-check/checker.py). No network: DNS-over-HTTPS, the site's
pages, the TLS probes and the openssl binary are all fakes, and the real socket opener is replaced with one that fails
the test if anything tries to dial out. test/security-check.test.ts runs this file.

  python3 -I -B test/security-check/test_checker.py
"""
import contextlib
import datetime as dt
import io
import json
import re
import sys
import tempfile
import unittest
import urllib.parse
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "server" / "security-check"))
import checker as ss  # noqa: E402

ALERT_LINE = "40D7A1F301000000:error:0A000410:SSL routines:ssl3_read_bytes:ssl/tls alert handshake failure:ssl/record/rec_layer_s3.c:918:SSL alert number 40"
HOSTILE = "<script>alert(1)</script>\x1b[31m\x07‮"
CTRL = re.compile("[\x00-\x08\x0b-\x1f\x7f‪-‮⁦-⁩]")

# ---------------------------------------------------------------- a tiny DER writer for certificate keys


def tlv(tag, body):
    n = len(body)
    ln = bytes([n]) if n < 128 else bytes([0x80 | len(n.to_bytes((n.bit_length() + 7) // 8, "big"))]) + \
        n.to_bytes((n.bit_length() + 7) // 8, "big")
    return bytes([tag]) + ln + body


def seq(*xs):
    return tlv(0x30, b"".join(xs))


def integer(n):
    b = n.to_bytes(n.bit_length() // 8 + 1, "big")
    return tlv(0x02, b)


def oid(dotted):
    p = [int(x) for x in dotted.split(".")]
    out = bytes([p[0] * 40 + p[1]])
    for v in p[2:]:
        chunk = [v & 0x7F]
        v >>= 7
        while v:
            chunk.append(0x80 | (v & 0x7F))
            v >>= 7
        out += bytes(reversed(chunk))
    return tlv(0x06, out)


def fake_cert(spki):
    tbs = seq(tlv(0xA0, integer(2)), integer(12345), seq(oid("1.2.840.113549.1.1.11")), seq(), seq(), seq(), spki)
    return seq(tbs, seq(oid("1.2.840.113549.1.1.11")), tlv(0x03, b"\x00sig"))


def rsa_der(bits):
    return fake_cert(seq(seq(oid("1.2.840.113549.1.1.1"), tlv(0x05, b"")),
                         tlv(0x03, b"\x00" + seq(integer((1 << (bits - 1)) | 1), integer(65537)))))


def ec_der():
    return fake_cert(seq(seq(oid("1.2.840.10045.2.1"), oid("1.2.840.10045.3.1.7")), tlv(0x03, b"\x00\x04" + b"\x01" * 64)))

# ---------------------------------------------------------------- the fake internet


def cert_time(days):
    t = dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=days)
    return t.strftime("%b %d %H:%M:%S %Y GMT")


class FakeNet:
    """DNS zone + pages + TLS facts. Records every page request with the address it was pinned to."""

    def __init__(self, zone, pages, days_left=80, ad=True, block_cloudflare=False, tls_version="TLSv1.3",
                 old_tls="refused", pq_out="Negotiated TLS1.3 group: X25519MLKEM768\n", der=None):
        self.zone, self.pages, self.ad, self.block_cf = zone, pages, ad, block_cloudflare
        self.days_left, self.tls_version, self.old_tls, self.pq_out = days_left, tls_version, old_tls, pq_out
        self.der = der or ec_der()
        self.calls, self.doh, self.argv = [], [], []
        self.bad_cert_hosts, self.handshakes = set(), []

    def doh_get(self, url, timeout=None):
        self.doh.append(url)
        if self.block_cf and "cloudflare" in url:
            raise OSError("blocked by the Pi-hole")
        q = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
        name, t = q["name"][0], q["type"][0]
        recs = self.zone.get((name, t))
        known = any(k[0] == name for k in self.zone)
        status, ad = (0 if (recs is not None or known) else 3), self.ad
        if isinstance(recs, dict):                                  # {"status": 3, "ad": True, "records": [...]}
            status, ad, recs = recs.get("status", 0), recs.get("ad", self.ad), recs.get("records", [])
        return json.dumps({"Status": status, "AD": ad,
                           "Answer": [{"name": name, "type": ss.RTYPE[t], "data": d} for d in recs or []]}).encode()

    def tls(self, host):
        return {"version": self.tls_version, "cipher": "TLS_AES_128_GCM_SHA256", "der": self.der,
                "cert": {"notAfter": cert_time(self.days_left), "notBefore": cert_time(self.days_left - 90),
                         "subjectAltName": (("DNS", host),), "issuer": ((("organizationName", "Test CA"),),)}}

    def http_get(self, scheme, host, ip, target, max_bytes=ss.MAX_BODY, timeout=None):
        self.calls.append((scheme, host, ip, target))
        url = f"{scheme}://{host}{target}"
        spec = self.pages.get((scheme, host, target))
        tls = self.tls(host) if scheme == "https" else None
        if scheme == "https" and host in self.bad_cert_hosts:
            return ss.Resp(url, error="cert: 62 Hostname mismatch")
        if spec is None:
            return ss.Resp(url, 404, [("Content-Type", "text/plain")], b"", tls)
        if isinstance(spec, str):                                   # an error such as "cert: 10 certificate has expired"
            return ss.Resp(url, error=spec)
        if spec[0] == "tls-then-error":                             # the handshake worked, then the read failed
            return ss.Resp(url, error=spec[1], tls=tls)
        status, headers, body = spec[:3]
        r = ss.Resp(url, status, headers, body.encode() if isinstance(body, str) else body, tls)
        for k, v in (spec[3] if len(spec) > 3 else {}).items():
            setattr(r, k, v)
        return r

    def handshake(self, host, ip, timeout=None):
        self.handshakes.append(host)
        return (None, "cert: 62 Hostname mismatch") if host in self.bad_cert_hosts else (self.tls(host), None)

    def probe(self, host, ip, version, timeout=None):
        return self.old_tls

    def run_openssl(self, argv, timeout=None, max_bytes=None):
        self.argv.append(argv)
        return (0 if "Negotiated TLS1.3 group" in self.pq_out else 1), self.pq_out

    @contextlib.contextmanager
    def on(self):
        def no_dial(*a, **k):
            raise AssertionError(f"a real connection was attempted: {a}")
        with mock.patch.multiple(ss, create=True, doh_get=self.doh_get, http_get=self.http_get, tls_version_probe=self.probe,
                                 run_openssl=self.run_openssl, find_openssl=lambda: ("/fake/openssl", "OpenSSL 3.6.0"),
                                 unverified_der=lambda host, ip, timeout=None: self.der, open_tcp=no_dial,
                                 decode_der=lambda der: self.tls("example.com")["cert"],
                                 system_addresses=no_dial, can_offer=lambda v: True,
                                 tls_handshake=self.handshake):
            yield self


GOOD_HEADERS = [("Content-Type", "text/html; charset=utf-8"), ("Strict-Transport-Security", "max-age=31536000"),
                ("X-Content-Type-Options", "nosniff"), ("X-Frame-Options", "DENY"),
                ("Content-Security-Policy", "default-src 'self'"), ("Server", "nginx"),
                ("Set-Cookie", "sid=1; Secure; HttpOnly")]


def good_zone(name="example.com", ip="93.184.216.34"):
    return {(name, "A"): [ip], (name, "AAAA"): [], (name, "MX"): [f"10 mail.{name}."],
            (name, "TXT"): ['"v=spf1 include:_spf.example.net -all"'],
            (f"_dmarc.{name}", "TXT"): ['"v=DMARC1; p=reject"'], (name, "SOA"): ["ns1. host. 1 2 3 4 5"],
            (name, "CAA"): ['0 issue "letsencrypt.org"']}


def good_pages(name="example.com", headers=None, body="<html><head><title>Home</title></head><body>hi</body></html>"):
    return {("https", name, "/robots.txt"): (200, [("Content-Type", "text/plain")], "User-agent: *\nDisallow: /x\n"),
            ("https", name, "/"): (200, headers or GOOD_HEADERS, body),
            ("http", name, "/"): (301, [("Location", f"https://{name}/")], "")}


def run(net, domain="example.com", **kw):
    with net.on():
        return ss.check_domain(domain, budget=ss.Budget(pause=0), **kw)


def by_code(rec):
    return {c["code"]: c for c in rec["checks"]}

# ---------------------------------------------------------------- names and addresses


class Names(unittest.TestCase):
    BAD = ["localhost", "127.0.0.1", "10.0.0.5", "100.101.1.1", "[::1]", "::1", "a.com/path", "user@a.com",
           "a.com:22", "a .com", "a.com\nb.com", "a.com\n", "a.com;rm -rf /", "a`id`.com", "$(id).com", "a.com'",
           "x" * 300, ("a" * 60 + ".") * 5 + "com", "https://user@a.com/", "https://a.com:8443/", "http://[::1]/",
           "ftp://a.com", "printer.local", "nas.internal", "a..com", "-a.com", "a-.com", "a.com\x1b[31m",
           "a.com‮", "", "   ", "a_b.com", "2130706433", "0x7f.1", "example.123", "a.b.c.d.e.f.home.arpa"]

    def test_bad_names_are_refused(self):
        for raw in self.BAD:
            with self.subTest(raw=raw):
                with self.assertRaises(ss.Refused):
                    ss.validate_host(raw)

    def test_good_names_are_normalised(self):
        self.assertEqual(ss.validate_host("Example.COM"), ("example.com", None))
        self.assertEqual(ss.validate_host("example.com."), ("example.com", None))
        self.assertEqual(ss.validate_host("  harborstreet.net "), ("harborstreet.net", None))
        host, note = ss.validate_host("https://www.Example.com/some/path?x=1#top")
        self.assertEqual(host, "www.example.com")
        self.assertIn("name", note)
        self.assertEqual(ss.validate_host("http://example.com/")[0], "example.com")
        self.assertEqual(ss.validate_host("bücher.de")[0], "xn--bcher-kva.de")

    def test_refusal_messages_are_plain_and_clean(self):
        try:
            ss.validate_host("a.com\x1b[2J")
        except ss.Refused as e:
            self.assertFalse(CTRL.search(str(e)))

    def test_public_addresses_only(self):
        for ip in ("8.8.8.8", "93.184.216.34", "2606:4700:10::6814:179a"):
            self.assertTrue(ss.public_ip(ip), ip)
        for ip in ("10.0.0.5", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.10", "100.64.0.1",
                   "100.101.1.1", "100.127.255.254", "224.0.0.1", "240.0.0.1", "0.0.0.0", "255.255.255.255",
                   "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "::ffff:127.0.0.1",
                   "::ffff:8.8.8.8", "2002:7f00:1::1", "2001:0:4136:e378::1", "64:ff9b::a00:1", "fe80::1%en0",
                   "not an ip", "", "1.2.3"):
            self.assertFalse(ss.public_ip(ip), ip)

    def test_the_owners_own_ipv6_network_is_not_public(self):
        self.addCleanup(ss.set_own, None)
        printer, elsewhere = "2606:4700:10:7::20", "2606:4700:10:8::20"
        self.assertTrue(ss.public_ip(printer))
        ss.set_own(["fe80::1%en0", "192.168.50.4", "2606:4700:10:7::5", "not one", None])
        self.assertFalse(ss.public_ip(printer))
        self.assertFalse(ss.public_ip("2606:4700:10:7::5"))
        self.assertTrue(ss.public_ip(elsewhere))
        self.assertTrue(ss.public_ip("8.8.8.8"))
        ss.set_own("nonsense")
        self.assertEqual(ss.OWN_NETS, [])

    def test_a_public_name_pointing_to_a_private_address_is_refused(self):
        zone = good_zone("sneaky.example.com", "10.0.0.5")
        net = FakeNet(zone, good_pages("sneaky.example.com"))
        with self.assertRaises(ss.Refused) as cm:
            run(net, "sneaky.example.com")
        self.assertIn("isn't public", str(cm.exception))
        self.assertEqual(net.calls, [])                                     # nothing was fetched

    def test_one_private_address_among_public_ones_is_enough_to_refuse(self):
        zone = good_zone("mixed.example.com")
        zone[("mixed.example.com", "AAAA")] = ["fd00::5"]
        net = FakeNet(zone, good_pages("mixed.example.com"))
        with self.assertRaises(ss.Refused):
            run(net, "mixed.example.com")
        self.assertEqual(net.calls, [])

    def test_tailscale_cgnat_address_is_refused(self):
        net = FakeNet(good_zone("ts.example.com", "100.101.1.1"), good_pages("ts.example.com"))
        with self.assertRaises(ss.Refused):
            run(net, "ts.example.com")

    def test_the_tcp_opener_itself_refuses_private_addresses(self):
        with self.assertRaises(ss.Refused):
            ss.open_tcp("127.0.0.1", 443, 1)

    def test_openssl_argv_only_from_checked_values(self):
        argv = ss.pq_argv("/x/openssl", "example.com", "93.184.216.34")
        self.assertEqual(argv[:4], ["/x/openssl", "s_client", "-connect", "93.184.216.34:443"])
        self.assertIn("X25519MLKEM768", argv)
        self.assertEqual(ss.pq_argv("/x/openssl", "example.com", "2606:4700::1")[3], "[2606:4700::1]:443")
        for host, ip in (("-proxy evil", "93.184.216.34"), ("example.com;id", "93.184.216.34"),
                         ("example.com", "127.0.0.1"), ("example.com", "10.0.0.1")):
            with self.assertRaises(ss.Refused):
                ss.pq_argv("/x/openssl", host, ip)

# ---------------------------------------------------------------- redirects


class Redirects(unittest.TestCase):
    def test_redirect_to_a_private_address_is_not_followed(self):
        zone = good_zone("shop.example.com")
        zone[("evil.example.net", "A")] = ["10.0.0.5"]
        pages = {("https", "shop.example.com", "/"): (302, [("Location", "https://evil.example.net/admin")], "")}
        net = FakeNet(zone, pages)
        with net.on():
            r, hops, stop = ss.follow("https://shop.example.com/", ss.DNS(), ss.Budget(pause=0))
        self.assertIsNone(r)
        self.assertIn("isn't public", stop)
        self.assertEqual([c[1] for c in net.calls], ["shop.example.com"])   # never connected to evil.example.net

    def test_redirect_to_an_ip_literal_or_odd_scheme_or_port_is_not_followed(self):
        for loc in ("http://169.254.169.254/latest/meta-data/", "http://127.0.0.1/", "file:///etc/passwd",
                    "https://example.org:8443/", "https://user:pw@example.org/", "gopher://example.org/"):
            zone = good_zone("shop.example.com")
            zone[("example.org", "A")] = ["93.184.216.35"]
            net = FakeNet(zone, {("https", "shop.example.com", "/"): (301, [("Location", loc)], "")})
            with net.on():
                r, hops, stop = ss.follow("https://shop.example.com/", ss.DNS(), ss.Budget(pause=0))
            self.assertIsNone(r, loc)
            self.assertEqual(len(net.calls), 1, loc)

    def test_redirect_loop_stops_at_five_hops(self):
        zone = good_zone("loop.example.com")
        pages = {("https", "loop.example.com", f"/{i}"): (302, [("Location", f"/{i + 1}")], "") for i in range(20)}
        net = FakeNet(zone, pages)
        with net.on():
            r, hops, stop = ss.follow("https://loop.example.com/0", ss.DNS(), ss.Budget(pause=0))
        self.assertIsNone(r)
        self.assertEqual(len(net.calls), ss.MAX_HOPS + 1)
        self.assertIn("forwards", stop)

    def test_full_run_with_a_private_redirect_keeps_the_dns_checks(self):
        zone = good_zone()
        zone[("evil.example.net", "A")] = ["192.168.1.1"]
        pages = good_pages()
        pages[("https", "example.com", "/")] = (301, [("Location", "https://evil.example.net/")], "")
        net = FakeNet(zone, pages)
        rec = run(net)
        c = by_code(rec)
        self.assertEqual(c["nosniff"]["status"], "unknown")
        self.assertEqual(c["dmarc"]["status"], "pass")
        self.assertNotIn("evil.example.net", [x[1] for x in net.calls])

    def test_connection_budget_is_never_exceeded(self):
        net = FakeNet(good_zone(), good_pages())
        with net.on():
            rec = ss.check_domain("example.com", budget=ss.Budget(cap=2, pause=0))
        self.assertLessEqual(len(net.calls) + len(net.argv), 2)
        self.assertEqual(rec["looked_at"]["connections_to_site"], 2)
        self.assertTrue(any(c["status"] == "unknown" for c in rec["checks"]))

    def test_robots_no_means_the_home_page_is_not_fetched(self):
        pages = good_pages()
        pages[("https", "example.com", "/robots.txt")] = (200, [], f"User-agent: {ss.UA_TOKEN}\nDisallow: /\n")
        net = FakeNet(good_zone(), pages)
        rec = run(net)
        self.assertNotIn(("https", "example.com", "/"), [(a, b, d) for a, b, _, d in net.calls])
        self.assertEqual(by_code(rec)["frame"]["status"], "unknown")
        self.assertEqual(by_code(rec)["cert_valid"]["status"], "pass")     # the handshake still counts

    def test_robots_that_drops_the_connection_does_not_mean_https_is_broken(self):
        pages = good_pages()
        pages[("https", "example.com", "/robots.txt")] = "conn: ConnectionResetError"
        rec = run(FakeNet(good_zone(), pages))
        c = by_code(rec)
        # https works (the handshake says so), but robots.txt was never read: no home page, so hsts is not checked
        self.assertEqual((c["cert_valid"]["status"], c["hsts"]["status"]), ("pass", "unknown"))
        self.assertLessEqual(rec["looked_at"]["connections_to_site"], ss.MAX_CONN)

    def test_every_request_is_pinned_to_a_vetted_address(self):
        net = FakeNet(good_zone(), good_pages())
        run(net)
        self.assertTrue(net.calls)
        self.assertTrue(all(ip == "93.184.216.34" for _, _, ip, _ in net.calls))

# ---------------------------------------------------------------- DNS


class Dns(unittest.TestCase):
    def test_falls_back_to_google_when_cloudflare_is_blocked(self):
        net = FakeNet(good_zone(), good_pages(), block_cloudflare=True)
        rec = run(net)
        self.assertIn("dns.google", rec["looked_at"]["dns"])
        self.assertIn("cloudflare-dns.com could not be reached", rec["looked_at"]["dns"])
        self.assertEqual(by_code(rec)["spf"]["status"], "pass")

    def test_only_the_name_is_sent(self):
        net = FakeNet(good_zone(), good_pages())
        run(net)
        for url in net.doh:
            q = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
            self.assertEqual(set(q), {"name", "type"})

    def test_txt_pieces_are_joined(self):
        self.assertEqual(ss.txt_join('"v=spf1 include:a.example " "-all"'), "v=spf1 include:a.example -all")
        self.assertEqual(ss.txt_join("v=spf1 -all"), "v=spf1 -all")

    def test_spf(self):
        self.assertEqual(ss.parse_spf([])[0], "fail")
        self.assertEqual(ss.parse_spf(["google-site-verification=x"])[0], "fail")
        st, fact, _, _ = ss.parse_spf(["v=spf1 -all", "v=spf1 include:x ~all"])
        self.assertEqual(st, "fail")
        self.assertIn("2 SPF records", fact)
        self.assertEqual(ss.parse_spf(["v=spf1 +all"])[0], "fail")
        self.assertEqual(ss.parse_spf(["v=spf1 a mx all"])[0], "fail")
        self.assertEqual(ss.parse_spf(["v=spf1 include:_spf.google.com ~all"])[0], "pass")
        self.assertEqual(ss.parse_spf(["V=SPF1 mx -ALL"])[0], "pass")
        self.assertEqual(ss.parse_spf(["v=spf1 mx ?all"])[0], "warn")
        self.assertEqual(ss.parse_spf(["v=spf1 mx"])[0], "warn")
        self.assertEqual(ss.parse_spf(["v=spf1 redirect=_spf.example.net"])[0], "redirect")
        self.assertEqual(ss.parse_spf(["v=spf10 -all"])[0], "fail")      # not an SPF record at all

    def test_dmarc(self):
        self.assertEqual(ss.parse_dmarc([])[0], "fail")
        self.assertEqual(ss.parse_dmarc(["v=DMARC1; p=reject", "v=DMARC1; p=none"])[0], "fail")
        st, fact, pol, _ = ss.parse_dmarc(["v=DMARC1; p=none; rua=mailto:d@example.com"])
        self.assertEqual((st, pol), ("warn", "none"))
        self.assertIn("watching only", fact)
        self.assertEqual(ss.parse_dmarc(["v=DMARC1; p=reject"])[:3:2], ("pass", "reject"))
        self.assertEqual(ss.parse_dmarc(["v=DMARC1; p=reject; sp=none"], inherited=True)[0], "warn")
        self.assertEqual(ss.parse_dmarc(["v=DMARC1;p=quarantine;pct=50"])[0], "warn")
        self.assertIn("only on part of your mail", ss.parse_dmarc(["v=DMARC1;p=quarantine;pct=50"])[1])
        self.assertEqual(ss.parse_dmarc(["v=DMARC1; rua=mailto:x@example.com"])[0], "fail")
        self.assertEqual(ss.parse_dmarc(["v=DMARC1; p=bogus"])[0], "fail")

    def test_no_mx_still_checks_spf_and_dmarc_and_says_so(self):
        zone = good_zone()
        zone[("example.com", "MX")] = ["0 ."]
        zone.pop(("example.com", "TXT"))
        zone.pop(("_dmarc.example.com", "TXT"))
        rec = run(FakeNet(zone, good_pages()))
        c = by_code(rec)
        self.assertIn("takes no email", c["mx"]["fact"])
        self.assertEqual((c["spf"]["status"], c["dmarc"]["status"]), ("fail", "fail"))
        fixes = {f["code"]: f for f in rec["fixes"]}
        self.assertIn("v=spf1 -all", fixes["spf"]["tech"])
        self.assertIn("p=reject", fixes["dmarc"]["tech"])
        self.assertIn("could still send email that looks like it came from it", fixes["spf"]["wrong"])
        self.assertEqual(rec["facts"]["mx_state"], "null")
        self.assertEqual(fixes["spf"]["who"], "where you bought the domain")

    def test_caa_both_answer_forms(self):
        self.assertEqual(ss.parse_caa('0 issue "letsencrypt.org"'), ("issue", "letsencrypt.org"))
        hexform = "\\# 19 00 05 69 73 73 75 65 6c 65 74 73 65 6e 63 72 79 70 74"
        self.assertEqual(ss.parse_caa(hexform)[0], "issue")
        self.assertEqual(ss.parse_caa("\\# zz"), (None, None))

# ---------------------------------------------------------------- TLS bits


def server_hello(version_hex, ext=b"", sid=b"", tail=b"", ext_len=None):
    """A well-formed ServerHello record (version, random, session id, cipher suite, null compression, extensions)."""
    body = bytes.fromhex(version_hex) + b"\x11" * 32 + bytes([len(sid)]) + sid + b"\x00\x2f" + b"\x00"
    if ext or ext_len is not None:
        body += (len(ext) if ext_len is None else ext_len).to_bytes(2, "big") + ext
    hs = b"\x02" + len(body).to_bytes(3, "big") + body + tail
    return bytes.fromhex("160301") + len(hs).to_bytes(2, "big") + hs


class Tls(unittest.TestCase):
    def test_server_hello_reading(self):
        alert = bytes.fromhex("15030100020246")
        self.assertEqual(ss.read_server_hello(alert, "TLSv1"), "refused")
        self.assertEqual(ss.read_server_hello(server_hello("0301"), "TLSv1"), "accepted")
        self.assertEqual(ss.read_server_hello(server_hello("0303"), "TLSv1"), "refused")
        self.assertEqual(ss.read_server_hello(b"", "TLSv1.1"), "unknown")          # silence is not a refusal

    def test_cert_key_reader(self):
        self.assertEqual(ss.cert_key(rsa_der(2048)), ("RSA", 2048))
        self.assertEqual(ss.cert_key(rsa_der(1024)), ("RSA", 1024))
        self.assertEqual(ss.cert_key(ec_der()), ("EC", "P-256"))
        for junk in (b"", b"\x30", b"\x30\x84\xff\xff\xff\xff", b"\x30\x03\x02\x01", rsa_der(2048)[:40], b"\xff" * 50):
            self.assertIsNone(ss.cert_key(junk))

    def test_weak_key_and_old_versions_fail(self):
        rec = run(FakeNet(good_zone(), good_pages(), der=rsa_der(1024), old_tls="accepted", tls_version="TLSv1.2"))
        c = by_code(rec)
        self.assertEqual((c["cert_key"]["status"], c["tls10"]["status"], c["tls11"]["status"], c["tls13"]["status"]),
                         ("fail", "fail", "fail", "warn"))
        tls_fixes = [f for f in rec["fixes"] if f["code"] in ("tls10", "tls11")]
        self.assertEqual(len(tls_fixes), 1)                                   # one setting, one fix
        self.assertEqual(tls_fixes[0]["gain"], 11)

    def test_post_quantum_results_and_wording(self):
        self.assertEqual(ss.read_pq(0, "Negotiated TLS1.3 group: X25519MLKEM768")[0], "pass")
        self.assertEqual(ss.read_pq(1, ALERT_LINE)[0], "fail")
        self.assertEqual(ss.read_pq(0, ALERT_LINE)[0], "unknown")                   # an alert line, but exit 0
        self.assertEqual(ss.read_pq(None, "timeout")[0], "unknown")
        self.assertEqual(ss.read_pq(1, "connect:errno=61")[0], "unknown")
        rec = run(FakeNet(good_zone(), good_pages(), pq_out=ALERT_LINE + "\n"))
        pq = next(f for f in rec["fixes"] if f["code"] == "pq")
        self.assertIn("No known attack breaks today's locks", pq["wrong"])
        self.assertIn("usually a setting at the host", pq["do"])
        for word in ("broken", "hacker", "vulnerab", "critical", "breach"):
            self.assertNotIn(word, (pq["title"] + pq["wrong"] + pq["do"]).lower())
        self.assertEqual(pq["gain"], 2)

    def test_old_openssl_means_post_quantum_not_checked(self):
        net = FakeNet(good_zone(), good_pages())
        with net.on(), mock.patch.object(ss, "find_openssl", lambda: (None, "LibreSSL 3.3.6")):
            rec = ss.check_domain("example.com", budget=ss.Budget(pause=0))
        self.assertEqual(by_code(rec)["pq"]["status"], "unknown")
        self.assertIn("3.5", by_code(rec)["pq"]["fact"])
        self.assertEqual(net.argv, [])

    def test_expired_and_expiring_certificates(self):
        pages = good_pages()
        pages[("https", "example.com", "/robots.txt")] = "cert: 10 certificate has expired"
        rec = run(FakeNet(good_zone(), pages, days_left=-3))
        c = by_code(rec)
        self.assertEqual((c["cert_valid"]["status"], c["cert_expiry"]["status"]), ("fail", "fail"))
        self.assertEqual(rec["fixes"][0]["title"], "Renew your security certificate")
        self.assertEqual(by_code(run(FakeNet(good_zone(), good_pages(), days_left=15)))["cert_expiry"]["status"],
                         "warn")
        self.assertEqual(by_code(run(FakeNet(good_zone(), good_pages(), days_left=5)))["cert_expiry"]["status"],
                         "fail")

# ---------------------------------------------------------------- score, fixes, diff


def rec_from(statuses, domain="example.com"):
    checks = [ss.check(code, statuses.get(code, "pass"), "fact", "test") for code in ss.ORDER]
    s, e, p = ss.score(checks)
    rec = {"domain": domain, "name": domain, "check_date": "2026-11-30", "checked_at": "2026-11-30T12:00:00+00:00",
           "run_at": "2026-11-30T12:00:00.000001+00:00",
           "score": s, "band": ss.band(s), "points_earned": e, "points_possible": p, "checks": checks,
           "facts": {"mx_state": "listed", "certificate": {"days_left": 6, "not_after": "2026-12-06T00:00:00+00:00",
                                                       "issuer": "Test CA"}},
           "looked_at": {"dns": "answered by test", "connections_to_site": 6}}
    rec["fixes"] = ss.build_fixes(rec)
    return rec


class Scoring(unittest.TestCase):
    def test_points_add_to_100_and_unknown_drops_out(self):
        self.assertEqual(sum(ss.PTS.values()), 100)
        self.assertEqual(rec_from({})["score"], 100)
        r = rec_from({"pq": "unknown", "tls10": "unknown"})
        self.assertEqual((r["score"], r["points_possible"]), (100, 92))
        r = rec_from({"cert_valid": "fail", "hsts": "unknown"})
        self.assertEqual(r["points_possible"], 94)
        self.assertEqual(r["score"], round(100 * 79 / 94))
        all_unknown = rec_from({c: "unknown" for c in ss.ORDER})
        self.assertIsNone(all_unknown["score"])

    def test_warn_earns_its_share(self):
        r = rec_from({"dmarc": "warn", "csp": "warn"})
        c = by_code(r)
        self.assertEqual((c["dmarc"]["earned"], c["csp"]["earned"]), (5, 0))
        self.assertEqual(r["score"], 93)

    def test_heaviest_risks_weigh_most(self):
        heavy = min(ss.PTS[c] for c in ("cert_valid", "http_redirect", "dmarc", "spf", "tls10"))
        light = max(ss.PTS[c] for c in ("csp", "dnssec", "caa", "pq"))
        self.assertGreater(heavy, light)

    def test_fixes_are_ordered_by_points_gained(self):
        r = rec_from({"dmarc": "fail", "csp": "warn", "hsts": "fail", "tls10": "fail", "tls11": "fail",
                      "caa": "fail", "pq": "unknown"})
        self.assertEqual([f["code"] for f in r["fixes"]], ["tls10", "dmarc", "hsts", "csp", "caa"])
        self.assertEqual([f["gain"] for f in r["fixes"]], [11, 10, 6, 2, 2])
        after = r["fixes"][1]["score_after"]
        self.assertEqual(after, round(100 * (r["points_earned"] + 10) / r["points_possible"]))
        for f in r["fixes"]:
            self.assertTrue(f["who"] and f["effort"] and f["tech"] and f["wrong"] and f["do"])
            self.assertIn(f["effort"].split(",")[0], ("minutes", "an hour", "a project"))

    def test_owner_wording_has_no_scare_words(self):
        r = rec_from({c: "fail" for c in ss.ORDER if c != "mx"})
        for f in r["fixes"]:
            text = " ".join((f["title"], f["wrong"], f["do"], f["who"], f["effort"])).lower()
            for word in ("hacker", "vulnerab", "critical", "breach", "!", "——"):
                self.assertNotIn(word, text, f["code"])


# ---------------------------------------------------------------- hostile site content


class Hostile(unittest.TestCase):
    def hostile_record(self):
        headers = [("Content-Type", "text/html"), ("Server", "Apache/2.4.41 " + HOSTILE),
                   ("X-Powered-By", "PHP/7.4.3\x1b]0;owned\x07"),
                   ("Set-Cookie", "<script>evil()</script>\x1b[2J=1; Path=/"),
                   ("Set-Cookie", "ok=1; Secure"),
                   ("Strict-Transport-Security", "max-age=60; " + HOSTILE)]
        body = (f"<html><head><title>Shop {HOSTILE} &lt;b&gt;</title>"
                f"<meta name=generator content='WordPress 6.4.2 {HOSTILE}'></head><body>"
                "<form action='http://example.com/login?<script>'><input name=user></form>"
                "<script src='http://cdn.example.net/x.js?\"><script>alert(2)</script>'></script></body></html>")
        zone = good_zone()
        zone[("example.com", "TXT")] = ['"v=spf1 +all <script>alert(3)</script>"']
        rec = run(FakeNet(zone, good_pages(headers=headers, body=body)), name="<b>Evil & Co</b>\x1b[31m")
        return rec

    def test_stored_record_has_no_control_characters(self):
        rec = self.hostile_record()
        blob = json.dumps(rec, ensure_ascii=False)
        self.assertFalse(CTRL.search(blob.replace("\\n", "")))
        self.assertNotIn("\x1b", json.dumps(rec))
        c = by_code(rec)
        self.assertEqual(c["quiet"]["status"], "warn")
        self.assertEqual(c["cookies"]["status"], "fail")
        self.assertEqual(c["forms"]["status"], "fail")
        self.assertEqual(c["mixed"]["status"], "fail")
        self.assertEqual(c["hsts"]["status"], "warn")
        self.assertEqual(c["spf"]["status"], "fail")


    def test_clean(self):
        self.assertEqual(ss.clean("a\x1b[31mb\nc‮d"), "a [31mb c d")
        self.assertEqual(len(ss.clean("x" * 500, 50)), 50)
        self.assertIsNone(ss.clean(None))


# ================================================================ security review round 1 (2026-11-30)

import os  # noqa: E402
import shutil  # noqa: E402
import socket  # noqa: E402
import subprocess  # noqa: E402
import threading  # noqa: E402
import time  # noqa: E402

OPENSSL = "/opt/homebrew/bin/openssl" if Path("/opt/homebrew/bin/openssl").exists() else shutil.which("openssl")


class LocalServer:
    """A real server on 127.0.0.1 that misbehaves on purpose: silent (accepts, says nothing), drip (headers, then one
    byte at a time forever), trailers (a chunked body, then trailer lines forever), tlsdrip (TLS, then drip)."""

    def __init__(self, mode, cert=None, key=None):
        self.mode, self.stop = mode, threading.Event()
        self.srv = socket.socket()
        self.srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.srv.bind(("127.0.0.1", 0))
        self.srv.listen(8)
        self.port = self.srv.getsockname()[1]
        self.ctx = None
        if mode == "tlsdrip":
            import ssl
            self.ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            self.ctx.load_cert_chain(cert, key)
        threading.Thread(target=self.loop, daemon=True).start()

    def loop(self):
        self.srv.settimeout(0.2)
        while not self.stop.is_set():
            try:
                c, _ = self.srv.accept()
            except OSError:
                continue
            threading.Thread(target=self.serve, args=(c,), daemon=True).start()

    def serve(self, c):
        try:
            if self.ctx:
                c = self.ctx.wrap_socket(c, server_side=True)
            if self.mode == "silent":
                self.stop.wait(60)
                return
            c.recv(4096)
            if self.mode == "trailers":
                c.sendall(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Type: text/html\r\n\r\n0\r\n")
                while not self.stop.is_set():
                    c.sendall(b"X-T: 1\r\n")
                    time.sleep(0.05)
                return
            c.sendall(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 999999\r\n\r\n")
            while not self.stop.is_set():
                c.sendall(b"a")
                time.sleep(0.05)
        except OSError:
            pass
        finally:
            try:
                c.close()
            except OSError:
                pass

    def close(self):
        self.stop.set()
        self.srv.close()


def dial_local(port):
    def opener(ip, p, timeout=None):
        return socket.create_connection(("127.0.0.1", port), timeout=timeout)
    return opener


class ContainEachScan(unittest.TestCase):
    """A1-A7: every scan is contained in time, memory and scope."""

    def slow_get(self, mode, scheme="http", **kw):
        srv = LocalServer(mode, **kw)
        try:
            with mock.patch.object(ss, "open_tcp", dial_local(srv.port)), mock.patch.object(ss, "TIMEOUT", 30), \
                    mock.patch.object(ss, "DEADLINE", 1.5):
                t0 = time.monotonic()
                r = ss.http_get(scheme, "example.com", "93.184.216.34", "/", timeout=30)
                return r, time.monotonic() - t0
        finally:
            srv.close()

    def test_a1_watchdog_stops_a_silent_tls_handshake(self):
        r, took = self.slow_get("silent", "https")
        self.assertLess(took, 5)
        self.assertIsNotNone(r.error)

    def test_a1_watchdog_stops_a_slow_body(self):
        r, took = self.slow_get("drip")
        self.assertLess(took, 5)

    def test_a1_watchdog_stops_endless_trailers(self):
        r, took = self.slow_get("trailers")
        self.assertLess(took, 5)

    @unittest.skipUnless(OPENSSL, "needs the openssl binary to make a throwaway certificate")
    def test_a1_watchdog_stops_a_slow_body_over_tls(self):
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run([OPENSSL, "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
                            "-nodes", "-keyout", f"{tmp}/k.pem", "-out", f"{tmp}/c.pem", "-days", "1", "-subj",
                            "/CN=example.com"], capture_output=True, check=True, stdin=subprocess.DEVNULL)
            import ssl
            loose = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            loose.check_hostname, loose.verify_mode = False, ssl.CERT_NONE
            with mock.patch.object(ss, "tls_context", lambda: loose):
                r, took = self.slow_get("tlsdrip", "https", cert=f"{tmp}/c.pem", key=f"{tmp}/k.pem")
        self.assertLess(took, 5)


    def test_a1_no_environment_switch_reaches_loopback(self):
        self.assertFalse(hasattr(ss, "test_target"))
        self.assertFalse(hasattr(ss, "TEST_TARGET_ENV"))
        with mock.patch.dict(os.environ, {"SECURITY_TEST_TARGET": "127.0.0.1:8080"}):
            with self.assertRaises(ss.Refused):
                ss.open_tcp("127.0.0.1", 443, 1)
            net = FakeNet(good_zone(), good_pages())
            run(net)
            self.assertTrue(all(ip == "93.184.216.34" for _, _, ip, _ in net.calls))
        self.assertNotIn("SECURITY_TEST_TARGET", Path(ss.__file__).read_text())

    def test_a2_malformed_urls_do_not_stop_the_domain(self):
        pages = good_pages()
        pages[("https", "example.com", "/")] = (301, [("Location", "http://[::1/x")], "")
        pages[("http", "example.com", "/")] = (301, [("Location", "https://[bad/")], "")
        rec = run(FakeNet(good_zone(), pages))
        self.assertEqual(by_code(rec)["frame"]["status"], "unknown")
        self.assertEqual(by_code(rec)["http_redirect"]["status"], "unknown")
        body = "<html><body><form action='http://[oops/'><input name=a></form></body></html>"
        rec = run(FakeNet(good_zone(), good_pages(body=body)))
        self.assertIn(by_code(rec)["forms"]["status"], ("unknown", "fail"))


    def test_a3_a_long_digit_run_is_capped_and_fast(self):
        body = f"<html><head><meta name=generator content='{'1' * 100_000}'></head><body>x</body></html>"
        t0 = time.monotonic()
        rec = run(FakeNet(good_zone(), good_pages(body=body)))      # the old unbounded pattern took 12 s on this
        self.assertLess(time.monotonic() - t0, 2.0)
        for c in rec["checks"]:
            for v in (c.get("evidence") or {}).values():
                self.assertLessEqual(len(json.dumps(v)), 2000)

    def test_a4_openssl_output_is_bounded_while_reading(self):
        flood = [sys.executable, "-I", "-c", "import sys\nwhile True: sys.stdout.write('x' * 4096)"]
        t0 = time.monotonic()
        rc, out = ss.run_openssl(flood, timeout=20, max_bytes=50_000)
        self.assertLess(time.monotonic() - t0, 10)
        self.assertIsNone(rc)
        self.assertLessEqual(len(out), 200)

    def test_a4_openssl_pass_needs_a_clean_exit_and_the_exact_line(self):
        good = "CONNECTION ESTABLISHED\nProtocol version: TLSv1.3\nNegotiated TLS1.3 group: X25519MLKEM768\nDONE\n"
        self.assertEqual(ss.read_pq(0, good)[0], "pass")
        self.assertNotEqual(ss.read_pq(1, good)[0], "pass")
        self.assertNotEqual(ss.read_pq(0, "Peer certificate: CN=Negotiated TLS1.3 group: X25519MLKEM768\n")[0], "pass")
        self.assertNotEqual(ss.read_pq(0, "Negotiated TLS1.3 group: X25519MLKEM768 and more\n")[0], "pass")

    def test_a5_doh_does_not_follow_redirects(self):
        hits = []

        class H(__import__("http.server").server.BaseHTTPRequestHandler):
            def do_GET(self):
                hits.append(self.path)
                if self.path.startswith("/dns-query"):
                    self.send_response(302)
                    self.send_header("Location", "/huge")
                    self.end_headers()
                else:
                    self.send_response(200)
                    self.end_headers()
                    self.wfile.write(b"{" + b" " * 300_000)

            def log_message(self, *a):
                pass
        srv = __import__("http.server").server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            with self.assertRaises(Exception):
                ss.doh_get(f"http://127.0.0.1:{srv.server_address[1]}/dns-query?name=example.com&type=A")
        finally:
            srv.shutdown()
            srv.server_close()
        self.assertEqual(hits, ["/dns-query?name=example.com&type=A"])

    def test_a5_more_than_100_records_is_refused_not_trimmed(self):
        zone = good_zone()
        zone[("example.com", "A")] = [f"93.184.{i // 250}.{i % 250 + 1}" for i in range(101)]
        with self.assertRaises(ss.Refused):
            run(FakeNet(zone, good_pages()))
        zone = good_zone()
        zone[("example.com", "TXT")] = ['"filler"'] * 101
        self.assertEqual(by_code(run(FakeNet(zone, good_pages())))["spf"]["status"], "unknown")

    def test_a6_ipv6_site_local_is_refused(self):
        self.assertFalse(ss.public_ip("fec0::1"))
        self.assertFalse(ss.public_ip("feff::1"))

    def test_a7_robots_no_means_no_home_page_request_at_all(self):
        pages = good_pages()
        pages[("https", "example.com", "/robots.txt")] = (200, [], "User-agent: *\nDisallow: /\n")
        net = FakeNet(good_zone(), pages)
        rec = run(net)
        self.assertEqual([t for _, _, _, t in net.calls if t != "/robots.txt"], [])
        self.assertEqual(by_code(rec)["http_redirect"]["status"], "unknown")
        self.assertEqual(by_code(rec)["cert_valid"]["status"], "pass")

    def test_a7_unreadable_robots_means_no_home_page_request(self):
        pages = good_pages()
        pages[("https", "example.com", "/robots.txt")] = "conn: ConnectionResetError"
        net = FakeNet(good_zone(), pages)
        rec = run(net)
        self.assertEqual([t for _, _, _, t in net.calls if t != "/robots.txt"], [])
        self.assertEqual(by_code(rec)["cert_valid"]["status"], "pass")        # from the handshake alone
        self.assertEqual(net.handshakes, ["example.com"])


class PassMeansWeSawIt(unittest.TestCase):
    """C12-C19: a pass only when we saw the good thing."""

    def test_c12_the_page_visitors_land_on_must_have_a_good_certificate_too(self):
        pages = good_pages()
        pages[("https", "example.com", "/")] = (301, [("Location", "https://www.example.com/")], "")
        pages[("https", "www.example.com", "/")] = (200, GOOD_HEADERS, "<html>x</html>")
        zone = good_zone()
        zone[("www.example.com", "A")] = ["93.184.216.34"]
        net = FakeNet(zone, pages)
        net.bad_cert_hosts = {"www.example.com"}
        self.assertEqual(by_code(run(net))["cert_valid"]["status"], "fail")

    def test_c12_no_common_name_fallback(self):
        self.assertFalse(ss.tls_context().hostname_checks_common_name)

    def test_c12_a_read_error_after_a_good_handshake_is_not_a_broken_certificate(self):
        pages = good_pages()
        pages[("https", "example.com", "/robots.txt")] = ("tls-then-error", "conn: ConnectionResetError")
        rec = run(FakeNet(good_zone(), pages))
        self.assertEqual(by_code(rec)["cert_valid"]["status"], "pass")

    def redirect_status(self, http_page, extra=None, zone_extra=None, **kw):
        pages = good_pages()
        pages[("http", "example.com", "/")] = http_page
        pages.update(extra or {})
        zone = good_zone()
        zone.update(zone_extra or {})
        net = FakeNet(zone, pages, **kw)
        return by_code(run(net))["http_redirect"]

    def test_c13_forwarding_to_another_site_is_not_a_pass(self):
        c = self.redirect_status((301, [("Location", "https://evil.example.org/")], ""),
                                 {("https", "evil.example.org", "/"): (200, [], "x")},
                                 {("evil.example.org", "A"): ["93.184.216.99"]})
        self.assertNotEqual(c["status"], "pass")

    def test_c13_forwarding_to_https_with_a_bad_certificate_is_not_a_pass(self):
        pages = good_pages()
        net = FakeNet(good_zone(), pages)
        pages[("http", "example.com", "/")] = (301, [("Location", "https://www.example.com/")], "")
        net.zone[("www.example.com", "A")] = ["93.184.216.34"]
        net.bad_cert_hosts = {"www.example.com"}
        self.assertNotEqual(by_code(run(net))["http_redirect"]["status"], "pass")

    def test_c13_outcomes(self):
        self.assertEqual(self.redirect_status("conn: ConnectionRefusedError")["status"], "pass")
        self.assertIn("nothing answers", self.redirect_status("conn: ConnectionRefusedError")["fact"])
        self.assertEqual(self.redirect_status("timeout")["status"], "unknown")
        self.assertEqual(self.redirect_status("conn: BadStatusLine")["status"], "unknown")
        self.assertEqual(self.redirect_status((200, [], "plain page"))["status"], "fail")
        chain = {("http", "www.example.com", "/"): (301, [("Location", "https://www.example.com/")], ""),
                 ("https", "www.example.com", "/"): (200, GOOD_HEADERS, "x")}
        c = self.redirect_status((301, [("Location", "http://www.example.com/")], ""), chain,
                                 {("www.example.com", "A"): ["93.184.216.34"]})
        self.assertEqual(c["status"], "pass")
        self.assertEqual(self.redirect_status((302, [("Location", "https://example.com/")], ""))["status"], "warn")

    def test_c14_old_versions_need_a_well_formed_answer(self):
        r = ss.read_server_hello
        self.assertEqual(r(b"", "TLSv1"), "unknown")
        self.assertEqual(r(b"\x00" * 50, "TLSv1"), "unknown")
        self.assertEqual(r(bytes.fromhex("160301003102000030" + "0301"), "TLSv1"), "unknown")       # forged prefix
        self.assertEqual(r(bytes.fromhex("1503010002" + "0246"), "TLSv1"), "refused")               # protocol_version
        self.assertEqual(r(bytes.fromhex("1503010002" + "0228"), "TLSv1"), "unknown")       # handshake_failure: can't tell
        self.assertEqual(r(bytes.fromhex("1503010002" + "0200"), "TLSv1"), "unknown")               # close_notify
        self.assertEqual(r(bytes.fromhex("150301000302"), "TLSv1"), "unknown")                       # cut short
        hello = server_hello
        self.assertEqual(r(hello("0301"), "TLSv1"), "accepted")
        self.assertEqual(r(hello("0303"), "TLSv1"), "refused")
        self.assertEqual(r(hello("0300"), "TLSv1"), "unknown")
        self.assertEqual(r(hello("0302"), "TLSv1.1"), "accepted")
        rec = run(FakeNet(good_zone(), good_pages(), old_tls="unknown: silence"))
        self.assertEqual(by_code(rec)["tls10"]["status"], "unknown")

    def test_c15_spf_first_all_decides_and_long_records_parse_whole(self):
        self.assertEqual(ss.parse_spf(["v=spf1 -all +all"])[0], "pass")
        self.assertEqual(ss.parse_spf(["v=spf1 +all -all"])[0], "fail")
        long = "v=spf1 " + " ".join(f"ip4:192.0.2.{i}" for i in range(60)) + " -all"
        self.assertGreater(len(long), 450)
        self.assertEqual(ss.parse_spf([long])[0], "pass")

    def test_c15_dmarc_walks_up_and_applies_sp(self):
        zone = good_zone("shop.example.co.uk")
        zone.pop(("_dmarc.shop.example.co.uk", "TXT"))
        zone[("_dmarc.example.co.uk", "TXT")] = ['"v=DMARC1; p=reject; sp=none"']
        rec = run(FakeNet(zone, good_pages("shop.example.co.uk")), "shop.example.co.uk")
        c = by_code(rec)["dmarc"]
        self.assertEqual(c["status"], "warn")
        self.assertIn("example.co.uk", c["fact"])
        zone[("_dmarc.example.co.uk", "TXT")] = ['"v=DMARC1; p=reject"']
        self.assertEqual(by_code(run(FakeNet(zone, good_pages("shop.example.co.uk")), "shop.example.co.uk"))
                         ["dmarc"]["status"], "pass")

    def test_c15_dmarc_walk_is_bounded(self):
        name = "a.b.c.d.e.f.g.example.com"
        zone = good_zone(name)
        zone.pop((f"_dmarc.{name}", "TXT"))
        net = FakeNet(zone, good_pages(name))
        run(net, name)
        self.assertLessEqual(len([u for u in net.doh if "_dmarc" in u and "cloudflare" in u]), 5)

    def test_c16_no_mx_is_not_told_to_reject_everything(self):
        zone = good_zone()
        zone[("example.com", "MX")] = []
        zone.pop(("example.com", "TXT"))
        zone.pop(("_dmarc.example.com", "TXT"))
        rec = run(FakeNet(zone, good_pages()))
        f = {x["code"]: x for x in rec["fixes"]}
        self.assertEqual(rec["facts"]["mx_state"], "none")
        self.assertIn("if this domain truly sends no email", (f["spf"]["do"] + f["spf"]["tech"]).lower())
        self.assertNotIn("sends no email.", f["spf"]["wrong"])
        zone[("example.com", "MX")] = {"status": 2, "records": []}
        rec = run(FakeNet(zone, good_pages()))
        self.assertEqual(rec["facts"]["mx_state"], "unknown")
        self.assertNotIn("v=spf1 -all", {x["code"]: x for x in rec["fixes"]}["spf"]["tech"].split(";")[0])

    def test_c17_framing_hsts_and_caps(self):
        def hdr(**kv):
            base = [("Content-Type", "text/html")]
            return base + [(k.replace("_", "-"), v) for k, v in kv.items()]
        cases = [(hdr(Content_Security_Policy="frame-ancestors *"), "frame", "fail"),
                 (hdr(Content_Security_Policy="frame-ancestors 'self' https:", X_Frame_Options="DENY"), "frame", "fail"),
                 (hdr(Content_Security_Policy="frame-ancestors 'self'"), "frame", "pass"),
                 (hdr(Strict_Transport_Security="max-age=0"), "hsts", "fail"),
                 (hdr(Strict_Transport_Security="foo-max-age=99999999"), "hsts", "fail"),
                 (hdr(Strict_Transport_Security="includeSubDomains; max-age=31536000"), "hsts", "pass"),
                 (hdr(Strict_Transport_Security="max-age=31536000; max-age=0"), "hsts", "fail")]
        for headers, code, want in cases:
            with self.subTest(headers=headers, code=code):
                self.assertEqual(by_code(run(FakeNet(good_zone(), good_pages(headers=headers))))[code]["status"], want)
        many = hdr(Strict_Transport_Security="max-age=31536000") + [("Set-Cookie", f"c{i}=1; Secure") for i in range(60)]
        c = by_code(run(FakeNet(good_zone(), good_pages(headers=many))))["cookies"]
        self.assertIn("first 50", c["fact"])

    def test_c17_a_page_cut_at_the_cap_says_so(self):
        net = FakeNet(good_zone(), good_pages())
        real = net.http_get

        def cut(*a, **k):
            r = real(*a, **k)
            r.truncated = a[3] != "/robots.txt"          # a cut robots.txt means "stay out" (round 2)
            return r
        net.http_get = cut
        c = by_code(run(net))
        self.assertIn("first 2 MB", c["forms"]["fact"])
        self.assertIn("first 2 MB", c["mixed"]["fact"])

    def test_c18_dnssec_needs_a_positive_signed_answer(self):
        c = ss.dnssec_check("example.com", self.fake_dns({("example.com", "SOA"): (3, True, []),
                                                          ("example.com", "A"): (3, True, [])}))
        self.assertEqual(c["status"], "unknown")
        c = ss.dnssec_check("example.com", self.fake_dns({("example.com", "SOA"): (0, True, ["ns. h. 1 2 3 4 5"])}))
        self.assertEqual(c["status"], "pass")
        c = ss.dnssec_check("example.com", self.fake_dns({("example.com", "SOA"): (0, False, ["ns. h. 1 2 3 4 5"])}))
        self.assertEqual(c["status"], "fail")

    def fake_dns(self, table):
        class D:
            def query(_, name, rtype):
                st, ad, recs = table.get((name, rtype), (3, False, []))
                return ss.Answer(True, st, [(ss.RTYPE[rtype], r) for r in recs], ad, "test")
        return D()

    def test_c19_der_reader_is_strict(self):
        good = rsa_der(2048)
        self.assertEqual(ss.cert_key(good), ("RSA", 2048))
        # a child (the key) claiming more bytes than its parent (the to-be-signed part) holds
        spki = seq(seq(oid("1.2.840.113549.1.1.1"), tlv(0x05, b"")),
                   tlv(0x03, b"\x00" + seq(integer((1 << 2047) | 1), integer(65537))))
        n = spki[1] & 0x7F
        bumped = spki[:2] + (int.from_bytes(spki[2:2 + n], "big") + 3).to_bytes(n, "big") + spki[2 + n:]
        tbs = seq(tlv(0xA0, integer(2)), integer(1), seq(oid("1.2.840.113549.1.1.11")), seq(), seq(), seq(), bumped)
        overrun = seq(tbs, seq(oid("1.2.840.113549.1.1.11")), tlv(0x03, b"\x00sig"))
        self.assertIsNone(ss.cert_key(overrun))
        # the wrong tag where a BIT STRING belongs
        wrong = fake_cert(seq(seq(oid("1.2.840.113549.1.1.1"), tlv(0x05, b"")),
                              tlv(0x04, b"\x00" + seq(integer((1 << 2047) | 1), integer(65537)))))
        self.assertIsNone(ss.cert_key(wrong))
        # an unfinished OID
        unfinished = fake_cert(seq(seq(tlv(0x06, b"\x2a\x86"), tlv(0x05, b"")), tlv(0x03, b"\x00\x30\x00")))
        self.assertIsNone(ss.cert_key(unfinished))
        # an algorithm we don't know, and a curve we don't know
        self.assertIsNone(ss.cert_key(fake_cert(seq(seq(oid("1.2.3.4")), tlv(0x03, b"\x00\x01")))))
        self.assertIsNone(ss.cert_key(fake_cert(seq(seq(oid("1.2.840.10045.2.1"), oid("1.2.3.4")), tlv(0x03, b"\x00\x04")))))


# ================================================================ security review round 2 (2026-11-30)


class RoundTwo(unittest.TestCase):

    # ---- A. containment

    def test_a2_openssl_stays_in_the_workers_process_group_and_has_its_own_timeout(self):
        seen = {}
        real = subprocess.Popen

        def spy(*a, **k):
            seen.update(k)
            return real(*a, **k)
        with mock.patch.object(ss.subprocess, "Popen", spy):
            t0 = time.monotonic()
            rc, out = ss.run_openssl([sys.executable, "-I", "-c", "import time; time.sleep(30)"], timeout=1)
        self.assertLess(time.monotonic() - t0, 5)
        self.assertEqual((rc, out), (None, "timeout"))
        self.assertFalse(seen.get("start_new_session"))


    def test_a4_truncated_answers_and_ad_as_a_string(self):
        net = FakeNet(good_zone(), good_pages())
        real = net.doh_get

        def tc(url, timeout=None):
            j = json.loads(real(url))
            if "type=TXT" in url and "_dmarc" not in url:
                j["TC"] = True
            if "type=SOA" in url:
                j["AD"] = "true"
            return json.dumps(j).encode()
        net.doh_get = tc
        c = by_code(run(net))
        self.assertEqual(c["spf"]["status"], "unknown")
        self.assertNotEqual(c["dnssec"]["status"], "pass")

    # ---- B. robots
    def test_b5_robots_redirect_to_the_home_page_is_not_followed(self):
        pages = good_pages()
        pages[("https", "example.com", "/robots.txt")] = (301, [("Location", "/")], "")
        net = FakeNet(good_zone(), pages)
        run(net)
        self.assertEqual([t for _, _, _, t in net.calls if t != "/robots.txt"], [])

    def test_b5_robots_redirect_to_the_www_robots_is_followed(self):
        zone = good_zone()
        zone[("www.example.com", "A")] = ["93.184.216.34"]
        pages = good_pages()
        pages[("https", "example.com", "/robots.txt")] = (301, [("Location", "https://www.example.com/robots.txt")], "")
        pages[("https", "www.example.com", "/robots.txt")] = (200, [], "User-agent: *\nDisallow:\n")
        net = FakeNet(zone, pages)
        self.assertEqual(by_code(run(net))["hsts"]["status"], "pass")

    def test_b5_unreadable_robots_means_stay_out(self):
        for spec in ((200, [("Content-Encoding", "gzip")], b"not gzip", {"undecodable": True}),
                     (200, [], "User-agent: *\nDisallow:\n", {"truncated": True}),
                     (200, [], "# line\n" * 6000 + "User-agent: *\nDisallow:\n")):
            pages = good_pages()
            pages[("https", "example.com", "/robots.txt")] = spec
            net = FakeNet(good_zone(), pages)
            rec = run(net)
            self.assertEqual([t for _, _, _, t in net.calls if t != "/robots.txt"], [], spec[1])
            self.assertEqual(by_code(rec)["frame"]["status"], "unknown")

    def test_b5_a_new_origin_needs_its_own_robots_yes(self):
        zone = good_zone()
        zone[("www.example.com", "A")] = ["93.184.216.34"]
        pages = good_pages()
        pages[("https", "example.com", "/")] = (301, [("Location", "https://www.example.com/")], "")
        pages[("https", "www.example.com", "/robots.txt")] = (200, [], "User-agent: *\nDisallow: /\n")
        pages[("https", "www.example.com", "/")] = (200, GOOD_HEADERS, "<html>x</html>")
        net = FakeNet(zone, pages)
        rec = run(net)
        self.assertNotIn(("https", "www.example.com", "/"), [(a, b, d) for a, b, _, d in net.calls])
        self.assertIn(("https", "www.example.com", "/robots.txt"), [(a, b, d) for a, b, _, d in net.calls])
        self.assertEqual(by_code(rec)["frame"]["status"], "unknown")

    # ---- C. pass means we saw it
    def test_c6_a_failure_on_the_typed_name_is_never_subtracted(self):
        net = FakeNet(good_zone(), good_pages())
        real = net.http_get

        def second_fails(scheme, host, ip, target, **k):
            if scheme == "https" and target == "/":
                return ss.Resp(f"https://{host}/", error="cert: 62 Hostname mismatch")
            return real(scheme, host, ip, target, **k)
        net.http_get = second_fails
        self.assertEqual(by_code(run(net))["cert_valid"]["status"], "fail")

    def test_c6_a_chain_that_stopped_does_not_claim_the_landing_certificate(self):
        pages = good_pages()
        pages[("https", "example.com", "/")] = (301, [("Location", "http://[bad/")], "")
        c = by_code(run(FakeNet(good_zone(), pages)))["cert_valid"]
        self.assertEqual(c["status"], "pass")
        self.assertIn("wasn't checked", c["fact"])

    def test_c7_https_redirect_without_location_is_not_a_pass(self):
        pages = good_pages()
        pages[("https", "example.com", "/")] = (302, [], "")
        self.assertNotEqual(by_code(run(FakeNet(good_zone(), pages)))["http_redirect"]["status"], "pass")


    def test_c8_whole_server_hello_and_fatal_alerts_only(self):
        r = ss.read_server_hello
        self.assertEqual(r(bytes.fromhex("1503010002" + "0146"), "TLSv1"), "unknown")       # warning-level 70
        self.assertEqual(r(server_hello("0301", ext=b"\x00\x0b\x00\x02\x01\x00"), "TLSv1"), "accepted")
        self.assertEqual(r(server_hello("0303", ext=b"\x00\x0b\x00\x09\x01\x00"), "TLSv1"), "unknown")   # bad framing
        self.assertEqual(r(server_hello("0303", ext=b"", ext_len=7), "TLSv1"), "unknown")
        self.assertEqual(r(server_hello("0303", sid=b"\x01" * 40), "TLSv1"), "unknown")       # session id too long
        bad_comp = bytearray(server_hello("0301"))
        bad_comp[5 + 4 + 2 + 32 + 1 + 2] = 1
        self.assertEqual(r(bytes(bad_comp), "TLSv1"), "unknown")
        self.assertEqual(r(server_hello("0301", tail=b"\x0b\x00\x00\x00"), "TLSv1"), "accepted")  # more follows

    def test_c9_spf_errors_and_wide_ranges(self):
        self.assertEqual(ss.parse_spf(["v=spf1 incloode:x.example -all"])[0], "warn")
        self.assertIn("error", ss.parse_spf(["v=spf1 incloode:x.example -all"])[1])
        self.assertEqual(ss.parse_spf(["v=spf1 ip4:999.1.1.1 -all"])[0], "warn")
        for wide in ("ip4:0.0.0.0/0", "ip4:1.0.0.0/4", "+ip4:0.0.0.0/1", "ip6:::/0", "ip6:2000::/3"):
            self.assertEqual(ss.parse_spf([f"v=spf1 {wide} -all"])[0], "fail", wide)
        self.assertEqual(ss.parse_spf(["v=spf1 -ip4:0.0.0.0/0 -all"])[0], "pass")
        self.assertEqual(ss.parse_spf(["v=spf1 ip4:192.0.2.0/24 a mx/24 a:mail.example.com -all"])[0], "pass")
        net = FakeNet(good_zone(), good_pages())
        real = net.doh_get

        def long_txt(url, timeout=None):
            j = json.loads(real(url))
            if "type=TXT" in url and "_dmarc" not in url:
                j["Answer"] = [{"name": "example.com", "type": 16, "data": '"v=spf1 ' + "a " * 3000 + '-all"'}]
            return json.dumps(j).encode()
        net.doh_get = long_txt
        self.assertEqual(by_code(run(net))["spf"]["status"], "unknown")

    def test_c10_dmarc_strict_version_partial_policies_and_bad_sp(self):
        self.assertEqual(ss.parse_dmarc(["v=dmarc1; p=reject"])[0], "fail")
        self.assertEqual(ss.parse_dmarc(["p=reject; v=DMARC1"])[0], "fail")
        self.assertEqual(ss.parse_dmarc(["v=DMARC1; p=reject; t=y"])[0], "warn")
        self.assertEqual(ss.parse_dmarc(["v=DMARC1; p=reject; pct=100"])[0], "pass")
        self.assertEqual(ss.parse_dmarc(["v=DMARC1; p=reject; sp=bogus"], inherited=True)[0], "unknown")
        self.assertEqual(ss.parse_dmarc(["v=DMARC1; p=reject; sp=bogus"])[0], "pass")      # sp= only for subdomains

    def test_c11_header_decisions_use_the_whole_value(self):
        def one(headers):
            return by_code(run(FakeNet(good_zone(), good_pages(headers=[("Content-Type", "text/html")] + headers))))
        srcs = " ".join(f"https://a{i}.example.com" for i in range(40))
        self.assertEqual(one([("Content-Security-Policy", f"frame-ancestors {srcs} *")])["frame"]["status"], "fail")
        self.assertEqual(one([("Content-Security-Policy", "frame-ancestors 'self' wss:")])["frame"]["status"], "fail")
        dirs = "; ".join(f"x{i}=1" for i in range(30))
        self.assertEqual(one([("Strict-Transport-Security", f"{dirs}; max-age=0")])["hsts"]["status"], "fail")
        cut = good_pages(headers=[("Content-Type", "text/html"), ("Strict-Transport-Security", "max-age=31536000")])
        cut[("https", "example.com", "/")] = (*cut[("https", "example.com", "/")], {"cut_headers":
                                                                                    {"strict-transport-security"}})
        self.assertEqual(by_code(run(FakeNet(good_zone(), cut)))["hsts"]["status"], "unknown")

    def test_c11_decompression_that_stops_at_the_cap_marks_the_page_partial(self):
        import gzip as gz
        blob = gz.compress(b"<html>" + b"x" * 5000 + b"</html>")

        class Fake:
            status, headers = 200, None

            def __init__(self):
                self.left = blob

            def getheaders(self):
                return [("Content-Encoding", "gzip"), ("Content-Type", "text/html")]

            def getheader(self, k, d=None):
                return dict((a.lower(), b) for a, b in self.getheaders()).get(k.lower(), d)

            def read(self, n):
                c, self.left = self.left[:n], self.left[n:]
                return c

        class Conn:
            tls = None

            def __init__(self, *a, **k):
                pass

            def request(self, *a, **k):
                pass

            def getresponse(self):
                return Fake()

            def close(self):
                pass
        with mock.patch.object(ss, "_PinnedHTTP", Conn):
            r = ss.http_get("http", "example.com", "93.184.216.34", "/", max_bytes=1000)
        self.assertTrue(r.truncated)
        self.assertLessEqual(len(r.body), 1000)

    def test_c12_key_points_must_have_the_right_length(self):
        def ec(point):
            return fake_cert(seq(seq(oid("1.2.840.10045.2.1"), oid("1.2.840.10045.3.1.7")), tlv(0x03, b"\x00" + point)))
        self.assertEqual(ss.cert_key(ec(b"\x04" + b"\x01" * 64)), ("EC", "P-256"))
        self.assertIsNone(ss.cert_key(ec(b"")))
        self.assertIsNone(ss.cert_key(ec(b"\x04" + b"\x01" * 10)))
        ed = lambda n: fake_cert(seq(seq(oid("1.3.101.112")), tlv(0x03, b"\x00" + b"\x01" * n)))
        self.assertEqual(ss.cert_key(ed(32)), ("Ed25519", None))
        self.assertIsNone(ss.cert_key(ed(5)))
        no_mod = fake_cert(seq(seq(oid("1.2.840.113549.1.1.1"), tlv(0x05, b"")),
                               tlv(0x03, b"\x00" + seq(tlv(0x02, b""), integer(65537)))))
        self.assertIsNone(ss.cert_key(no_mod))

    # ---- D. evidence boundary

    def test_c7_port_80_closed_passes_only_with_a_verified_home_page(self):
        pages = good_pages()
        pages[("http", "example.com", "/")] = "conn: ConnectionRefusedError"
        rec = run(FakeNet(good_zone(), pages))
        c = by_code(rec)["http_redirect"]
        self.assertEqual(c["status"], "pass")
        self.assertNotIn("forwards", c["fact"])
        pages[("https", "example.com", "/")] = "timeout"
        self.assertEqual(by_code(run(FakeNet(good_zone(), pages)))["http_redirect"]["status"], "unknown")

    def test_d13_site_chosen_host_names_only_in_evidence(self):
        M = "zzhostzz"
        zone = good_zone()
        zone[(f"{M}.example.com", "A")] = ["93.184.216.34"]
        zone[(f"{M}.example.net", "A")] = ["93.184.216.35"]
        pages = good_pages()
        pages[("https", "example.com", "/")] = (301, [("Location", f"https://{M}.example.com/")], "")
        pages[("https", f"{M}.example.com", "/")] = (200, GOOD_HEADERS, "<html>x</html>")
        pages[("http", "example.com", "/")] = (301, [("Location", f"https://{M}.example.net/")], "")
        pages[("https", f"{M}.example.net", "/")] = (200, GOOD_HEADERS, "<html>y</html>")
        net = FakeNet(zone, pages)
        net.bad_cert_hosts = {f"{M}.example.net"}
        rec = run(net)
        bad = []

        def walk(x, path):
            if isinstance(x, dict):
                for k, v in x.items():
                    walk(v, path + [str(k)])
            elif isinstance(x, list):
                for i, v in enumerate(x):
                    walk(v, path + [str(i)])
            elif isinstance(x, str) and M in x and not any("evidence" in p for p in path):
                bad.append("/".join(path))
        walk(rec, [])
        self.assertEqual(bad, [])
        self.assertIn(M, json.dumps(rec["site_evidence"]))

    def test_b11_site_text_only_in_evidence_fields(self):
        M = "QQREMOTEQQ"
        headers = [("Content-Type", "text/html"), ("Server", f"Apache/2.4.41 {M}"), ("X-Powered-By", f"PHP/7.4 {M}"),
                   ("Set-Cookie", f"{M}=1; Path=/"), ("Strict-Transport-Security", f"max-age=60; {M}"),
                   ("Content-Security-Policy", f"default-src {M}"), ("X-Frame-Options", M)]
        body = (f"<html><head><title>{M}</title><meta name=generator content='WordPress 6.4 {M}'></head><body>"
                f"<form action='http://{M}.example.com/x'><input name=a></form>"
                f"<img src='http://{M}.example.net/i.png'></body></html>")
        zone = good_zone()
        zone[("example.com", "TXT")] = [f'"v=spf1 include:{M}.example.net ?all"']
        zone[("_dmarc.example.com", "TXT")] = [f'"v=DMARC1; p=none; rua=mailto:{M}@example.com"']
        zone[("example.com", "MX")] = [f"10 {M}.example.com."]
        zone[("example.com", "CAA")] = [f'0 issue "{M}.example"']
        pages = good_pages(headers=headers, body=body)
        pages[("http", "example.com", "/")] = (302, [("Location", f"https://example.com/{M}")], "")
        pages[("https", "example.com", f"/{M}")] = (200, headers, body)
        net = FakeNet(good_zone(), pages)
        net.zone = zone
        orig_tls = net.tls
        net.tls = lambda host: {**orig_tls(host), "cert": {**orig_tls(host)["cert"],
                                                           "issuer": (((("organizationName", f"CA {M}"),),))}}
        rec = run(net)
        bad_paths = []

        def walk(x, path):
            if isinstance(x, dict):
                for k, v in x.items():
                    walk(v, path + [str(k)])
            elif isinstance(x, list):
                for i, v in enumerate(x):
                    walk(v, path + [str(i)])
            elif isinstance(x, str) and M in x and not any("evidence" in p for p in path):
                bad_paths.append("/".join(path))
        walk(rec, [])
        self.assertEqual(bad_paths, [])
        self.assertIn("untrusted", rec["untrusted_note"])
        self.assertTrue(any(M in json.dumps(c.get("evidence")) for c in rec["checks"]))


if __name__ == "__main__":
    unittest.main()
