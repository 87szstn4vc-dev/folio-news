#!/usr/bin/env python3
"""Collect headlines from the RSS/Atom feeds in feeds.json into data/news.json.

Standard library only. A feed that fails is logged and skipped, so one broken
source never stops the edition from being printed.
"""
import html
import html.parser
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FEEDS_FILE = Path(os.environ.get("FEEDS_FILE", ROOT / "scripts" / "feeds.json"))
OUT_FILE = Path(os.environ.get("OUT_FILE", ROOT / "data" / "news.json"))
RATES_FILE = os.environ.get("RATES_FILE")  # for local testing only
GUARDIAN_KEY = os.environ.get("GUARDIAN_API_KEY", "").strip()
GUARDIAN_FILE = os.environ.get("GUARDIAN_FILE")  # for local testing only
# One API call per group each run: 3 calls an hour, 72 a day.
GUARDIAN_SECTIONS = {  # section query -> (Folio category, source name)
    "sport|football": ("sport", "The Guardian Sport"),
    "culture|film|music|books|artanddesign|stage|tv-and-radio": ("culture", "The Guardian Culture"),
    "law": ("legal", "The Guardian Law"),
}
PER_CATEGORY = 240
PER_FEED = 20          # so every continent gets a fair share
MAX_AGE_DAYS = 5       # older stories are dropped
SIMILAR = 0.6          # headline word overlap at which two stories count as the same
MAX_ALSO = 6           # extra publishers listed on a merged story
SUMMARY_CHARS = 600   # a short excerpt for the story panel, never the whole article
USER_AGENT = "Mozilla/5.0 (compatible; FolioNewsReader/1.0)"

# Currency pairs shown in the Forex section: (label, ISO code, USD is the base?)
PAIRS = [
    ("EUR/USD", "EUR", False), ("GBP/USD", "GBP", False), ("USD/JPY", "JPY", True),
    ("USD/CHF", "CHF", True), ("AUD/USD", "AUD", False), ("USD/CAD", "CAD", True),
    ("NZD/USD", "NZD", False), ("USD/CNY", "CNY", True), ("USD/INR", "INR", True),
    ("USD/ZAR", "ZAR", True), ("USD/BRL", "BRL", True), ("USD/MXN", "MXN", True),
]
RATE_HOSTS = ["https://api.frankfurter.dev/v1", "https://api.frankfurter.app"]

NS = {
    "atom": "http://www.w3.org/2005/Atom",
    "media": "http://search.yahoo.com/mrss/",
    "content": "http://purl.org/rss/1.0/modules/content/",
    "dc": "http://purl.org/dc/elements/1.1/",
    "rss1": "http://purl.org/rss/1.0/",
}
GNEWS_EDITIONS = {"US", "GB", "IN", "AU", "ZA", "NG", "KE", "SG", "NZ", "CA"}
STOPWORDS = set("a an the of to in on for and or with at by from as is are was were be after over into says say new vs".split())


def clean(text, limit=None):
    if not text:
        return ""
    text = re.sub(r"(?is)<(script|style|figure|figcaption)\b.*?</\1>", " ", text)
    text = re.sub(r"(?i)</p>|<br\s*/?>", "\n", text)
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(text)
    text = re.sub(r"(?i)\s*the post .{1,200}? appeared first on .{2,120}?\.?\s*$", "", text)  # WordPress footer
    text = re.sub(r"(?i)\s*(continue reading|read more)\.*\s*$", "", text)
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    text = re.sub(r"\s*\n\s*", "\n", text).strip()
    text = re.sub(r"\n{2,}", "\n", text)
    if limit and len(text) > limit:
        cut = text[:limit]
        end = max(cut.rfind(". "), cut.rfind(".\n"))
        text = cut[: end + 1] if end > limit * 0.5 else cut.rsplit(" ", 1)[0] + "…"
    return text


def parse_date(value):
    if not value:
        return None
    value = value.strip()
    try:
        dt = parsedate_to_datetime(value)
    except (TypeError, ValueError):
        try:
            dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat()


def sharpen(url):
    """Ask for a bigger version of images whose size is in the URL."""
    if not url:
        return url
    # BBC: .../ace/standard/240/... -> 976 pixels wide
    url = re.sub(r"(ichef\.bbci\.co\.uk/(?:ace/(?:standard|ws)|news))/\d{2,3}/", r"\1/976/", url)
    return url


