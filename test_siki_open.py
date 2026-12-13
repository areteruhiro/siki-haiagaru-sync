import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import siki_open


class PhoneHistoryTest(unittest.TestCase):
    def test_roundtrip_and_launch(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "phone.json"
            row = {"title": "試験", "url": "https://example.org/board/123/", "updatedAtMs": 1}
            data = {"version": 1, "format": siki_open.FORMAT, "entries": [row]}
            path.write_text(json.dumps(data), encoding="utf8")
            exe = Path(tmp) / "Siki.exe"
            exe.touch()
            with patch("sys.argv", ["open", str(path), "--siki", str(exe)]), patch("builtins.input", side_effect=["試", "1"]), patch("subprocess.Popen") as launch:
                siki_open.main()
                launch.assert_called_once_with([str(exe.resolve()), "--uri=" + row["url"]], shell=False)
            row["url"] = "file:///bad"
            path.write_text(json.dumps(data), encoding="utf8")
            with self.assertRaises(ValueError):
                siki_open.load_entries(path)
