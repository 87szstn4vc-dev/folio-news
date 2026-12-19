#!/usr/bin/env python3
"""Collect headlines from the RSS/Atom feeds in feeds.json into data/news.json.

Standard library only. A feed that fails is logged and skipped, so one broken
source never stops the edition from being printed.
"""
import html
import json
import os
import re
import sys
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FEEDS_FILE = Path(os.environ.get("FEEDS_FILE", ROOT / "scripts" / "feeds.json"))
OUT_FILE = Path(os.environ.get("OUT_FILE", ROOT / "data" / "news.json"))
PER_CATEGORY = 240
PER_FEED = 20  # so every continent gets a fair share
SUMMARY_CHARS = 280
USER_AGENT = "Mozilla/5.0 (compatible; MagazineNewsReader/1.0)"

NS = {
    "atom": "http://www.w3.org/2005/Atom",
    "media": "http://search.yahoo.com/mrss/",
    "content": "http://purl.org/rss/1.0/modules/content/",
    "dc": "http://purl.org/dc/elements/1.1/",
    "rss1": "http://purl.org/rss/1.0/",
}
GNEWS_EDITIONS = {"US", "GB", "IN", "AU", "ZA", "NG", "KE", "SG", "NZ", "CA"}


def clean(text, limit=None):
    if not text:
        return ""
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(text)
    text = re.sub(r"\s+", " ", text).strip()
    if limit and len(text) > limit:
        text = text[:limit].rsplit(" ", 1)[0] + "…"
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


def find_image(node, description_html):
    for tag in ("media:content", "media:thumbnail"):
        for el in node.findall(tag, NS):
            url = el.get("url")
            if url and (el.get("medium") in (None, "image") or tag == "media:thumbnail"):
                return url
    for el in node.findall("media:group/media:content", NS):
        if el.get("url"):
            return el.get("url")
    enc = node.find("enclosure")
    if enc is not None and (enc.get("type") or "").startswith("image"):
        return enc.get("url")
    m = re.search(r'<img[^>]+src="([^"]+)"', description_html or "")
    return html.unescape(m.group(1)) if m else None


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
            desc = text_of(it, p + "description") or text_of(it, "content:encoded")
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


def feed_url(feed):
    if "url" in feed:
        return feed["url"]
    g = feed["gnews"]
    ed = g.get("ed", "US").upper()
    if ed not in GNEWS_EDITIONS:
        raise ValueError(f"unknown Google News edition {ed}")
    q = urllib.parse.quote(g["q"] + " when:3d")
    return f"https://news.google.com/rss/search?q={q}&hl=en-{ed}&gl={ed}&ceid={ed}:en"


def fetch(url):
    if url.startswith("file://"):
        return Path(url[7:]).read_bytes()
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.read()


def main():
    config = json.loads(FEEDS_FILE.read_text())
    stories, report = [], []
    for cat_id, cat in config["categories"].items():
        seen, cat_items = set(), []
        for feed in cat["feeds"]:
            try:
                items = [tidy_aggregated(i) for i in parse_feed(fetch(feed_url(feed)))]
                kept = [i for i in items if matches(i, feed.get("keywords"))]
                kept.sort(key=lambda i: i["published"] or "", reverse=True)
                kept = kept[:PER_FEED]
                report.append(f"OK   {cat_id:8} {feed.get('region', ''):14} {feed['source']:38} {len(kept)}/{len(items)}")
            except Exception as exc:  # keep going whatever happens
                report.append(f"FAIL {cat_id:8} {feed.get('region', ''):14} {feed['source']:38} {type(exc).__name__}: {exc}")
                continue
            for i in kept:
                key = i["title"].lower()
                if i["link"] in seen or key in seen:
                    continue
                seen.update((i["link"], key))
                cat_items.append({**i, "source": feed["source"], "category": cat_id,
                                  "region": feed.get("region", "Global")})
        cat_items.sort(key=lambda i: i["published"] or "", reverse=True)
        stories.extend(cat_items[:PER_CATEGORY])

    stories.sort(key=lambda i: i["published"] or "", reverse=True)
    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_text(json.dumps({
        "generated": datetime.now(timezone.utc).isoformat(),
        "categories": {k: v["label"] for k, v in config["categories"].items()},
        "regions": config.get("regions", []),
        "stories": stories,
    }, ensure_ascii=False, indent=1))
    print("\n".join(report))
    print(f"\nWrote {len(stories)} stories to {OUT_FILE}")
    if not stories:
        sys.exit("No stories collected: every feed failed.")


if __name__ == "__main__":
    main()
