# The real checker, whole, over a made-up internet (FakeNet in test_checker.py): what a small shop's site often looks
# like, so a browser test and its pictures show the checker's own words. Nothing is asked for. Its email rule is there
# the second time it's checked.
import json, os, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_checker as made_up  # noqa: E402

ss = made_up.ss
ss.SPECIAL_TLDS.discard("test")
host = ss.validate_host(json.loads(sys.stdin.readline())["host"])[0]
seen = os.path.join(os.environ["HOME"], f"seen-{host}")
again = os.path.exists(seen)
open(seen, "w").close()

zone = made_up.good_zone(host)
zone[(f"_dmarc.{host}", "TXT")] = ['"v=DMARC1; p=quarantine"'] if again else []
zone[(host, "CAA")] = []
page = [("Content-Type", "text/html; charset=utf-8"), ("Server", "nginx/1.24.0"), ("X-Content-Type-Options", "nosniff")]
net = made_up.FakeNet(zone, made_up.good_pages(host, page), days_left=62, ad=False, old_tls="accepted")
print(json.dumps({"record": made_up.run(net, host)}))