def find_image(node, description_html):
    """Pick the widest image the item offers."""
    best, best_w = None, -1
    for el in node.findall(".//media:content", NS) + node.findall(".//media:thumbnail", NS):
        url = el.get("url")
        if not url or el.get("medium") not in (None, "image"):
            continue
        if el.get("type", "image").split("/")[0] not in ("image", ""):
            continue
        w = int(el.get("width") or 0)
        if w > best_w:
            best, best_w = url, w
    if not best:
        enc = node.find("enclosure")
        if enc is not None and (enc.get("type") or "").startswith("image"):
            best = enc.get("url")
    if not best:
        m = re.search(r'<img[^>]+src="([^"]+)"', description_html or "")
        best = html.unescape(m.group(1)) if m else None
    return sharpen(best)


def text_of(node, path):
    el = node.find(path, NS)
    return el.text if el is not None and el.text else ""


def parse_feed(xml_bytes):
    root = ET.fromstring(xml_bytes)
    items = []
    if root.tag.endswith("feed"):  # Atom
        for e in root.findall("atom:entry", NS):
            link = ""
            for l in e.findall("atom:link", NS):
                if l.get("rel") in (None, "alternate"):
                    link = l.get("href", "")
                    break
            desc = text_of(e, "atom:summary") or text_of(e, "atom:content")
            items.append({
                "title": clean(text_of(e, "atom:title")),
                "link": link,
                "summary": clean(desc, SUMMARY_CHARS),
                "published": parse_date(text_of(e, "atom:published") or text_of(e, "atom:updated")),
                "image": find_image(e, desc),
            })
    else:  # RSS 2.0, or RSS 1.0 (RDF) where every tag is namespaced
        rdf = root.find("rss1:item", NS) is not None
        p = "rss1:" if rdf else ""
        for it in (root.findall("rss1:item", NS) if rdf else root.iter("item")):
            desc = text_of(it, p + "description")
            body = text_of(it, "content:encoded")
            if body and len(clean(desc)) < 200:
                desc = body  # only an excerpt of it is kept (SUMMARY_CHARS)
            src = it.find("source")
            items.append({
                "title": clean(text_of(it, p + "title")),
                "link": (text_of(it, p + "link") or text_of(it, "guid")).strip(),
                "summary": clean(desc, SUMMARY_CHARS),
                "published": parse_date(text_of(it, "pubDate") or text_of(it, "dc:date")),
                "image": find_image(it, desc),
                "publisher": clean(src.text) if src is not None and src.text else "",
            })
    return [i for i in items if i["title"] and i["link"]]


def matches(item, keywords):
    if not keywords:
        return True
    hay = f" {item['title']} {item['summary']} ".lower()
    return any(re.search(r"\b" + re.escape(k.lower()) + r"\b", hay) for k in keywords)


def tidy_aggregated(item):
    """Google News style: title ends with ' - Publisher' and the summary only repeats the title."""
    pub = item.get("publisher")
    if pub and item["title"].endswith(" - " + pub):
        item["title"] = item["title"][: -len(pub) - 3].rstrip()
    if pub:
        item["summary"] = ""
    return item


def fresh(item, cutoff):
    return not item["published"] or item["published"] >= cutoff


def words(title):
    return {w for w in re.findall(r"[a-z0-9]+", title.lower()) if w not in STOPWORDS and len(w) > 1}


def quality(item):
    """Which copy of a duplicated story to keep: full text first, then photo, summary, newest."""
    return (bool(item.get("body")), bool(item.get("image")), bool(item.get("summary")), item.get("published") or "")


def merge_duplicates(items):
    """Fold stories with near-identical headlines into one, remembering the other publishers."""
    groups = []  # [(word set, [items])]
    for it in items:
        w = words(it["title"])
        for gw, members in groups:
            if w and gw and len(w & gw) / len(w | gw) >= SIMILAR:
                members.append(it)
                break
        else:
            groups.append((w, [it]))
    merged = []
    for _, members in groups:
        members.sort(key=quality, reverse=True)
        lead = dict(members[0])
        if not lead.get("image"):
            lead["image"] = next((m["image"] for m in members if m.get("image")), None)
        if not lead.get("summary"):
            lead["summary"] = next((m["summary"] for m in members if m.get("summary")), "")
        lead["published"] = max((m["published"] or "" for m in members), default="") or None
        lead_pub = lead.get("publisher") or lead["source"]
        also, names = [], {lead_pub}
        for m in members[1:]:
            name = m.get("publisher") or m["source"]
            if name not in names:
                names.add(name)
                also.append({"publisher": name, "link": m["link"]})
        if also:
            lead["also"] = also[:MAX_ALSO]
        merged.append(lead)
    return merged


