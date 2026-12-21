from contextlib import closing
import json
import sqlite3
from pathlib import Path
import tempfile
import unittest

from siki_profile_sync import (
    FORMAT, ORIGIN_LOCAL, ORIGIN_STATE, PHONE_POST_MARKER, apply_history_and_positions, apply_phone_post_history,
    normalize_document, read_profile, update_origin_state, write_thread_details, apply_phone_response_counts,
    apply_phone_own_marks,
)


def state(*rows):
    return {"format": FORMAT, "version": 2, "createdAtMs": 0, "threads": list(rows)}


def entry(n, opened=0, star=0, read=-1, position=0):
    return {"url": f"https://example.org/test/read.cgi/board/{n}/", "title": f"Thread {n}",
            "lastOpenedAtMs": opened, "bookmarkStar": star,
            "readCount": read, "positionUpdatedAtMs": position}


class OriginTest(unittest.TestCase):
    def test_chmate_history_export_imports_to_siki_native_recent_list(self):
        legacy = {"format": "siki-haiagaru-reading-history", "version": 1,
                  "entries": [{"url": "https://egg.5ch.io/test/read.cgi/software/123/",
                               "title": "Phone thread", "updatedAtMs": 1730000000000}]}
        incoming = normalize_document(json.dumps(legacy).encode("utf-8"))
        self.assertEqual(len(incoming["threads"]), 1)
        with tempfile.TemporaryDirectory() as temp:
            profile = Path(temp)
            with closing(sqlite3.connect(profile / "pastlog.sqlite")) as db, db:
                db.execute("CREATE TABLE past_entries(site,board,threadkey,title,location,readpos,updatedAt,"
                           "PRIMARY KEY(site,board,threadkey))")
            with closing(sqlite3.connect(profile / "threadread.sqlite")) as db, db:
                db.execute("CREATE TABLE thread_reads(site,board,threadkey,cr,createdAt,updatedAt,"
                           "PRIMARY KEY(site,board,threadkey))")
                db.execute("CREATE TABLE recently_reads(site,board,threadkey,url,title,cr,createdAt,updatedAt,"
                           "PRIMARY KEY(site,board,threadkey))")
            self.assertEqual(apply_history_and_positions(profile, incoming), 1)
            with closing(sqlite3.connect(profile / "threadread.sqlite")) as db:
                row = db.execute("SELECT url,title,createdAt FROM recently_reads").fetchone()
            self.assertEqual(row, ("https://egg.5ch.io/test/read.cgi/software/123/",
                                   "Phone thread", 1730000000000))

    def test_phone_posts_appear_in_siki_native_list_without_echo_or_duplicate(self):
        with tempfile.TemporaryDirectory() as temp:
            profile = Path(temp)
            phone = dict(entry(7, opened=210), url="https://egg.5ch.io/test/read.cgi/software/7/")
            with closing(sqlite3.connect(profile / "post_history.sqlite")) as db, db:
                db.executescript("""
                    CREATE TABLE post_thread(thread_id INTEGER PRIMARY KEY, site TEXT, board TEXT, thread TEXT,
                        title TEXT, location TEXT, workspaceid INTEGER, createdAt INTEGER, updatedAt INTEGER);
                    CREATE UNIQUE INDEX thread_key ON post_thread(site,board,thread,ifnull(workspaceid,-1));
                    CREATE TABLE post_history(pk INTEGER PRIMARY KEY, thread_id INTEGER REFERENCES post_thread(thread_id),
                        type TEXT, an INTEGER, seq TEXT, timestamp INTEGER, body TEXT, createdAt INTEGER, updatedAt INTEGER,
                        num INTEGER);
                    CREATE UNIQUE INDEX reply_key ON post_history(thread_id,type,ifnull(an,-1));
                    INSERT INTO post_thread VALUES (1,'5ch.net','software','7','Siki title',
                        'https://egg.5ch.io/test/read.cgi/software/7/',NULL,100,100);
                    INSERT INTO post_history VALUES (1,1,'myself',5,NULL,100,'local body',100,100,6);
                """)
            self.assertEqual(apply_phone_post_history(profile, state(phone)), 1)
            self.assertEqual(apply_phone_post_history(profile, state(phone)), 0)
            self.assertEqual(apply_phone_post_history(profile, state(dict(phone, lastOpenedAtMs=310))), 1)
            with closing(sqlite3.connect(profile / "post_history.sqlite")) as db:
                results = db.execute("SELECT t.title,p.seq,p.timestamp,p.an,p.body FROM post_history p "
                                     "JOIN post_thread t USING(thread_id) WHERE p.type='myself' "
                                     "ORDER BY p.timestamp DESC").fetchall()
            self.assertEqual(results, [("Siki title", PHONE_POST_MARKER, 310, None, None),
                                       ("Siki title", None, 100, 5, "local body")])
            write_thread_details(profile, profile)
            native = json.loads((profile / "siki-thread-details.v1.json").read_text(encoding="utf-8"))
            self.assertEqual(native["threads"][0]["postedAtMs"], 100)
            source = profile / "siki-phone-marks.v1.json"
            source.write_text(json.dumps([{"url":phone["url"],"title":"Phone title","ownResponses":[6,8]}]), encoding="utf-8")
            self.assertEqual(apply_phone_own_marks(profile, source), 1)
            self.assertEqual(apply_phone_own_marks(profile, source), 0)
            with closing(sqlite3.connect(profile / "post_history.sqlite")) as db:
                self.assertEqual(db.execute("SELECT an,num,body FROM post_history WHERE an IS NOT NULL ORDER BY an").fetchall(),
                                 [(5,6,"local body"),(7,8,None)])
            write_thread_details(profile, profile, include_posts=False, include_counts=False, include_marks=True)
            native = json.loads((profile / "siki-thread-details.v1.json").read_text(encoding="utf-8"))
            self.assertEqual(native["threads"][0]["ownResponses"], [6])

    def test_legacy_baseline_and_remote_echo(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            old = entry(1, 100, 1, 20, 100)
            remote = entry(2, 200, 2, 40, 200)
            update_origin_state(path, state(old), state(remote))
            self.assertEqual(normalize_document((path / ORIGIN_LOCAL).read_bytes())["threads"], [])
            self.assertEqual(len(json.loads((path / ORIGIN_STATE).read_text())["baseline"]["threads"]), 2)
            # Imported remote rows must not become PC-originated after retries.
            update_origin_state(path, state(old, remote), state(remote))
            self.assertEqual(normalize_document((path / ORIGIN_LOCAL).read_bytes())["threads"], [])
            locally_opened = entry(2, 300, 2, 50, 300)
            new = entry(3, 400, 3, 60, 400)
            update_origin_state(path, state(old, locally_opened, new), state(remote))
            rows = normalize_document((path / ORIGIN_LOCAL).read_bytes())["threads"]
            by_url = {row["url"]: row for row in rows}
            self.assertEqual(set(by_url), {locally_opened["url"], new["url"]})
            self.assertEqual(by_url[remote["url"]]["bookmarkStar"], 0)
            self.assertEqual(by_url[remote["url"]]["readCount"], 50)
            # A newer remote timestamp with fewer read responses is not a local advance.
            update_origin_state(path, state(old, locally_opened, new), state(entry(2, 500, 2, 30, 500)))
            self.assertEqual(normalize_document((path / ORIGIN_LOCAL).read_bytes())["threads"], rows)

    def test_local_star_and_read_only_changes(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            original = entry(1, 100, 0, 10, 100)
            update_origin_state(path, state(original), state())
            update_origin_state(path, state(entry(1, 100, 2, 10, 100)), state())
            update_origin_state(path, state(entry(1, 100, 2, 12, 100)), state())
            [row] = normalize_document((path / ORIGIN_LOCAL).read_bytes())["threads"]
            self.assertEqual(row["bookmarkStar"], 2)
            self.assertEqual(row["readCount"], 12)
            self.assertEqual(row["lastOpenedAtMs"], 0)


    def test_import_into_native_recently_read_list_and_export_local_recent_position(self):
        with tempfile.TemporaryDirectory() as temp:
            profile = Path(temp)
            with closing(sqlite3.connect(profile / "pastlog.sqlite")) as db, db:
                db.execute("CREATE TABLE past_entries(site,board,threadkey,title,location,readpos,updatedAt,"
                           "PRIMARY KEY(site,board,threadkey))")
            with closing(sqlite3.connect(profile / "threadread.sqlite")) as db, db:
                db.execute("CREATE TABLE thread_reads(site,board,threadkey,cr,createdAt,updatedAt,"
                           "PRIMARY KEY(site,board,threadkey))")
                db.execute("CREATE TABLE recently_reads(site,board,threadkey,url,title,cr,createdAt,updatedAt,"
                           "PRIMARY KEY(site,board,threadkey))")
                db.execute("INSERT INTO recently_reads VALUES(?,?,?,?,?,?,?,?)",
                           ("machi.to", "kanto", "8", "https://machi.to/bbs/read.cgi/kanto/8/",
                            "Local title", 14, 200, 200))
            local = read_profile(profile)["threads"]
            self.assertEqual(local[0]["readCount"], 14)
            phone = [dict(entry(i, opened=100, read=5, position=100), url=url)
                     for i, url in enumerate(["https://machi.to/bbs/read.cgi/kanto/1/",
                                              "https://00c.org/test/read.cgi/poverty/2/",
                                              "https://bbs.jpnkn.com/test/read.cgi/siki/3/"], 1)]
            apply_history_and_positions(profile, state(*phone))
            apply_history_and_positions(profile, state(*phone))
            with closing(sqlite3.connect(profile / "threadread.sqlite")) as db, db:
                self.assertEqual(db.execute("SELECT site,threadkey FROM recently_reads ORDER BY threadkey").fetchall(),
                                 [("machi.to", "1"), ("kenmo.org", "2"), ("jpnkn.com", "3"), ("machi.to", "8")])


    def test_native_details_export_uses_actual_siki_posts_and_public_counts(self):
        with tempfile.TemporaryDirectory() as temp:
            profile = Path(temp)
            url = "https://example.org/test/read.cgi/board/1/"
            with closing(sqlite3.connect(profile / "pastlog.sqlite")) as db, db:
                db.execute("CREATE TABLE past_entries(location, title, resnum, updatedAt)")
                db.execute("INSERT INTO past_entries VALUES (?, 'Topic', 16, 101)", (url,))
            with closing(sqlite3.connect(profile / "post_history.sqlite")) as db, db:
                db.execute("CREATE TABLE post_thread(thread_id, location, title)")
                db.execute("CREATE TABLE post_history(thread_id, type, timestamp, body)")
                db.execute("INSERT INTO post_thread VALUES (1, ?, 'Topic')", (url + '14',))
                db.execute("INSERT INTO post_history VALUES (1, 'myself', 110, 'not sent')")
                db.execute("INSERT INTO post_history VALUES (1, 'marked', 120, 'also not sent')")
            write_thread_details(profile, profile)
            data = json.loads((profile / "siki-thread-details.v1.json").read_text(encoding="utf-8"))
            self.assertEqual(data['threads'], [dict(url=url, title='Topic', responseCount=16, postedAtMs=110)])
            write_thread_details(profile, profile, include_posts=False, include_counts=True)
            data = json.loads((profile / "siki-thread-details.v1.json").read_text(encoding="utf-8"))
            self.assertEqual(data['threads'][0]['postedAtMs'], 0)

    def test_phone_response_counts_update_native_list_without_lowering_local_count(self):
        with tempfile.TemporaryDirectory() as temp:
            profile = Path(temp)
            source = profile / "siki-phone-counts.v1.json"
            url = "https://egg.5ch.io/test/read.cgi/software/123/"
            with closing(sqlite3.connect(profile / "pastlog.sqlite")) as db, db:
                db.execute("CREATE TABLE past_entries(site, board, threadkey, resnum)")
                db.execute("INSERT INTO past_entries VALUES ('5ch.net','software','123',10)")
            source.write_text(json.dumps([[url, 25], [url, 5]]), encoding="utf-8")
            self.assertEqual(apply_phone_response_counts(profile, source), 1)
            self.assertEqual(apply_phone_response_counts(profile, source), 0)
            with closing(sqlite3.connect(profile / "pastlog.sqlite")) as db:
                self.assertEqual(db.execute("SELECT resnum FROM past_entries").fetchone()[0], 25)
