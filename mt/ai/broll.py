"""mt.ai.broll - P35: suggest b-roll for what the take is talking about.

PIPELINE. Transcript (a P24 words.json, or an SRT) -> cues -> a search query per cue -> candidates from a provider.
`suggest_broll(cues, provider, per_cue=3)` returns [{start, end, query, candidates}] with the cue's own times, so the editor
can drop a clip on the words that asked for it.

KEYWORDS. `extract_keywords` drops stopwords (Arabic and English lists below), folds diacritics and tatweel, keeps words of
three characters or more, counts unigrams and adjacent bigrams, and scores them by frequency * length bonus, with the first
occurrence as the tie-break, so the same transcript always gives the same terms.

PROVIDERS. A provider is any object with `search(query, limit) -> [candidate]` and `name`. Two are shipped:
  - LocalFolderProvider(root, tags=None): matches the query against the file names and an optional tags.json
    ({"clip.mp4": ["laptop", "desk"]}) in the folder. No network, no key.
  - PexelsProvider(api_key, cache_dir=None, min_interval=1.0, ttl=86400): calls the Pexels video search API with urllib,
    caches each response on disk (so a repeated query costs nothing) and refuses to fire faster than `min_interval` seconds.
    The API key is NEVER stored in the repo: pass it in, or point `key_file` at a file outside the repo, or set PEXELS_API_KEY.
    A provider that has no key is still constructible and raises BrollError("NO_API_KEY") on search.

CANDIDATES. {id, thumb, preview_url, license, duration, source, credit}: the license string and the credit travel with the
candidate, through suggest_broll, through download_broll and into the attribution record, so a rendered clip can always say
where the footage came from.

ATTRIBUTION. `download_broll(candidate, cache_dir)` saves the file under <cache_dir>/broll/ and appends one record per file
to <cache_dir>/broll/attribution.json: {file, id, source, license, credit, url, downloaded_at}. Records are keyed by id, so a
second download of the same candidate does not duplicate the entry.

NO NETWORK IN TESTS: everything above takes a provider object, and the selftest drives a fake one.
"""
import json
import os
import re
import time
import shutil
import tempfile
import hashlib
import urllib.error
import urllib.parse
import urllib.request

BROLL_VERSION = 1
STOPWORDS_EN = frozenset("""
a an the and or but if then than that this these those of in on at to for from by with without into over under about as is
are was were be been being am do does did doing have has had having i you he she it we they me him her them my your his its
our their not no yes so just very really also too much many more most some any all can could will would shall should may
might must here there when where why how what which who whom whose ok okay like well now then out up down off again once
""".split())
STOPWORDS_AR = frozenset("""
في من على الى إلى عن مع هذا هذه ذلك تلك التي الذي اللي اللي هو هي هم احنا إحنا انا أنا انت أنت انتم أنتم كان كانت يكون تكون
ما لا لم لن ولا ولكن لكن او أو ثم قد كل بعض غير بين عند حتى لو كده كدا زي برضه برضو يعني بس دلوقتي دلوقتى هنا هناك فيه فيها
عايز عاوز ممكن لازم حاجة حاجات زي كمان تاني كمان ده دي دول
""".split())
_WORD_RE = re.compile(r"[^\W\d_]+", re.UNICODE)
_TATWEEL = "\u0640"
_DIACRITICS = re.compile(r"[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed]")