def feed_url(feed):
    if "url" in feed:
        return feed["url"]
    g = feed["gnews"]
    ed = g.get("ed", "US").upper()
    if ed not in GNEWS_EDITIONS:
        raise ValueError(f"unknown Google News edition {ed}")
    q = urllib.parse.quote(g["q"] + " when:3d")
    return f"https://news.google.com/rss/search?q={q}&hl=en-{ed}&gl={ed}&ceid={ed}:en"


_last_gnews = [0.0]


def fetch(url, tries=3):
    if url.startswith("file://"):
        return Path(url[7:]).read_bytes()
    if "news.google.com" in url:  # be gentle: at most one Google News request every 2 seconds
        wait = 2.0 - (time.monotonic() - _last_gnews[0])
        if wait > 0:
            time.sleep(wait)
        _last_gnews[0] = time.monotonic()
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    for attempt in range(tries):
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                return r.read()
        except urllib.error.HTTPError as exc:
            if exc.code in (429, 503) and attempt < tries - 1:
                retry = exc.headers.get("Retry-After", "")
                time.sleep(min(int(retry), 60) if retry.isdigit() else 15 * (attempt + 1))
                continue
            raise


def fetch_rates():
    """Daily reference rates (European Central Bank, via Frankfurter) for the last ~2 weeks."""
    codes = ",".join(c for _, c, _ in PAIRS)
    start = (datetime.now(timezone.utc) - timedelta(days=16)).date().isoformat()
    if RATES_FILE:
        data = json.loads(Path(RATES_FILE).read_text())
    else:
        last = None
        for host in RATE_HOSTS:
            try:
                data = json.loads(fetch(f"{host}/{start}..?from=USD&to={codes}"))
                break
            except Exception as exc:
                last = exc
        else:
            raise last
    days = sorted(data["rates"])
    out = []
    for label, code, usd_base in PAIRS:
        series = [data["rates"][d][code] for d in days if code in data["rates"][d]]
        if not usd_base:
            series = [1 / v for v in series]
        if len(series) < 2:
            continue
        now, prev = series[-1], series[-2]
        out.append({
            "pair": label,
            "rate": round(now, 4 if now < 20 else 2),
            "change": round((now - prev) / prev * 100, 2),
            "history": [round(v, 5) for v in series],
        })
    return {"date": days[-1], "source": "European Central Bank reference rates", "pairs": out}


