"""Merge a bounded Siki/ChMate sync snapshot into the active Siki profile."""
from __future__ import annotations

import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import tempfile
from urllib.parse import urlsplit

from siki_export import DOMAIN, MAX_OUTPUT_BYTES, MAX_ROWS, thread_url

FORMAT = "siki-haiagaru-sync"
VERSION = 2
MAX_INPUT_BYTES = 8 * 1024 * 1024
OUTPUT_NAME = "siki-sync-data.v2.json"
PENDING_BOOKMARKS = "siki-pending-bookmarks.v2.json"
ORIGIN_STATE = "siki-origin-state.v1.json"
ORIGIN_LOCAL = "siki-origin-local.v1.json"
FLAT_THREAD_PATH = re.compile(r"^/(test|bbs)/read\.cgi/([A-Za-z0-9_-]+)/([0-9]{1,18})(?:/[0-9]+)?/?$")
THREAD_PATH = re.compile(r"^/(test|bbs)/read\.cgi/([A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)?)/([0-9]{1,18})(?:/[0-9]+)?/?$")


def integer(value, minimum=0, maximum=253402300799999):
    return value if type(value) is int and minimum <= value <= maximum else None


def canonical_thread_url(raw: object) -> str | None:
    url = thread_url(raw)
    if not url:
        return None
    parts = urlsplit(url)
    host = parts.hostname
    machi = host == "machi.to" or host.endswith(".machi.to")
    pattern = FLAT_THREAD_PATH if parts.path.startswith("/test/") or machi else THREAD_PATH
    match = pattern.fullmatch(parts.path)
    if not match:
        return None
    if (match[1] == "test") != ("/" not in match[2]) and not (machi and "/" not in match[2]):
        return None
    if host.endswith(".5ch.net"):
        host = host[:-4] + ".io"
    return parts._replace(scheme="https" if host.endswith(".5ch.io") else parts.scheme, netloc=host,
                          path=f"/{match[1]}/read.cgi/{match[2]}/{int(match[3])}/").geturl()


def normalize_document(raw: bytes) -> dict:
    if not raw or len(raw) > MAX_INPUT_BYTES:
        raise ValueError("sync file size is outside the allowed range")
    doc = json.loads(raw.decode("utf-8"))
    if not isinstance(doc, dict):
        raise ValueError("sync file format is invalid")
    if doc.get("format") == FORMAT and doc.get("version") == VERSION:
        rows = doc.get("threads")
        if not isinstance(rows, list) or len(rows) > MAX_ROWS:
            raise ValueError("sync rows are invalid")
    elif doc.get("format") == "siki-haiagaru-reading-history" and doc.get("version") == 1:
        legacy = doc.get("entries")
        if not isinstance(legacy, list) or len(legacy) > MAX_ROWS:
            raise ValueError("legacy history rows are invalid")
        rows = [{"url": e.get("url"), "title": e.get("title", ""),
                 "lastOpenedAtMs": e.get("updatedAtMs", 0), "bookmarkStar": 0,
                 "readCount": -1, "positionUpdatedAtMs": 0}
                for e in legacy if isinstance(e, dict)]
    else:
        raise ValueError("sync format is not supported")

    result = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        url = canonical_thread_url(row.get("url"))
        if not url:
            continue
        title = row.get("title", "")
        if not isinstance(title, str):
            title = ""
        title = re.sub(r"[\x00-\x1f\x7f]", " ", title).strip()[:512]
        opened = integer(row.get("lastOpenedAtMs")) or 0
        star = integer(row.get("bookmarkStar"), 0, 5)
        read_count = integer(row.get("readCount"), -1, 2_147_483_647)
        position_at = integer(row.get("positionUpdatedAtMs")) or 0
        candidate = {"url": url, "title": title, "lastOpenedAtMs": opened,
                     "bookmarkStar": star or 0, "readCount": read_count if read_count is not None else -1,
                     "positionUpdatedAtMs": position_at}
        result[url] = merge_row(result.get(url), candidate)
    return {"format": FORMAT, "version": VERSION, "createdAtMs": integer(doc.get("createdAtMs")) or 0,
            "threads": sorted(result.values(), key=lambda row: row["url"])}


def merge_row(a: dict | None, b: dict) -> dict:
    if a is None:
        return dict(b)
    result = dict(a)
    if b["lastOpenedAtMs"] > a["lastOpenedAtMs"]:
        result["lastOpenedAtMs"] = b["lastOpenedAtMs"]
        if b["title"]:
            result["title"] = b["title"]
    elif not result["title"] and b["title"]:
        result["title"] = b["title"]
    # Favorite state is additive: an automatic sync never removes local favorites.
    result["bookmarkStar"] = max(a["bookmarkStar"], b["bookmarkStar"])
    if b["readCount"] >= 0 and (a["readCount"] < 0 or b["positionUpdatedAtMs"] > a["positionUpdatedAtMs"]):
        result["readCount"] = b["readCount"]
        result["positionUpdatedAtMs"] = b["positionUpdatedAtMs"]
    elif b["positionUpdatedAtMs"] == a["positionUpdatedAtMs"] and b["readCount"] >= 0:
        result["readCount"] = max(a["readCount"], b["readCount"])
    return result