class BrollError(ValueError):
    """Bad arguments, a missing key or a provider failure. `code` is a stable machine-readable string."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def normalise_word(word):
    """Lower-case, strip Arabic diacritics and tatweel, drop leading/trailing punctuation."""
    w = str(word or "").strip().lower()
    w = _DIACRITICS.sub("", w).replace(_TATWEEL, "")
    return w.strip("\"'.,!?؟،:;()[]{}…«»")


def tokenise(text):
    return [t for t in (normalise_word(m.group(0)) for m in _WORD_RE.finditer(str(text or ""))) if t]


def is_stopword(word):
    return word in STOPWORDS_EN or word in STOPWORDS_AR


# ---- extraction --------------------------------------------------------------------------------------------------------------
def extract_keywords(text, max_terms=6, min_len=3):
    """Scored search terms from a piece of transcript: [{term, score, count}], best first. Deterministic."""
    tokens = [t for t in tokenise(text) if len(t) >= int(min_len)]
    if not tokens:
        return []
    counts = {}
    first = {}
    for i, t in enumerate(tokens):
        if is_stopword(t):
            continue
        counts[t] = counts.get(t, 0) + 1
        first.setdefault(t, i)
    for i in range(len(tokens) - 1):
        a, b = tokens[i], tokens[i + 1]
        if is_stopword(a) or is_stopword(b) or a == b:
            continue
        bigram = a + " " + b
        counts[bigram] = counts.get(bigram, 0) + 1
        first.setdefault(bigram, i)
    scored = []
    for term, n in counts.items():
        # frequency first, then a length bonus, then the earliest occurrence
        scored.append({"term": term, "score": round(n * (1.0 + 0.1 * len(term.split())), 4),
                       "count": n, "_first": first[term]})
    scored.sort(key=lambda s: (-s["score"], s["_first"], s["term"]))
    out = []
    used = set()
    for s in scored:
        if s["term"] in used:
            continue
        # drop a unigram that a chosen bigram already covers
        if " " not in s["term"] and any(s["term"] in t.split() for t in used):
            continue
        used.add(s["term"])
        out.append({"term": s["term"], "score": s["score"], "count": s["count"]})
        if len(out) >= int(max_terms):
            break
    return out


# ---- transcript -> cues ------------------------------------------------------------------------------------------------------
def cues_from_words(words, pause=0.6, max_words=7, max_cues=None):
    """A P24 word list -> [{start, end, text}] cue rows (a pause or a sentence end closes a cue)."""
    cues = []
    cur = []
    prev_end = None
    for w in words or []:
        try:
            start, end, text = float(w["start"]), float(w["end"]), str(w.get("text", ""))
        except (KeyError, TypeError, ValueError):
            continue
        gap = start - prev_end if prev_end is not None else 0.0
        if cur and (gap >= pause or len(cur) >= max_words):
            cues.append(cur)
            cur = []
        cur.append((start, end, text))
        prev_end = end
        if text.strip()[-1:] in (".", "!", "?", "؟", "،", "…"):
            cues.append(cur)
            cur = []
    if cur:
        cues.append(cur)
    out = [{"start": round(c[0][0], 3), "end": round(c[-1][1], 3), "text": " ".join(t for _, _, t in c)} for c in cues]
    return out[: int(max_cues)] if max_cues else out


def cues_from_srt(text):
    """SRT text -> [{start, end, text}] (tolerant: bad blocks are skipped, not fatal)."""
    out = []
    for block in re.split(r"\n\s*\n", str(text or "").replace("\r\n", "\n")):
        lines = [l for l in block.strip().split("\n") if l.strip() != ""]
        if len(lines) < 2:
            continue
        ts = next((l for l in lines if "-->" in l), None)
        if ts is None:
            continue
        try:
            a, b = [p.strip() for p in ts.split("-->")[:2]]
            start, end = _srt_time(a), _srt_time(b)
        except (ValueError, IndexError):
            continue
        body = " ".join(l for l in lines[lines.index(ts) + 1:]).strip()
        if body:
            out.append({"start": round(start, 3), "end": round(end, 3), "text": body})
    return out


def _srt_time(v):
    h, m, rest = v.split(":")
    s, _, ms = rest.replace(",", ".").partition(".")
    return int(h) * 3600 + int(m) * 60 + float(s) + (float("0." + ms) if ms else 0.0)


# ---- candidates --------------------------------------------------------------------------------------------------------------
def candidate(cid, thumb, preview_url, license, duration=None, source="", credit=""):
    """One search result. The license and the credit are required: a candidate without them is not usable."""
    if not license:
        raise BrollError("NO_LICENSE", "a b-roll candidate needs a license string")
    return {"id": str(cid), "thumb": str(thumb or ""), "preview_url": str(preview_url or ""),
            "license": str(license), "duration": float(duration) if duration is not None else None,
            "source": str(source or ""), "credit": str(credit or "")}


class LocalFolderProvider:
    """B-roll from a folder on disk: file names plus an optional tags.json ({"clip.mp4": ["laptop", "desk"]})."""

    name = "local"
    license = "local"

    def __init__(self, root, tags=None, extensions=(".mp4", ".mov", ".webm", ".m4v", ".jpg", ".png")):
        self.root = str(root)
        self.extensions = tuple(e.lower() for e in extensions)
        self.tags = dict(tags or {})
        if not self.tags:
            path = os.path.join(self.root, "tags.json")
            if os.path.isfile(path):
                try:
                    with open(path, encoding="utf-8") as f:
                        loaded = json.load(f)
                    if isinstance(loaded, dict):
                        self.tags = loaded
                except (OSError, ValueError):
                    self.tags = {}

    def _files(self):
        try:
            names = sorted(os.listdir(self.root))
        except OSError:
            return []
        return [n for n in names if n.lower().endswith(self.extensions)]

    def search(self, query, limit=5):
        terms = set(tokenise(query))
        if not terms:
            return []
        hits = []
        for name in self._files():
            hay = set(tokenise(os.path.splitext(name)[0]))
            for tag in self.tags.get(name, []) or []:
                hay |= set(tokenise(str(tag)))
            if not (terms & hay):
                continue
            score = len(terms & hay) / float(len(terms))
            hits.append((score, name))
        hits.sort(key=lambda h: (-h[0], h[1]))
        out = []
        for _score, name in hits[: int(limit)]:
            path = os.path.join(self.root, name)
            out.append(candidate(name, path, path, self.license, None, self.name, name))
        return out


class PexelsProvider:
    """Pexels video search. The key comes from the caller, a key file outside the repo, or PEXELS_API_KEY - never the repo."""

    name = "pexels"
    license = "Pexels License"
    ENDPOINT = "https://api.pexels.com/videos/search"

    def __init__(self, api_key=None, key_file=None, cache_dir=None, min_interval=1.0, ttl=86400, timeout=20,
                 opener=None, clock=None):
        key = api_key
        if not key and key_file:
            try:
                with open(key_file, encoding="utf-8") as f:
                    key = f.read().strip()
            except OSError:
                key = None
        if not key:
            key = os.environ.get("PEXELS_API_KEY")
        self.api_key = key or None
        self.cache_dir = str(cache_dir) if cache_dir else None
        self.min_interval = float(min_interval)
        self.ttl = float(ttl)
        self.timeout = float(timeout)
        self._opener = opener or urllib.request.urlopen
        self._clock = clock or time.time
        self._last = 0.0

    def _cache_path(self, query, limit):
        if not self.cache_dir:
            return None
        safe = re.sub(r"[^a-z0-9]+", "_", query.lower()).strip("_")[:60] or "query"
        return os.path.join(self.cache_dir, "broll_cache", "%s_%d.json" % (safe, int(limit)))

    def search(self, query, limit=5):
        path = self._cache_path(query, limit)
        if path and os.path.isfile(path):
            try:
                with open(path, encoding="utf-8") as f:
                    cached = json.load(f)
                if self._clock() - float(cached.get("at", 0)) <= self.ttl:
                    return [candidate(c.get("id"), c.get("thumb"), c.get("preview_url"), c.get("license"),
                                      c.get("duration"), c.get("source"), c.get("credit"))
                            for c in cached.get("candidates", [])]
            except (OSError, ValueError, TypeError):
                pass
        if not self.api_key:
            raise BrollError("NO_API_KEY", "Pexels needs an API key (PEXELS_API_KEY or key_file)")
        wait = self.min_interval - (self._clock() - self._last)
        if wait > 0:
            time.sleep(wait)
        url = "%s?%s" % (self.ENDPOINT, urllib.parse.urlencode({"query": query, "per_page": int(limit),
                                                                "orientation": "landscape"}))
        req = urllib.request.Request(url, headers={"Authorization": self.api_key, "Accept": "application/json"})
        try:
            with self._opener(req, timeout=self.timeout) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            raise BrollError("PROVIDER_HTTP", "Pexels answered %s" % e.code)
        except (urllib.error.URLError, OSError, ValueError) as e:
            raise BrollError("PROVIDER_FAILED", "Pexels could not be reached: %s" % e)
        self._last = self._clock()
        out = []
        for v in (data.get("videos") or [])[: int(limit)]:
            files = sorted(v.get("video_files") or [], key=lambda f: -(f.get("width") or 0))
            preview = files[0].get("link") if files else ""
            out.append(candidate(v.get("id", ""), v.get("image", ""), preview, self.license,
                                 v.get("duration"), self.name, str(v.get("user", {}).get("name", ""))))
        if path:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as f:
                json.dump({"at": self._clock(), "query": query, "candidates": out}, f, ensure_ascii=False, indent=1)
        return out


# ---- suggestion --------------------------------------------------------------------------------------------------------------
def suggest_broll(cues, provider, per_cue=3, max_terms=3, query_from="keywords"):
    """[{start, end, query, candidates}] for the cues that produced a usable query. `query_from` = 'keywords' | 'text'."""
    out = []
    for cue in cues or []:
        text = str(cue.get("text", ""))
        if query_from == "text":
            query = " ".join(text.split()[:6])
        else:
            terms = extract_keywords(text, max_terms=max_terms)
            query = " ".join(t["term"] for t in terms)
        if not query.strip():
            continue
        try:
            candidates = provider.search(query, per_cue)
        except BrollError:
            raise
        except Exception as e:                                  # a provider bug must not kill the whole suggestion
            candidates = []
        out.append({"start": float(cue.get("start", 0.0)), "end": float(cue.get("end", 0.0)),
                    "query": query, "candidates": list(candidates or [])})
    return out


def _check_pexels_url(url):
    parsed = urllib.parse.urlsplit(url)
    hostname = parsed.hostname or ""
    if (parsed.scheme != "https" or not (hostname == "pexels.com" or hostname.endswith(".pexels.com"))
            or parsed.username is not None or parsed.port not in (None, 443)):
        raise BrollError("BAD_CANDIDATE", "remote b-roll must come from HTTPS on Pexels")


class _PexelsRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        _check_pexels_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def download_broll(cand, cache_dir, fetch=None, now=None):
    """Save a candidate under <cache_dir>/broll/ and record its attribution. -> {file, record}.

    `fetch(url, dest)` can replace the download (the selftest passes a fake); the default writes the response body."""
    if not isinstance(cand, dict) or not cand.get("preview_url"):
        raise BrollError("BAD_CANDIDATE", "a candidate needs a preview_url")
    root = os.path.join(str(cache_dir), "broll")
    os.makedirs(root, exist_ok=True)
    name = re.sub(r"[^A-Za-z0-9._-]+", "_", "%s_%s" % (cand.get("source") or "broll", cand.get("id") or "clip"))
    url = str(cand["preview_url"])
    local = cand.get("source") == "local"
    ext = os.path.splitext(url if local else urllib.parse.urlparse(url).path)[1].lower() or ".mp4"
    if ext not in (".mp4", ".mov", ".webm", ".m4v", ".jpg", ".jpeg", ".png"):
        raise BrollError("BAD_CANDIDATE", "unsupported b-roll media type")
    key = hashlib.sha256(url.encode("utf-8")).hexdigest()[:16]
    dest = os.path.join(root, name[:96] + "_" + key + ext)
    if not os.path.isfile(dest) or os.path.getsize(dest) == 0:
        fd, tmp = tempfile.mkstemp(dir=root, suffix=".part")
        os.close(fd)
        try:
            if fetch is not None:
                fetch(url, tmp)
            elif local:
                if not os.path.isfile(url):
                    raise BrollError("BAD_CANDIDATE", "the original b-roll file is missing")
                shutil.copyfile(url, tmp)
            else:
                opener = urllib.request.build_opener(_PexelsRedirect())
                _check_pexels_url(url)
                req = urllib.request.Request(url, headers={"User-Agent": "mantegle/1"})
                with opener.open(req, timeout=60) as resp, open(tmp, "wb") as f:
                    remaining = 512 * 1024 * 1024
                    while chunk := resp.read(1024 * 1024):
                        remaining -= len(chunk)
                        if remaining < 0:
                            raise BrollError("DOWNLOAD_FAILED", "b-roll file is larger than 512 MB")
                        f.write(chunk)
            if os.path.getsize(tmp) == 0:
                raise BrollError("DOWNLOAD_FAILED", "b-roll file is empty")
            os.replace(tmp, dest)
        finally:
            if os.path.isfile(tmp):
                os.unlink(tmp)
    record = {"file": os.path.relpath(dest, root), "id": str(cand.get("id", "")), "source": cand.get("source", ""),
              "license": cand.get("license", ""), "credit": cand.get("credit", ""), "url": cand["preview_url"],
              "downloaded_at": float((now or time.time)())}
    path = os.path.join(root, "attribution.json")
    records = []
    if os.path.isfile(path):
        try:
            with open(path, encoding="utf-8") as f:
                loaded = json.load(f)
            records = loaded if isinstance(loaded, list) else []
        except (OSError, ValueError):
            records = []
    records = [r for r in records if r.get("id") != record["id"]] + [record]
    with open(path, "w", encoding="utf-8") as f:
        json.dump(records, f, ensure_ascii=False, indent=1)
    return {"file": dest, "record": record}


def read_attribution(cache_dir):
    path = os.path.join(str(cache_dir), "broll", "attribution.json")
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, list) else []
    except (OSError, ValueError):
        return []
