#!/usr/bin/env python3
"""Fetch public Reddit listings/comments via Redlib mirrors and write same-origin JSON for the PWA.

Reddit blocks anonymous .json (403) and shut down RSS in Nov 2026. Redlib mirrors still serve
public pages to non-browser clients, but they do not send CORS headers and show a bot check to
browsers, so the browser cannot read them directly. This script runs in GitHub Actions and
publishes parsed JSON next to the app, which the browser can read from its own origin.
"""
import json, os, re, sys, time, html, datetime
import urllib.request, urllib.error, urllib.parse
from bs4 import BeautifulSoup, NavigableString, Tag

MIRRORS = ["https://redlib.hbubli.cc", "https://redlib.utilibre.org"]
MEDIA_BASE = "https://redlib.utilibre.org"  # serves images to browser user agents
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data")

SUBS = ["popular", "all", "news", "worldnews", "technology", "science", "askreddit", "funny",
        "pics", "videos", "gaming", "movies", "music", "todayilearned", "showerthoughts",
        "aww", "mildlyinteresting", "explainlikeimfive", "books", "food", "travel",
        "personalfinance", "bayarea", "sanfrancisco", "space", "history", "sports", "gadgets"]
SORTS_MAIN = [("hot", ""), ("new", ""), ("rising", ""), ("top", "day"), ("top", "week"),
              ("top", "month"), ("top", "year"), ("top", "all")]
SORTS_SUB = [("hot", ""), ("new", ""), ("top", "week")]
PAGES_MAIN = 3
COMMENT_POSTS_PER_FEED = 25
MAX_COMMENT_POSTS = 220

stats = {"ok": 0, "fail": 0, "comments": 0}
comment_queue = []
seen_posts = set()


def fetch(path, tries=3):
    last = None
    for attempt in range(tries):
        base = MIRRORS[attempt % len(MIRRORS)]
        url = base + urllib.parse.quote(path, safe="/?=&%:+,;@")
        req = urllib.request.Request(url, headers={"Accept": "text/html,*/*"})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                body = r.read().decode("utf-8", "replace")
            if "post_title" in body or 'class="comment"' in body or 'id="posts"' in body or "thread" in body:
                if "Making sure you" in body[:3000] or "Checking your browser" in body[:3000]:
                    raise RuntimeError("bot check")
                return body, base
            last = "unexpected body from " + base
        except Exception as e:  # noqa
            last = f"{base}: {e}"
        time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"fetch failed {path}: {last}")


def abs_media(u):
    if not u:
        return None
    u = html.unescape(u)
    if u.startswith("//"):
        return "https:" + u
    if u.startswith("/img/"):
        name = u[len("/img/"):]
        if "/" not in name and re.match(r"^[\w-]+\.(jpe?g|png|gif|webp)$", name, re.I):
            return "https://i.redd.it/" + name
        return MEDIA_BASE + u
    if u.startswith(("/preview/external-pre/", "/preview/pre/", "/thumb/")):
        # Redlib preview proxies show a bot check to browsers, and external-preview.redd.it
        # returns 403 for many of them, so keep a same-origin copy.
        return localize(u)
    if u.startswith("/"):
        return MEDIA_BASE + u
    return u


MEDIA_DIR = os.path.join(OUT, "media")


def shrink_to_jpeg(blob, dest):
    import io
    from PIL import Image
    im = Image.open(io.BytesIO(blob))
    im.seek(0)
    frame = im.convert("RGB")
    frame.thumbnail((640, 640))
    frame.save(dest, "JPEG", quality=78, optimize=True)

localized = {}