def merge_documents(*documents: dict) -> dict:
    rows = {}
    for doc in documents:
        for row in doc.get("threads", []):
            rows[row["url"]] = merge_row(rows.get(row["url"]), row)
    return {"format": FORMAT, "version": VERSION, "createdAtMs": max(
        [doc.get("createdAtMs", 0) for doc in documents] + [0]),
        "threads": sorted(rows.values(), key=lambda row: row["url"])}


def encode_document(doc: dict) -> bytes:
    normalized = normalize_document(json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode())
    normalized["createdAtMs"] = __import__("time").time_ns() // 1_000_000
    data = (json.dumps(normalized, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
    if len(data) > MAX_OUTPUT_BYTES:
        raise ValueError("sync file size exceeds the limit")
    return data


def safe_write(path: Path, data: bytes) -> None:
    if path.is_symlink():
        raise ValueError("refusing to replace a symbolic link")
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".siki-sync-", suffix=".tmp", delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def high_water_rows(*documents: dict) -> dict:
    rows = {}
    for doc in documents:
        for row in doc["threads"]:
            old = rows.get(row["url"])
            if old is None:
                rows[row["url"]] = dict(row)
            else:
                for key in ("lastOpenedAtMs", "bookmarkStar", "readCount", "positionUpdatedAtMs"):
                    old[key] = max(old[key], row[key])
    return rows


def origin_delta(local: dict, baseline: dict, remote: dict, own: dict) -> dict:
    """Record only local advances beyond previously known and incoming values."""
    known = high_water_rows(baseline, remote)
    result = {row["url"]: row for row in own["threads"]}
    for row in local["threads"]:
        before = known.get(row["url"], {})
        opened = row["lastOpenedAtMs"] if row["lastOpenedAtMs"] > before.get("lastOpenedAtMs", 0) else 0
        star = row["bookmarkStar"] if row["bookmarkStar"] > before.get("bookmarkStar", 0) else 0
        read = row["readCount"] if row["readCount"] > before.get("readCount", -1) else -1
        if opened or star or read >= 0:
            delta = dict(row, lastOpenedAtMs=opened, bookmarkStar=star, readCount=read,
                         positionUpdatedAtMs=row["positionUpdatedAtMs"] if read >= 0 else 0)
            result[row["url"]] = merge_row(result.get(row["url"]), delta)
            # Own position source must retain even a count increase without a native timestamp change.
            if read >= 0 and result[row["url"]]["readCount"] < read:
                result[row["url"]].update(readCount=read, positionUpdatedAtMs=row["positionUpdatedAtMs"])
    return dict(own, threads=sorted(result.values(), key=lambda row: row["url"]))


def update_origin_state(exchange: Path, local: dict, remote: dict) -> None:
    """Persist the baseline before applying remote rows, so retries cannot echo imports."""
    import uuid
    file = exchange / ORIGIN_STATE
    empty = {"format": FORMAT, "version": VERSION, "createdAtMs": 0, "threads": []}
    if file.exists():
        if file.is_symlink() or not file.is_file() or file.stat().st_size > MAX_INPUT_BYTES * 2 + 4096:
            raise ValueError("unsafe origin state")
        state = json.loads(file.read_text(encoding="utf8"))
        device = state["device"]
        if not re.fullmatch(r"[0-9a-f]{32}", device):
            raise ValueError("invalid origin device")
        baseline = normalize_document(json.dumps(state["baseline"], ensure_ascii=False).encode())
        own = normalize_document(json.dumps(state["own"], ensure_ascii=False).encode())
        own = origin_delta(local, baseline, remote, own)
    else:
        # Existing merged history cannot be attributed to either device.
        device = uuid.uuid4().hex
        baseline = empty
        own = empty
    next_baseline = dict(empty, threads=sorted(high_water_rows(baseline, local, remote).values(),
                                               key=lambda row: row["url"]))
    if len(next_baseline["threads"]) > MAX_ROWS or len(own["threads"]) > MAX_ROWS:
        raise ValueError("origin history limit exceeded")
    encoded = encode_document(own)
    state = dict(device=device, baseline=next_baseline, own=own)
    data = json.dumps(state, ensure_ascii=False, separators=(",", ":")).encode()
    if len(data) > MAX_INPUT_BYTES * 2 + 4096:
        raise ValueError("origin state size exceeded")
    safe_write(file, data)
    safe_write(exchange / ORIGIN_LOCAL, encoded)


def canonical_board_url(raw) -> str | None:
    if not isinstance(raw, str) or len(raw) > 2048:
        return None
    try:
        parts = urlsplit(raw)
        host = parts.hostname
        if (parts.scheme not in ("http", "https") or not host or not DOMAIN.fullmatch(host)
                or parts.username or parts.password or parts.port or parts.query or parts.fragment
                or not re.fullmatch(r"/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)?/?", parts.path)):
            return None
        if host.endswith(".5ch.net"):
            host = host[:-4] + ".io"
        return parts._replace(scheme="https" if host.endswith(".5ch.io") else parts.scheme,
                              netloc=host, path=parts.path.rstrip("/") + "/").geturl()
    except ValueError:
        return None


def bookmark_docs(profile: Path, kind="thread") -> list[dict]:
    # Siki 0.43.14 stores current favorite documents in SQLite.
    sqlite = profile / "bookmark.sqlite"
    legacy = profile / "bookmark.db"
    if sqlite.is_file() and not sqlite.is_symlink():
        if sqlite.stat().st_size > 64 * 1024 * 1024:
            raise ValueError("Siki bookmark database exceeds the limit")
        with closing(sqlite3.connect(sqlite.as_uri() + "?mode=ro", uri=True, timeout=2)) as db:
            db.execute("PRAGMA query_only=ON")
            documents = [row[0] for row in db.execute(
                "SELECT document FROM bookmark_documents LIMIT ?", (MAX_ROWS,))]
    elif legacy.is_file() and not legacy.is_symlink() and legacy.stat().st_size <= MAX_INPUT_BYTES:
        with legacy.open("r", encoding="utf-8") as stream:
            from itertools import islice
            documents = list(islice(stream, MAX_ROWS))
    else:
        return []
    rows = []
    for text in documents:
        try:
            row = json.loads(text)
        except (json.JSONDecodeError, RecursionError):
            continue
        if not isinstance(row, dict) or row.get("type") != kind or row.get("$$deleted"):
            continue
        url = (canonical_board_url if kind == "board" else canonical_thread_url)(row.get("location"))
        if not url:
            continue
        star = integer(row.get("star"), 0, 5) or 0
        if not star:
            continue
        rows.append({"url": url, "title": str(row.get("title") or row.get("original") or "")[:512],
                     "lastOpenedAtMs": 0, "bookmarkStar": star,
                     "readCount": -1, "positionUpdatedAtMs": 0})
    return rows


def read_profile(profile: Path) -> dict:
    rows: dict[str, dict] = {}
    past = profile / "pastlog.sqlite"
    if past.is_file() and not past.is_symlink() and past.stat().st_size <= 64 * 1024 * 1024:
        with closing(sqlite3.connect(past.as_uri() + "?mode=ro", uri=True, timeout=2)) as db:
            db.execute("PRAGMA query_only=ON")
            columns = {r[1] for r in db.execute("PRAGMA table_info(past_entries)")}
            if {"location", "title", "updatedAt"}.issubset(columns):
                query = "SELECT location,title,updatedAt," + ("readpos" if "readpos" in columns else "NULL") + " FROM past_entries ORDER BY updatedAt DESC LIMIT ?"
                for url0, title, updated, readpos in db.execute(query, (MAX_ROWS,)):
                    url = canonical_thread_url(url0)
                    if not url:
                        continue
                    updated = integer(updated) or 0
                    count = integer(readpos, 0, 2_147_483_647)
                    rows[url] = {"url": url, "title": str(title or "")[:512],
                                 "lastOpenedAtMs": updated, "bookmarkStar": 0,
                                 "readCount": count if count is not None else -1,
                                 "positionUpdatedAtMs": updated if count is not None else 0}
    reads = profile / "threadread.sqlite"
    if reads.is_file() and not reads.is_symlink() and reads.stat().st_size <= 64 * 1024 * 1024:
        with closing(sqlite3.connect(reads.as_uri() + "?mode=ro", uri=True, timeout=2)) as db:
            db.execute("PRAGMA query_only=ON")
            try:
                read_columns = {r[1] for r in db.execute("PRAGMA table_info(thread_reads)")}
                position_column = "position_updated_at" if "position_updated_at" in read_columns else "updatedAt"
                recent_columns = {r[1] for r in db.execute("PRAGMA table_info(recently_reads)")}
                read_count = "COALESCE(t.cr,r.cr)" if "cr" in recent_columns else "t.cr"
                for url0, title, cr, opened, updated in db.execute(
                        f"SELECT r.url,r.title,{read_count},r.updatedAt,COALESCE(NULLIF(t.{position_column},0),t.updatedAt,r.updatedAt) FROM recently_reads r "
                        "LEFT JOIN thread_reads t USING(site,board,threadkey) WHERE r.url IS NOT NULL "
                        "ORDER BY r.updatedAt DESC LIMIT ?", (MAX_ROWS,)):
                    url = canonical_thread_url(url0)
                    if not url:
                        continue
                    updated = integer(updated) or 0
                    count = integer(cr, 0, 2_147_483_647)
                    candidate = {"url": url, "title": str(title or "")[:512],
                                 "lastOpenedAtMs": integer(opened) or 0, "bookmarkStar": 0,
                                 "readCount": count if count is not None else -1,
                                 "positionUpdatedAtMs": updated if count is not None else 0}
                    rows[url] = merge_row(rows.get(url), candidate)
            except sqlite3.Error:
                pass
    for row in bookmark_docs(profile):
        rows[row["url"]] = merge_row(rows.get(row["url"]), row)
    return {"format": FORMAT, "version": VERSION,
            "createdAtMs": __import__("time").time_ns() // 1_000_000,
            "threads": sorted(rows.values(), key=lambda row: row["url"])}


# Site keys used by Siki's built-in site handlers and read databases.
SITE_SUFFIXES = {
    "5ch.io": "5ch.net", "5ch.net": "5ch.net", "bbspink.com": "bbspink.com",
    "2ch.sc": "2ch.sc", "open2ch.net": "open2ch.net", "next2ch.net": "next2ch.net",
    "machi.to": "machi.to", "shitaraba.net": "shitaraba.net", "jpnkn.com": "jpnkn.com",
    "kenmo.org": "kenmo.org", "00c.org": "kenmo.org", "2ch2.net": "2ch2.net",
    "eddibb.cc": "eddibb.cc",
}


DETAILS_LOCAL = "siki-thread-details.v1.json"
PHONE_POSTS_LOCAL = "siki-phone-posts.v1.json"
PHONE_POST_MARKER = "haiagaru-sync:phone-post-summary:v1"


def write_thread_details(profile: Path, exchange: Path, include_posts=True, include_counts=True,
                         include_boards=False, include_marks=False) -> None:
    """Export counts and real Siki post timestamps, without exporting any post text."""
    details = {}

    def record(raw_url, title, total=0, posted=0):
        url = canonical_thread_url(raw_url)
        if not url:
            return
        row = details.setdefault(url, {"url": url, "title": "", "responseCount": 0, "postedAtMs": 0})
        if not row["title"] and title:
            row["title"] = re.sub(r"[\x00-\x1f\x7f]", " ", str(title))[:512]
        row["responseCount"] = max(row["responseCount"], integer(total, 0, 2_147_483_647) or 0)
        row["postedAtMs"] = max(row["postedAtMs"], integer(posted) or 0)

    past = profile / "pastlog.sqlite"
    if include_counts and past.is_file() and not past.is_symlink():
        with closing(sqlite3.connect(past.as_uri() + "?mode=ro", uri=True, timeout=5)) as db:
            columns = {row[1] for row in db.execute("PRAGMA table_info(past_entries)")}
            if {"location", "title", "resnum", "updatedAt"}.issubset(columns):
                for url, title, total in db.execute("SELECT location,title,resnum FROM past_entries WHERE resnum>0 "
                                                   "ORDER BY updatedAt DESC LIMIT ?", (MAX_ROWS,)):
                    record(url, title, total=total)
    posts = profile / "post_history.sqlite"
    if (include_posts or include_marks) and posts.is_file() and not posts.is_symlink():
        with closing(sqlite3.connect(posts.as_uri() + "?mode=ro", uri=True, timeout=5)) as db:
            tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if {"post_thread", "post_history"}.issubset(tables):
                thread_cols = {row[1] for row in db.execute("PRAGMA table_info(post_thread)")}
                post_cols = {row[1] for row in db.execute("PRAGMA table_info(post_history)")}
                if {"thread_id", "location", "title"}.issubset(thread_cols) and {"thread_id", "type", "timestamp"}.issubset(post_cols):
                    phone_filter = "AND (p.seq IS NULL OR p.seq<>?) " if "seq" in post_cols else ""
                    params = (PHONE_POST_MARKER, MAX_ROWS) if phone_filter else (MAX_ROWS,)
                    if include_posts:
                        for url, title, posted in db.execute(
                                "SELECT t.location,t.title,MAX(p.timestamp) AS posted FROM post_history p "
                                "JOIN post_thread t USING(thread_id) WHERE p.type='myself' AND p.timestamp>0 "
                                f"{phone_filter}GROUP BY t.thread_id ORDER BY posted DESC LIMIT ?", params):
                            record(url, title, posted=posted)
                    if include_marks and "num" in post_cols:
                        for raw, title, number in db.execute(
                                "SELECT t.location,t.title,p.num FROM post_history p JOIN post_thread t USING(thread_id) "
                                "WHERE p.type='myself' AND p.num BETWEEN 1 AND 1000000 "
                                f"{phone_filter}ORDER BY p.timestamp DESC LIMIT ?", params):
                            url = canonical_thread_url(raw)
                            if not url or type(number) is not int:
                                continue
                            record(url, title)
                            marks = details[url].setdefault("ownResponses", [])
                            if number not in marks:
                                marks.append(number)
    rows = sorted(details.values(), key=lambda row: (-row["postedAtMs"], row["url"]))[:MAX_ROWS]
    data = {"format": "siki-haiagaru-thread-details", "version": 1,
            "threads": sorted(rows, key=lambda row: row["url"])}
    if include_boards:
        data["boardFavorites"] = [{key: row[key] for key in ("url", "title", "bookmarkStar")}
                                  for row in bookmark_docs(profile, "board")]
    safe_write(exchange / DETAILS_LOCAL, json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode())


def parse_thread(url: str):
    try:
        parts = urlsplit(url)
        match = THREAD_PATH.fullmatch(parts.path)
        if parts.hostname and DOMAIN.fullmatch(parts.hostname) and match:
            host = parts.hostname.lower()
            site = next((key for domain, key in SITE_SUFFIXES.items()
                         if host == domain or host.endswith("." + domain)), None)
            if site:
                board = match[2].replace("/", ".")
                return site, board, match[3]
    except ValueError:
        pass
    return None


def apply_phone_post_history(profile: Path, snapshot: dict) -> int:
    """Add a thread summary to Siki's posted list without inventing a reply number or body."""
    incoming = [row for row in snapshot["threads"] if row["lastOpenedAtMs"] > 0 and parse_thread(row["url"])]
    if not incoming:
        return 0
    database = profile / "post_history.sqlite"
    if not database.is_file() or database.is_symlink():
        raise ValueError("Siki post history database is unavailable")
    with closing(sqlite3.connect(database, timeout=10)) as db, db:
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("BEGIN IMMEDIATE")
        applied = 0
        for row in incoming:
            site, board, thread = parse_thread(row["url"])
            posted = row["lastOpenedAtMs"]
            recorded = db.execute(
                "SELECT ph.pk,ph.seq,ph.timestamp FROM post_history ph JOIN post_thread pt USING(thread_id) "
                "WHERE pt.site=? AND pt.board=? AND pt.thread=? AND ph.type='myself' "
                "ORDER BY ph.timestamp DESC LIMIT 1", (site, board, thread)).fetchone()
            if recorded and (recorded[2] or 0) >= posted:
                continue
            thread_row = db.execute(
                "SELECT thread_id FROM post_thread WHERE site=? AND board=? AND thread=? AND workspaceid IS NULL",
                (site, board, thread)).fetchone()
            if thread_row:
                thread_id = thread_row[0]
            else:
                thread_id = db.execute(
                    "INSERT INTO post_thread(site,board,thread,title,location,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?)",
                    (site, board, thread, row["title"], row["url"], posted, posted)).lastrowid
            slot = db.execute(
                "SELECT pk,seq FROM post_history WHERE thread_id=? AND type='myself' AND an IS NULL",
                (thread_id,)).fetchone()
            if slot:
                if slot[1] == PHONE_POST_MARKER:
                    applied += db.execute(
                        "UPDATE post_history SET timestamp=?,updatedAt=? WHERE pk=? AND COALESCE(timestamp,0)<?",
                        (posted, posted, slot[0], posted)).rowcount
                continue
            applied += db.execute(
                "INSERT INTO post_history(thread_id,type,seq,timestamp,createdAt,updatedAt) VALUES (?,'myself',?,?,?,?)",
                (thread_id, PHONE_POST_MARKER, posted, posted, posted)).rowcount
        return applied


def main_phone_posts() -> int:
    parser = argparse.ArgumentParser(description="スマホから受信した書き込み情報をSikiの標準一覧に反映します")
    parser.add_argument("profile", type=Path)
    parser.add_argument("exchange", type=Path)
    parser.add_argument("--skip-posts", action="store_true")
    parser.add_argument("--skip-counts", action="store_true")
    parser.add_argument("--sync-board-favorites", action="store_true")
    parser.add_argument("--sync-own-marks", action="store_true")
    args = parser.parse_args()
    source = args.exchange / PHONE_POSTS_LOCAL
    try:
        if source.is_symlink():
            raise ValueError("invalid phone post cache")
        if not args.skip_posts and source.is_file():
            with source.open("rb") as stream:
                snapshot = normalize_document(stream.read(MAX_INPUT_BYTES + 1))
            apply_phone_post_history(args.profile, snapshot)
        if not args.skip_counts:
            apply_phone_response_counts(args.profile, args.exchange / "siki-phone-counts.v1.json")
        if args.sync_own_marks:
            apply_phone_own_marks(args.profile, args.exchange / "siki-phone-marks.v1.json")
        if args.sync_board_favorites:
            source = args.exchange / "siki-phone-boards.v1.json"
            pending = []
            if source.is_file() and not source.is_symlink() and source.stat().st_size <= MAX_INPUT_BYTES:
                local = {row["url"] for row in bookmark_docs(args.profile, "board")}
                for row in json.loads(source.read_bytes())[:MAX_ROWS]:
                    url = canonical_board_url(row.get("url"))
                    star = integer(row.get("bookmarkStar"), 1, 5)
                    if url and star and url not in local:
                        pending.append({"url": url, "bookmarkStar": star})
            safe_write(args.exchange / "siki-pending-boards.v1.json",
                       json.dumps(pending, separators=(",", ":")).encode())
    except (ValueError, OSError, sqlite3.Error, RecursionError):
        parser.exit(2, "Sikiの標準書き込み履歴への反映に失敗しました。\n")
    return 0


def apply_phone_response_counts(profile: Path, source: Path) -> int:
    if not source.exists():
        return 0
    if source.is_symlink() or not source.is_file() or source.stat().st_size > MAX_INPUT_BYTES:
        raise ValueError("invalid phone response count cache")
    rows = json.loads(source.read_bytes())
    if not isinstance(rows, list) or len(rows) > MAX_ROWS:
        raise ValueError("invalid phone response count rows")
    database = profile / "pastlog.sqlite"
    if not database.is_file() or database.is_symlink():
        raise ValueError("Siki pastlog database is unavailable")
    applied = 0
    with closing(sqlite3.connect(database, timeout=10)) as db, db:
        for url, count in rows:
            key = parse_thread(canonical_thread_url(url) or "")
            if not key or type(count) is not int or not 0 < count <= 2_147_483_647:
                continue
            applied += db.execute(
                "UPDATE past_entries SET resnum=? WHERE site=? AND board=? AND threadkey=? "
                "AND COALESCE(resnum,0)<?", (count, *key, count)).rowcount
    return applied


def apply_phone_own_marks(profile: Path, source: Path) -> int:
    if not source.exists():
        return 0
    if source.is_symlink() or not source.is_file() or source.stat().st_size > MAX_INPUT_BYTES:
        raise ValueError("invalid phone mark cache")
    rows = json.loads(source.read_bytes())
    if not isinstance(rows, list) or len(rows) > MAX_ROWS:
        raise ValueError("invalid phone mark rows")
    database = profile / "post_history.sqlite"
    if not database.is_file() or database.is_symlink():
        raise ValueError("Siki post history database is unavailable")
    applied = 0
    with closing(sqlite3.connect(database, timeout=10)) as db, db:
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("BEGIN IMMEDIATE")
        for row in rows:
            url = canonical_thread_url(row.get("url"))
            key = parse_thread(url or "")
            if not key:
                continue
            numbers = row.get("ownResponses", [])
            if not isinstance(numbers, list) or len(numbers) > MAX_ROWS:
                raise ValueError("invalid phone mark numbers")
            numbers = {number for number in numbers if type(number) is int and 1 <= number <= 1_000_000}
            if not numbers:
                continue
            thread_row = db.execute(
                "SELECT thread_id FROM post_thread WHERE site=? AND board=? AND thread=? AND workspaceid IS NULL", key).fetchone()
            if thread_row:
                thread_id = thread_row[0]
            else:
                thread_id = db.execute(
                    "INSERT INTO post_thread(site,board,thread,title,location,createdAt,updatedAt) VALUES (?,?,?,?,?,0,0)",
                    (*key, str(row.get("title", ""))[:512], url)).lastrowid
            for number in sorted(numbers):
                if db.execute("SELECT 1 FROM post_history WHERE thread_id=? AND type='myself' AND an=?",
                              (thread_id, number - 1)).fetchone():
                    continue
                applied += db.execute(
                    "INSERT INTO post_history(thread_id,type,seq,an,num,createdAt,updatedAt) VALUES (?,'myself',?,?,?,0,0)",
                    (thread_id, PHONE_POST_MARKER, number - 1, number)).rowcount
    return applied


def apply_history_and_positions(profile: Path, incoming: dict) -> int:
    imports = [row for row in incoming["threads"] if row["lastOpenedAtMs"] > 0 or row["readCount"] >= 0]
    if not imports:
        return 0
    applied = 0
    resolved_keys: dict[str, tuple[str, str, str]] = {}
    past = profile / "pastlog.sqlite"
    if not past.is_file() or past.is_symlink():
        raise ValueError("Siki pastlog database is unavailable")
    with closing(sqlite3.connect(past, timeout=10)) as db:
        db.execute("PRAGMA busy_timeout=10000")
        db.execute("PRAGMA trusted_schema=OFF")
        columns = {r[1] for r in db.execute("PRAGMA table_info(past_entries)")}
        if not {"site", "board", "threadkey", "location", "title", "updatedAt"}.issubset(columns):
            raise ValueError("unsupported Siki pastlog schema")
        has_readpos = "readpos" in columns
        db.execute("BEGIN IMMEDIATE")
        try:
            for row in imports:
                key = parse_thread(row["url"])
                if not key:
                    continue
                site, board, threadkey = key
                existing = db.execute("SELECT site,board,threadkey,updatedAt FROM past_entries WHERE location IN (?,?,?) LIMIT 1",
                                      (row["url"], row["url"].replace("https://", "http://", 1),
                                       row["url"].replace(".5ch.io/", ".5ch.net/", 1))).fetchone()
                if existing:
                    site, board, threadkey, _ = existing
                resolved_keys[row["url"]] = (site, board, threadkey)
                updated = max(row["lastOpenedAtMs"], 1)
                if has_readpos and row["readCount"] >= 0:
                    db.execute("INSERT INTO past_entries(site,board,threadkey,title,location,readpos,updatedAt) "
                               "VALUES(?,?,?,?,?,?,?) ON CONFLICT(site,board,threadkey) DO UPDATE SET "
                               "title=CASE WHEN past_entries.title IS NULL OR past_entries.title='' THEN excluded.title ELSE past_entries.title END, "
                               "location=COALESCE(past_entries.location,excluded.location), "
                               "readpos=MAX(COALESCE(past_entries.readpos,0),excluded.readpos), "
                               "updatedAt=MAX(COALESCE(past_entries.updatedAt,0),excluded.updatedAt)",
                               (site, board, threadkey, row["title"], row["url"], row["readCount"], updated))
                else:
                    db.execute("INSERT INTO past_entries(site,board,threadkey,title,location,updatedAt) "
                               "VALUES(?,?,?,?,?,?) ON CONFLICT(site,board,threadkey) DO UPDATE SET "
                               "title=CASE WHEN past_entries.title IS NULL OR past_entries.title='' THEN excluded.title ELSE past_entries.title END, "
                               "location=COALESCE(past_entries.location,excluded.location),updatedAt=MAX(COALESCE(past_entries.updatedAt,0),excluded.updatedAt)",
                               (site, board, threadkey, row["title"], row["url"], updated))
                applied += 1
            db.commit()
        except Exception:
            db.rollback()
            raise

    reads = profile / "threadread.sqlite"
    if reads.is_file() and not reads.is_symlink():
        with closing(sqlite3.connect(reads, timeout=10)) as db:
            db.execute("PRAGMA busy_timeout=10000")
            db.execute("PRAGMA trusted_schema=OFF")
            tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if "thread_reads" in tables:
                cols = {r[1] for r in db.execute("PRAGMA table_info(thread_reads)")}
                stamp_col = "position_updated_at" if "position_updated_at" in cols else "updatedAt"
                db.execute("BEGIN IMMEDIATE")
                try:
                    for row in imports:
                        if row["readCount"] < 0:
                            continue
                        key = resolved_keys.get(row["url"]) or parse_thread(row["url"])
                        if not key:
                            continue
                        site, board, threadkey = key
                        old = db.execute(f"SELECT cr,createdAt,COALESCE(NULLIF({stamp_col},0),updatedAt),updatedAt FROM thread_reads WHERE site=? AND board=? AND threadkey=?",
                                         key).fetchone()
                        position_at = row["positionUpdatedAtMs"] or row["lastOpenedAtMs"]
                        if position_at <= 0:
                            continue
                        if old and (position_at, row["readCount"]) <= (old[2] or 0, old[0] if old[0] is not None else -1):
                            continue
                        values = {"site": site, "board": board, "threadkey": threadkey,
                                  "cr": row["readCount"], "createdAt": old[1] if old else position_at,
                                  "updatedAt": max(position_at, (old[3] or 0) if old else 0),
                                  "position_updated_at": position_at,
                                  "read_responses": row["readCount"],

                                  "reading_url": row["url"], "reading_title": row["title"]}
                        selected = {k: v for k, v in values.items() if k in cols}
                        names = list(selected)
                        placeholders = ",".join("?" for _ in names)
                        updates = ",".join(f"{k}=excluded.{k}" for k in names if k not in {"site", "board", "threadkey", "createdAt"})
                        db.execute(f"INSERT INTO thread_reads({','.join(names)}) VALUES({placeholders}) "
                                   f"ON CONFLICT(site,board,threadkey) DO UPDATE SET {updates}",
                                   tuple(selected[k] for k in names))
                    db.commit()
                except Exception:
                    db.rollback()
                    raise
            if "recently_reads" in tables:
                cols = {r[1] for r in db.execute("PRAGMA table_info(recently_reads)")}
                db.execute("BEGIN IMMEDIATE")
                try:
                    for row in imports:
                        if row["lastOpenedAtMs"] <= 0:
                            continue
                        key = resolved_keys.get(row["url"]) or parse_thread(row["url"])
                        if not key:
                            continue
                        site, board, threadkey = key
                        values = {"site": site, "board": board, "threadkey": threadkey,
                                  "url": row["url"], "title": row["title"],
                                  "cr": row["readCount"] if row["readCount"] >= 0 else None,
                                  "createdAt": row["lastOpenedAtMs"], "updatedAt": row["lastOpenedAtMs"]}
                        selected = {k: v for k, v in values.items() if k in cols}
                        names = list(selected)
                        updates = ",".join(
                            f"{name}=CASE WHEN excluded.{name} IS NOT NULL THEN excluded.{name} ELSE recently_reads.{name} END"
                            for name in names if name not in {"site", "board", "threadkey", "createdAt"})
                        db.execute(f"INSERT INTO recently_reads({','.join(names)}) VALUES({','.join('?' for _ in names)}) "
                                   f"ON CONFLICT(site,board,threadkey) DO UPDATE SET {updates} "
                                   "WHERE excluded.updatedAt > COALESCE(recently_reads.updatedAt,0)",
                                   tuple(selected[name] for name in names))
                    db.commit()
                except Exception:
                    db.rollback()
                    raise
    return applied


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="backslashreplace")
    parser = argparse.ArgumentParser(description="Sikiの既読位置と履歴を交換し、統合スナップショットを書き出します")
    parser.add_argument("profile", type=Path)
    parser.add_argument("exchange", type=Path)
    parser.add_argument("incoming", type=Path, nargs="+")
    parser.add_argument("--skip-history", action="store_true")
    parser.add_argument("--skip-thread-details", action="store_true")
    parser.add_argument("--skip-reading-history", action="store_true")
    parser.add_argument("--skip-favorites", action="store_true")
    parser.add_argument("--skip-read-position", action="store_true")
    parser.add_argument("--skip-post-details", action="store_true")
    parser.add_argument("--skip-response-counts", action="store_true")
    parser.add_argument("--sync-board-favorites", action="store_true")
    parser.add_argument("--sync-own-marks", action="store_true")
    args = parser.parse_args()
    try:
        if not args.profile.is_dir() or not args.exchange.is_dir():
            raise ValueError("既存のSikiプロファイルと交換先フォルダを指定してください")
        documents = []
        for incoming in args.incoming:
            if incoming.is_symlink() or not incoming.is_file():
                raise ValueError("invalid incoming snapshot")
            with incoming.open("rb") as stream:
                documents.append(normalize_document(stream.read(MAX_INPUT_BYTES + 1)))
        remote = merge_documents(*documents)
        def select_fields(doc):
            rows = []
            for source_row in doc["threads"]:
                row = dict(source_row)
                if args.skip_reading_history:
                    row["lastOpenedAtMs"] = 0
                if args.skip_favorites:
                    row["bookmarkStar"] = 0
                if args.skip_read_position:
                    row["readCount"], row["positionUpdatedAtMs"] = -1, 0
                if row["lastOpenedAtMs"] or row["bookmarkStar"] or row["readCount"] >= 0:
                    rows.append(row)
            return dict(doc, threads=rows)

        local = select_fields(read_profile(args.profile))
        combined = merge_documents(remote, local)
        update_origin_state(args.exchange, local, remote)
        origin_path = args.exchange / ORIGIN_LOCAL
        safe_write(origin_path, encode_document(select_fields(normalize_document(origin_path.read_bytes()))))
        encoded = encode_document(combined)
        selected_remote = select_fields(remote)
        count = 0 if args.skip_history else apply_history_and_positions(args.profile, selected_remote)
        if not args.skip_thread_details or args.sync_board_favorites or args.sync_own_marks:
            write_thread_details(args.profile, args.exchange, not args.skip_thread_details and not args.skip_post_details,
                                 not args.skip_thread_details and not args.skip_response_counts, args.sync_board_favorites,
                                 args.sync_own_marks)
        safe_write(args.exchange / OUTPUT_NAME, encoded)
        # Favorites are added through Siki's own UI command by the plugin, never by editing bookmark.db.
        local_favorites = {r["url"] for r in local["threads"] if r["bookmarkStar"] > 0}
        pending = [r for r in selected_remote["threads"] if r["bookmarkStar"] > 0 and r["url"] not in local_favorites]
        safe_write(args.exchange / PENDING_BOOKMARKS,
                   json.dumps(pending, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    except (ValueError, OSError, sqlite3.Error, json.JSONDecodeError, RecursionError):
        parser.exit(2, "Sikiプロファイルの同期を完了できませんでした。プロファイル、DB形式、同期ファイルを確認してください。\n")
    print(f"統合スナップショットを更新しました（履歴・既読位置 {count}件）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