class _Sanitizer(html.parser.HTMLParser):
    """Rebuild article HTML from scratch, keeping only plain text-formatting tags."""
    KEEP = {"p", "h2", "h3", "blockquote", "ul", "ol", "li", "strong", "b", "em", "i", "br", "a"}
    DROP = {"script", "style", "figure", "aside", "iframe", "noscript", "video", "audio", "form", "svg", "gu-atom", "picture"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out, self.skip = [], 0

    def handle_starttag(self, tag, attrs):
        if tag in self.DROP:
            self.skip += 1
        elif not self.skip and tag in self.KEEP:
            if tag == "a":
                href = dict(attrs).get("href") or ""
                if re.match(r"^https?://", href):
                    self.out.append(f'<a href="{html.escape(href, quote=True)}" target="_blank" rel="noopener">')
                else:
                    self.out.append("<a>")
            else:
                self.out.append(f"<{tag}>")

    def handle_endtag(self, tag):
        if tag in self.DROP:
            self.skip = max(0, self.skip - 1)
        elif not self.skip and tag in self.KEEP and tag != "br":
            self.out.append(f"</{tag}>")

    def handle_data(self, data):
        if not self.skip:
            self.out.append(html.escape(data, quote=False))


def sanitize(body_html):
    s = _Sanitizer()
    s.feed(body_html or "")
    s.close()
    out = "".join(s.out)
    return re.sub(r"<p>\s*</p>", "", out).strip()


def url_key(url):
    return (url or "").split("?")[0].split("#")[0].rstrip("/")


def guardian_articles():
    """Full article text for recent Guardian stories, from the Guardian's own API. Fetched fresh every run."""
    batches = []  # (category, source, results)
    if GUARDIAN_FILE:
        data = json.loads(Path(GUARDIAN_FILE).read_text())
        batches = [(b["category"], b["source"], b["results"]) for b in data["batches"]]
    elif not GUARDIAN_KEY:
        return {}, "skipped (no GUARDIAN_API_KEY secret set)"
    else:
        for section, (cat, source) in GUARDIAN_SECTIONS.items():
            q = urllib.parse.urlencode({"section": section, "show-fields": "body,byline,trailText,thumbnail",
                                        "page-size": 50, "order-by": "newest", "api-key": GUARDIAN_KEY})
            batches.append((cat, source, json.loads(fetch(f"https://content.guardianapis.com/search?{q}"))["response"]["results"]))
    found = {}
    for cat, source, results in batches:
        for r in results:
            f = r.get("fields") or {}
            body = sanitize(f.get("body"))
            if len(body) <= 200:
                continue
            found[url_key(r.get("webUrl"))] = {
                "body": body, "byline": clean(f.get("byline")),
                # used when the story is not already in Folio from the RSS feeds
                "title": clean(r.get("webTitle")), "link": r.get("webUrl"),
                "summary": clean(f.get("trailText"), SUMMARY_CHARS),
                "published": parse_date(r.get("webPublicationDate")),
                "image": f.get("thumbnail"), "category": cat, "source": source,
            }
    return found, f"{len(found)} full articles"


def main():
    config = json.loads(FEEDS_FILE.read_text())
    cutoff = (datetime.now(timezone.utc) - timedelta(days=MAX_AGE_DAYS)).isoformat()
    stories, report = [], []
    try:
        articles, note = guardian_articles()
        report.append(f"OK   guardian {note}")
    except Exception as exc:
        articles = {}
        hint = " (the key was rejected: check it was copied exactly and is activated)" if "401" in str(exc) or "403" in str(exc) else ""
        report.append(f"FAIL guardian {type(exc).__name__}: {str(exc).replace(GUARDIAN_KEY, '***') if GUARDIAN_KEY else exc}{hint}")
    used = set()
    for cat_id, cat in config["categories"].items():
        seen, cat_items = set(), []
        for feed in cat["feeds"]:
            try:
                items = [tidy_aggregated(i) for i in parse_feed(fetch(feed_url(feed)))]
                kept = [i for i in items if matches(i, feed.get("keywords")) and fresh(i, cutoff)]
                kept.sort(key=lambda i: i["published"] or "", reverse=True)
                kept = kept[:PER_FEED]
                report.append(f"OK   {cat_id:8} {feed.get('region', ''):14} {feed['source']:38} {len(kept)}/{len(items)}")
            except Exception as exc:  # keep going whatever happens
                report.append(f"FAIL {cat_id:8} {feed.get('region', ''):14} {feed['source']:38} {type(exc).__name__}: {exc}")
                continue
            for i in kept:
                if i["link"] in seen:
                    continue
                seen.add(i["link"])
                cat_items.append({**i, "source": feed["source"], "category": cat_id,
                                  "region": feed.get("region", "Global")})
        # Guardian full text: attach to stories already here, then add the rest as stories of their own
        matched = added = 0
        for st in cat_items:
            a = articles.get(url_key(st["link"]))
            if a:
                st.update(body=a["body"], byline=a["byline"], body_from="The Guardian")
                used.add(url_key(st["link"])); matched += 1
        for key, a in articles.items():
            if a["category"] != cat_id or key in used or not a["title"] or not fresh(a, cutoff):
                continue
            used.add(key); added += 1
            cat_items.append({"title": a["title"], "link": a["link"], "summary": a["summary"],
                              "published": a["published"], "image": a["image"], "publisher": "",
                              "source": a["source"], "category": cat_id, "region": "Europe",
                              "body": a["body"], "byline": a["byline"], "body_from": "The Guardian"})
        if articles:
            report.append(f"     {cat_id:8} guardian full text: {matched} matched, {added} added")
        before = len(cat_items)
        cat_items = merge_duplicates(cat_items)
        report.append(f"     {cat_id:8} merged {before - len(cat_items)} duplicate stories")
        cat_items.sort(key=lambda i: i["published"] or "", reverse=True)
        stories.extend(cat_items[:PER_CATEGORY])

    try:
        rates = fetch_rates()
        report.append(f"OK   rates    {len(rates['pairs'])} pairs, {rates['date']}")
    except Exception as exc:
        rates = None
        report.append(f"FAIL rates    {type(exc).__name__}: {exc}")

    stories.sort(key=lambda i: i["published"] or "", reverse=True)
    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_text(json.dumps({
        "generated": datetime.now(timezone.utc).isoformat(),
        "categories": {k: v["label"] for k, v in config["categories"].items()},
        "regions": config.get("regions", []),
        "rates": rates,
        "stories": stories,
    }, ensure_ascii=False, indent=1))
    print("\n".join(report))
    print(f"\nWrote {len(stories)} stories to {OUT_FILE}")
    if not stories:
        sys.exit("No stories collected: every feed failed.")


if __name__ == "__main__":
    main()