def localize(path):
    """Download a Redlib-proxied preview once and serve it from this site (same origin)."""
    clean = html.unescape(path).split("?")[0]
    if clean in localized:
        return localized[clean]
    name = re.sub(r"[^A-Za-z0-9._-]", "_", clean.strip("/").replace("/", "_"))
    name = os.path.splitext(name)[0] + ".jpg"  # stored as a small JPEG (first frame for GIFs)
    dest = os.path.join(MEDIA_DIR, name)
    rel = "data/media/" + name
    if not os.path.exists(dest):
        os.makedirs(MEDIA_DIR, exist_ok=True)
        for base in MIRRORS:
            try:
                req = urllib.request.Request(base + html.unescape(path), headers={"Accept": "image/*,*/*"})
                with urllib.request.urlopen(req, timeout=30) as r:
                    ctype = r.headers.get("Content-Type", "")
                    blob = r.read()
                if ctype.startswith("image/") and blob:
                    shrink_to_jpeg(blob, dest)
                    break
            except Exception:
                continue
    localized[clean] = rel if os.path.exists(dest) else None
    return localized[clean]


ALLOWED_TAGS = {"p", "a", "br", "strong", "em", "b", "i", "u", "s", "del", "code", "pre", "blockquote",
                "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "table", "thead", "tbody",
                "tr", "th", "td", "sup", "sub", "span", "div", "img", "figure", "figcaption", "details", "summary"}


def clean_html(node, base):
    if node is None:
        return ""
    frag = BeautifulSoup(str(node), "lxml")
    for bad in frag.find_all(["script", "style", "iframe", "object", "embed", "form", "input", "button", "svg"]):
        bad.decompose()
    for el in frag.find_all(True):
        if el.name not in ALLOWED_TAGS:
            el.unwrap()
            continue
        attrs = dict(el.attrs)
        el.attrs = {}
        if el.name == "a":
            href = attrs.get("href") or ""
            href = html.unescape(href)
            if href.startswith("/"):
                href = "https://www.reddit.com" + href if not href.startswith(("/img/", "/preview/", "/vid/", "/packaged/")) else (abs_media(href) or "")
            if re.match(r"^(https?:|mailto:)", href, re.I):
                el["href"] = href
            el["target"] = "_blank"
            el["rel"] = "noopener noreferrer"
        if el.name == "img":
            src = abs_media(attrs.get("src"))
            if src and src.startswith("http"):
                el["src"] = src
                el["loading"] = "lazy"
                if attrs.get("alt"):
                    el["alt"] = attrs["alt"]
            else:
                el.decompose()
    body = frag.body or frag
    return "".join(str(c) for c in body.children).strip()


def text_of(el):
    return re.sub(r"\s+", " ", el.get_text(" ", strip=True)) if el else ""


def parse_score(el):
    if not el:
        return ""
    t = el.get("title")
    if t and re.match(r"^-?\d+$", t.strip()):
        n = int(t)
        if abs(n) >= 1000:
            return f"{n/1000:.1f}k".replace(".0k", "k")
        return str(n)
    return text_of(el).replace("Upvotes", "").strip()


