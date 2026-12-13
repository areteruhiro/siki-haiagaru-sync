import contextlib
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from zipfile import ZipFile

from siki_export import OUTPUT_NAME, reading_history, write_snapshot


class ExportTest(unittest.TestCase):
    def test_history_and_atomic_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            db = root / "history.sqlite"
            with contextlib.closing(sqlite3.connect(db)) as connection:
                connection.execute("CREATE TABLE past_entries(location TEXT, title TEXT, updatedAt INTEGER)")
                connection.executemany("INSERT INTO past_entries VALUES (?, ?, ?)", [
                    ("https://example.org/board/123/?secret=test", "older", 1),
                    ("https://example.org/board/123/#9", "latest", 2),
                    ("https://private:password@example.org/thread/1", "credentials", 1),
                    ("https://127.0.0.1/thread/1", "local", 1),
                    ("http://127.1/thread/1", "short local", 1),
                ])
                connection.commit()
            archive = root / "data.zip"
            with ZipFile(archive, "w") as bundle:
                bundle.write(db, "pastlog.sqlite")
                bundle.writestr("../../cookie.txt", "ignored")
            entries = reading_history(archive)
            self.assertEqual(entries, [
                {"url": "https://example.org/board/123/", "title": "latest", "updatedAtMs": 2}
            ])
            self.assertTrue(write_snapshot(root, entries))
            self.assertFalse(write_snapshot(root, entries))
            target = root / OUTPUT_NAME
            self.assertEqual(json.loads(target.read_text(encoding="utf-8"))["entries"], entries)
            self.assertFalse((root.parent / "cookie.txt").exists())
            target.write_text('{"format":"unrelated"}', encoding="utf-8")
            with self.assertRaises(ValueError):
                write_snapshot(root, entries)
            self.assertEqual(target.read_text(encoding="utf-8"), '{"format":"unrelated"}')

    def test_rejects_ambiguous_history(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / "data.zip"
            with ZipFile(archive, "w") as bundle:
                bundle.writestr("pastlog.sqlite", "first")
                bundle.writestr("subdir/pastlog.sqlite", "second")
            with self.assertRaises(ValueError):
                reading_history(archive)


if __name__ == "__main__":
    unittest.main()
