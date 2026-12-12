"""mt.engine.broll_selftest - body of the P35 selftest (registered in mt/selftest.py): keyword extraction, cues, the local
provider, the Pexels provider against a fake HTTP layer (no network), the cache and rate limit, and the attribution record.
`python -m mt.engine.broll_selftest` runs it alone."""
import json
import os
import sys
import tempfile


class _FakeResp:
    def __init__(self, payload):
        self._payload = payload

    def read(self):
        return json.dumps(self._payload).encode("utf-8")

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class _FakeOpener:
    """Stands in for urllib.request.urlopen: records the calls and answers with one Pexels-shaped payload."""

    def __init__(self, payload):
        self.payload = payload
        self.calls = []

    def __call__(self, req, timeout=None):
        self.calls.append({"url": getattr(req, "full_url", str(req)),
                           "auth": (getattr(req, "headers", {}) or {}).get("Authorization")})
        return _FakeResp(self.payload)


PEXELS = {"videos": [
    {"id": 111, "image": "https://img/111.jpg", "duration": 12, "user": {"name": "Ali"},
     "video_files": [{"width": 1920, "link": "https://cdn/111.mp4"}, {"width": 640, "link": "https://cdn/111_sd.mp4"}]},
    {"id": 222, "image": "https://img/222.jpg", "duration": 7, "user": {"name": "Mona"},
     "video_files": [{"width": 1280, "link": "https://cdn/222.mp4"}]},
]}