def parse_post(div, base):
    pid = div.get("id", "")
    header = div.find(class_="post_header")
    sub_a = div.find(class_="post_subreddit")
    auth_a = div.find(class_="post_author")
    created = div.find(class_="created")
    title_el = div.find(class_="post_title")
    flair_el = div.find(class_="post_flair")
    permalink = None
    title = ""
    if title_el:
        for a in title_el.find_all("a"):
            if "post_flair" in (a.get("class") or []):
                continue
            href = a.get("href", "")
            if "/comments/" in href:
                permalink = href
            title = text_of(a)
            break
        if not title:
            title = text_of(title_el)
            if flair_el:
                title = title.replace(text_of(flair_el), "", 1).strip()
    comments_a = div.find(class_="post_comments")
    if not permalink and comments_a:
        permalink = comments_a.get("href")
    if permalink:
        permalink = permalink.split("?")[0]
    if not pid and permalink:
        m = re.search(r"/comments/(\w+)", permalink)
        pid = m.group(1) if m else ""
    score_el = div.find(class_="post_score")
    body_el = div.find(class_="post_body")
    body_html = clean_html(body_el.find(class_="md") if body_el and body_el.find(class_="md") else None, base)

    post = {
        "id": pid,
        "title": title,
        "permalink": permalink or "",
        "subreddit": text_of(sub_a).replace("r/", "") if sub_a else "",
        "author": text_of(auth_a).replace("u/", "") if auth_a else "",
        "created": created.get("title", "") if created else "",
        "createdText": text_of(created),
        "score": parse_score(score_el),
        "numComments": (comments_a.get("title", "") if comments_a else "").replace(" comments", "") or text_of(comments_a).replace(" comments", ""),
        "flair": text_of(flair_el),
        "bodyHtml": body_html,
        "type": "text",
        "images": [],
        "video": None,
        "poster": None,
        "link": None,
        "domain": None,
        "thumb": None,
        "nsfw": bool(div.find(class_=re.compile("nsfw"))) or "nsfw" in " ".join(div.get("class") or []),
    }
    img_a = div.find("a", class_="post_media_image")
    video = div.find("video")
    gallery = div.find(class_="gallery")
    thumb_a = div.find("a", class_="post_thumbnail")
    if gallery:
        post["type"] = "gallery"
        for fig in gallery.find_all("figure"):
            a = fig.find("a")
            img = fig.find("img")
            src = (a.get("href") if a else None) or (img.get("src") if img else None)
            cap = text_of(fig.find("figcaption"))
            if src:
                post["images"].append({"src": abs_media(src), "caption": cap})
    elif img_a:
        post["type"] = "image"
        img = img_a.find("img")
        src = img_a.get("href") or (img.get("src") if img else None)
        post["images"].append({"src": abs_media(src), "caption": ""})
    elif video:
        post["type"] = "video"
        src = video.get("src") or ""
        post["video"] = abs_media(src)
        post["poster"] = abs_media(video.get("poster"))
        m = re.search(r"/(?:vid|packaged)/(\w+)/", src)
        if m:
            post["videoId"] = m.group(1)
    elif thumb_a:
        label = text_of(thumb_a.find("span"))
        href = html.unescape(thumb_a.get("href", ""))
        img = thumb_a.find("img")
        if img:
            post["thumb"] = abs_media(img.get("src"))
        if label == "gallery" or "/comments/" in href:
            post["type"] = "gallery"
        elif href.startswith("http"):
            post["type"] = "link"
            post["link"] = href
            post["domain"] = label or re.sub(r"^https?://(www\.)?", "", href).split("/")[0]
    if not post["thumb"] and post["images"]:
        post["thumb"] = post["images"][0]["src"]
    if not post["thumb"] and post["poster"]:
        post["thumb"] = post["poster"]
    return post


def parse_listing(doc, base):
    soup = BeautifulSoup(doc, "lxml")
    posts = []
    container = soup.find(id="posts") or soup
    for div in container.find_all("div", class_="post"):
        if "highlighted" in (div.get("class") or []):
            continue
        p = parse_post(div, base)
        if p["id"] and p["title"]:
            posts.append(p)
    after = None
    for a in soup.find_all("a"):
        href = a.get("href", "")
        if "after=" in href and text_of(a).upper().startswith("NEXT"):
            m = re.search(r"after=([^&]+)", href)
            after = m.group(1)
            break
    return posts, after


def parse_comment(div, post_author, base):
    author_a = div.find("a", class_="comment_author", recursive=True)
    classes = " ".join(author_a.get("class") or []) if author_a else ""
    author = text_of(author_a).replace("u/", "") if author_a else "[deleted]"
    score_el = div.find("p", class_="comment_score")
    created = None
    summary = div.find("summary", class_="comment_data")
    if summary:
        created = summary.find(class_="created")
    body = div.find("div", class_="comment_body")
    md = body.find(class_="md") if body else None
    c = {
        "id": div.get("data-comment-id") or div.get("id"),
        "author": author,
        "op": author.lower() == (post_author or "").lower() and author not in ("", "[deleted]"),
        "mod": "moderator" in classes or "mod" in classes.split(),
        "admin": "admin" in classes,
        "score": parse_score(score_el),
        "created": created.get("title", "") if created else "",
        "createdText": text_of(created),
        "bodyHtml": clean_html(md, base),
        "replies": [],
    }
    right = div.find("details", class_="comment_right")
    replies = right.find("blockquote", class_="replies", recursive=False) if right else None
    if replies is None and right:
        replies = right.find("blockquote", class_="replies")
    if replies:
        for child in replies.find_all("div", class_="comment", recursive=False):
            c["replies"].append(parse_comment(child, post_author, base))
        more = replies.find(class_=re.compile("more"))
        if more and text_of(more):
            c["more"] = text_of(more)
    return c


