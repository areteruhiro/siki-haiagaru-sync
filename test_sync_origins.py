import json
from pathlib import Path
import tempfile
import unittest

from siki_profile_sync import FORMAT, ORIGIN_LOCAL, ORIGIN_STATE, update_origin_state, normalize_document


def state(*rows):
    return {"format": FORMAT, "version": 2, "createdAtMs": 0, "threads": list(rows)}


def entry(n, opened=0, star=0, read=-1, position=0):
    return {"url": f"https://example.org/test/read.cgi/board/{n}/", "title": f"Thread {n}",
            "lastOpenedAtMs": opened, "bookmarkStar": star,
            "readCount": read, "positionUpdatedAtMs": position}


class OriginTest(unittest.TestCase):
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