def run_p35(rec):
    from mt.ai import broll as B

    def chk(cid, fn):
        try:
            ok, detail = fn()
        except Exception as e:
            ok, detail = False, "%s: %s" % (type(e).__name__, e)
        rec("P35-" + cid, bool(ok), detail)

    AR = "النهارده هنتكلم عن اللابتوب الجديد وسرعة اللابتوب في الشغل واللابتوب ده سريع جدا"
    EN = "we tested the laptop and the laptop was fast, then we compared the laptop with the tablet"

    def extraction():
        a = B.extract_keywords(AR, max_terms=3)
        e = B.extract_keywords(EN, max_terms=3)
        terms_a = [t["term"] for t in a]
        terms_e = [t["term"] for t in e]
        no_stop = not any(B.is_stopword(t.split()[0]) for t in terms_a + terms_e)
        return ("اللابتوب" in terms_a[0] and terms_e and "laptop" in terms_e[0] and no_stop,
                "ar %s | en %s" % (terms_a, terms_e))

    def extraction_is_deterministic():
        one = B.extract_keywords(EN, max_terms=4)
        two = B.extract_keywords(EN, max_terms=4)
        return (one == two, str([t["term"] for t in one]))

    def extraction_edges():
        return (B.extract_keywords("") == [] and B.extract_keywords("في من على") == []
                and B.extract_keywords("ab cd") == [], "empty/stopwords/short words -> no terms")

    def cues():
        words = [{"start": 0.0, "end": 0.4, "text": "اللابتوب"}, {"start": 0.4, "end": 0.9, "text": "سريع."},
                 {"start": 2.0, "end": 2.4, "text": "وكمان"}, {"start": 2.4, "end": 2.9, "text": "خفيف"}]
        c = B.cues_from_words(words)
        return (len(c) == 2 and c[0]["text"].endswith("سريع.") and c[1]["start"] == 2.0,
                str([(x["start"], x["end"], x["text"]) for x in c]))

    def cues_srt():
        srt = "1\n00:00:00,000 --> 00:00:02,500\nwe tested the laptop\n\n2\n00:00:03,000 --> 00:00:05,000\nthe tablet too\n"
        c = B.cues_from_srt(srt)
        return (len(c) == 2 and c[0]["end"] == 2.5 and c[1]["start"] == 3.0 and "tablet" in c[1]["text"],
                str([(x["start"], x["end"]) for x in c]))

    def local_provider():
        d = tempfile.mkdtemp(prefix="p35_")
        for name in ("laptop_desk.mp4", "city_street.mp4", "tablet.mp4"):
            open(os.path.join(d, name), "wb").write(b"x")
        with open(os.path.join(d, "tags.json"), "w", encoding="utf-8") as f:
            json.dump({"city_street.mp4": ["laptop", "night"]}, f)
        p = B.LocalFolderProvider(d)
        hits = p.search("laptop", 5)
        ids = [h["id"] for h in hits]
        return (set(ids) == {"laptop_desk.mp4", "city_street.mp4"} and hits[0]["license"] == "local",
                "matched %s" % ids)

    def fake_provider_flow():
        class Fake:
            name = "fake"

            def __init__(self):
                self.queries = []

            def search(self, query, limit=5):
                self.queries.append(query)
                return [B.candidate("f1", "t.jpg", "https://cdn/f1.mp4", "CC0", 4.0, "fake", "Someone")]

        fake = Fake()
        cues = [{"start": 0, "end": 2, "text": "the laptop is fast"}, {"start": 2, "end": 4, "text": "في من على"}]
        out = B.suggest_broll(cues, fake, per_cue=1)
        first = out[0]["candidates"][0]
        return (len(out) == 1 and first["license"] == "CC0" and first["credit"] == "Someone"
                and "laptop" in out[0]["query"], "query %r, license %s" % (out[0]["query"], first["license"]))

    def pexels_no_key():
        p = B.PexelsProvider(api_key=None, key_file=None)
        os.environ.pop("PEXELS_API_KEY", None)
        try:
            p.search("laptop")
            return (False, "search did not fail")
        except B.BrollError as e:
            return (e.code == "NO_API_KEY", "code %s" % e.code)

    def pexels_search_and_cache():
        d = tempfile.mkdtemp(prefix="p35c_")
        opener = _FakeOpener(PEXELS)
        clock = {"t": 1000.0}
        p = B.PexelsProvider(api_key="k", cache_dir=d, min_interval=1.0, opener=opener, clock=lambda: clock["t"])
        one = p.search("laptop", 2)
        two = p.search("laptop", 2)
        ok = (len(one) == 2 and one[0]["id"] == "111" and one[0]["license"] == "Pexels License"
              and one[0]["preview_url"] == "https://cdn/111.mp4" and one[0]["credit"] == "Ali"
              and len(opener.calls) == 1 and one == two)
        return (ok, "%d candidates, %d HTTP calls (second query cached)" % (len(one), len(opener.calls)))

    def pexels_rate_limit():
        opener = _FakeOpener(PEXELS)
        clock = {"t": 0.0}

        def sleep(sec):
            clock["t"] += sec

        import time as _t
        real_sleep = _t.sleep
        _t.sleep = sleep
        try:
            p = B.PexelsProvider(api_key="k", min_interval=2.0, opener=opener, clock=lambda: clock["t"])
            p.search("one", 1)
            p.search("two", 1)
        finally:
            _t.sleep = real_sleep
        return (len(opener.calls) == 2 and clock["t"] >= 2.0, "waited %.1f s between the two calls" % clock["t"])

    def download_and_attribution():
        d = tempfile.mkdtemp(prefix="p35d_")
        cand = B.candidate("111", "t.jpg", "https://cdn/111.mp4", "Pexels License", 12.0, "pexels", "Ali")
        fetched = []

        def fetch(url, dest):
            fetched.append(url)
            open(dest, "wb").write(b"video-bytes")

        one = B.download_broll(cand, d, fetch=fetch, now=lambda: 42.0)
        two = B.download_broll(cand, d, fetch=fetch, now=lambda: 43.0)
        records = B.read_attribution(d)
        ok = (os.path.isfile(one["file"]) and len(fetched) == 1 and len(records) == 1
              and records[0]["license"] == "Pexels License" and records[0]["credit"] == "Ali"
              and records[0]["downloaded_at"] == 43.0)
        return (ok, "%d record(s), license %s" % (len(records), records[0]["license"] if records else "-"))

    def candidate_needs_license():
        try:
            B.candidate("x", "t", "u", "")
            return (False, "a candidate without a license was accepted")
        except B.BrollError as e:
            return (e.code == "NO_LICENSE", "code %s" % e.code)

    chk("EXTRACT", extraction)
    chk("EXTRACT-DETERMINISTIC", extraction_is_deterministic)
    chk("EXTRACT-EDGES", extraction_edges)
    chk("CUES", cues)
    chk("CUES-SRT", cues_srt)
    chk("LOCAL", local_provider)
    chk("FAKE-FLOW", fake_provider_flow)
    chk("PEXELS-NO-KEY", pexels_no_key)
    chk("PEXELS-CACHE", pexels_search_and_cache)
    chk("PEXELS-RATE", pexels_rate_limit)
    chk("DOWNLOAD", download_and_attribution)
    def local_copy():
        with tempfile.TemporaryDirectory(prefix="p44i_") as root:
            src = os.path.join(root, "shoot #1.mp4")
            with open(src, "wb") as f:
                f.write(b"local-footage")
            result = B.download_broll(B.candidate("1", src, src, "local", 2.0, "local", "Local"), root)
            os.remove(src)
            with open(result["file"], "rb") as f:
                return f.read() == b"local-footage", "the cached footage survives removing the original"
    chk("LOCAL-COPY", local_copy)
    chk("LICENSE", candidate_needs_license)


if __name__ == "__main__":
    rows = []
    run_p35(lambda name, ok, detail="": rows.append((name, ok, detail)))
    bad = 0
    for name, ok, detail in rows:
        print(("PASS " if ok else "FAIL ") + name + "  " + str(detail)[:200])
        bad += 0 if ok else 1
    sys.exit(1 if bad else 0)