def parse_post_page(doc, base):
    soup = BeautifulSoup(doc, "lxml")
    div = soup.find("div", class_="post")
    if not div:
        return None
    post = parse_post(div, base)
    comments = []
    # Redlib wraps each top-level comment in its own div.thread
    for c in soup.find_all("div", class_="comment"):
        parent = c.parent
        if parent is not None and parent.name == "div" and "thread" in (parent.get("class") or []):
            comments.append(parse_comment(c, post["author"], base))
    return {"post": post, "comments": comments}


def write_json(rel, obj):
    path = os.path.join(OUT, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))


def feed_name(sub, sort, t, after=None):
    name = f"feed/{sub.lower()}/{sort}" + (f"_{t}" if sort == "top" and t else "")
    if after:
        name += f"__{after}"
    return name + ".json"


def build_feed(sub, sort, t, pages):
    after = None
    got = 0
    for page in range(pages):
        path = f"/r/{sub}/{sort}"
        q = []
        if sort == "top" and t:
            q.append(f"t={t}")
        if after:
            q.append(f"after={after}")
        if q:
            path += "?" + "&".join(q)
        try:
            doc, base = fetch(path)
        except Exception as e:
            print("FAIL", path, e, flush=True)
            stats["fail"] += 1
            return got
        posts, nxt = parse_listing(doc, base)
        if not posts:
            print("EMPTY", path, flush=True)
            stats["fail"] += 1
            return got
        write_json(feed_name(sub, sort, t, after), {
            "subreddit": sub, "sort": sort, "t": t, "after": nxt,
            "fetchedAt": datetime.datetime.now(datetime.UTC).isoformat(timespec="seconds"),
            "source": base, "posts": posts,
        })
        stats["ok"] += 1
        got += 1
        for p in posts[:COMMENT_POSTS_PER_FEED]:
            if p["permalink"] and p["id"] not in seen_posts:
                seen_posts.add(p["id"])
                comment_queue.append(p)
        if not nxt:
            return got
        after = nxt
        time.sleep(0.8)
    return got


def build_comments():
    n = 0
    for p in comment_queue[:MAX_COMMENT_POSTS]:
        try:
            doc, base = fetch(p["permalink"])
            data = parse_post_page(doc, base)
        except Exception as e:
            print("FAIL comments", p["permalink"], e, flush=True)
            stats["fail"] += 1
            continue
        if not data:
            stats["fail"] += 1
            continue
        data["fetchedAt"] = datetime.datetime.now(datetime.UTC).isoformat(timespec="seconds")
        data["source"] = base
        write_json(f"post/{p['id']}.json", data)
        stats["comments"] += 1
        n += 1
        time.sleep(0.7)
    return n


def main():
    quick = "--quick" in sys.argv
    os.makedirs(OUT, exist_ok=True)
    feeds = []
    for sub in (SUBS[:3] if quick else SUBS):
        sorts = SORTS_MAIN if sub in ("popular", "all") else SORTS_SUB
        for sort, t in sorts:
            pages = PAGES_MAIN if sub in ("popular", "all") and sort in ("hot", "new") else 1
            if quick:
                pages = 1
            if build_feed(sub, sort, t, pages):
                feeds.append(feed_name(sub, sort, t)[:-5])
            time.sleep(0.6)
    build_comments()
    index = {
        "updatedAt": datetime.datetime.now(datetime.UTC).isoformat(timespec="seconds"),
        "feeds": sorted(feeds),
        "posts": sorted(f[:-5] for f in os.listdir(os.path.join(OUT, "post"))) if os.path.isdir(os.path.join(OUT, "post")) else [],
        "stats": stats,
    }
    # keep previously cached posts listed
    write_json("index.json", index)
    print("DONE", json.dumps(stats), "feeds", len(feeds), flush=True)
    if stats["ok"] == 0:
        sys.exit(1)


if __name__ == "__main__":
    main()
