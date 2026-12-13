from __future__ import annotations

import argparse
import sys
from contextlib import closing
import ipaddress
import json
import os
from pathlib import Path, PurePosixPath
import re
import sqlite3
import struct
import tempfile
from urllib.parse import urlsplit, urlunsplit
from zipfile import BadZipFile, ZipFile

FORMAT = "siki-haiagaru-reading-history"
VERSION = 1
OUTPUT_NAME = "siki-reading-history.v1.json"
MAX_ARCHIVE_BYTES = 128 * 1024 * 1024
MAX_DATABASE_BYTES = 16 * 1024 * 1024
MAX_OUTPUT_BYTES = 8 * 1024 * 1024
MAX_ROWS = 10_000
MAX_MEMBERS = 4096
MAX_DIRECTORY_BYTES = 1024 * 1024
ZIP_END = struct.Struct("<4s4H2IH")
DOMAIN = re.compile(r"(?i)(?=.{1,253}\Z)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])\Z")


def thread_url(raw: object) -> str | None:
    if not isinstance(raw, str) or len(raw) > 2048 or re.search(r"[\x00-\x20\x7f\\]", raw):
        return None
    try:
        url = urlsplit(raw)
        host = url.hostname or ""
        if url.scheme not in {"http", "https"} or url.username is not None or url.port is not None:
            return None
    except ValueError:
        return None
    if not DOMAIN.fullmatch(host) or not host.rsplit(".", 1)[-1][0].isalpha() or host.endswith((".local", ".localhost", ".internal")):
        return None
    try:
        ipaddress.ip_address(host)
    except ValueError:
        if not url.path or url.path == "/":
            return None
        return urlunsplit((url.scheme, host, url.path, "", ""))
    return None


def check_zip_directory(source: Path) -> None:
    # Limit the central directory before ZipFile allocates one object per entry.
    with source.open("rb") as stream:
        size = stream.seek(0, os.SEEK_END)
        if size > MAX_ARCHIVE_BYTES:
            raise ValueError("バックアップのサイズが上限を超えています。")
        start = max(0, size - (65_535 + ZIP_END.size))
        stream.seek(start)
        tail = stream.read()
        position = tail.rfind(b"PK\x05\x06")
        if position < 0 or position + ZIP_END.size > len(tail):
            raise ValueError("バックアップのZIP情報が不正です。")
        _, disk, directory_disk, local_count, count, length, offset, comment = ZIP_END.unpack_from(tail, position)
        if (disk or directory_disk or count != local_count or count > MAX_MEMBERS or
                length > MAX_DIRECTORY_BYTES or offset + length != start + position or
                position + ZIP_END.size + comment != len(tail)):
            raise ValueError("バックアップのZIP情報が対応外です。")


def reading_history(source: Path) -> list[dict]:
    if not source.is_file() or source.stat().st_size > MAX_ARCHIVE_BYTES:
        raise ValueError("SikiのバックアップZIPを指定してください（128 MiB以下）。")
    check_zip_directory(source)
    records = {}
    with ZipFile(source) as archive, tempfile.TemporaryDirectory() as directory:
        members = archive.infolist()
        if len(members) > MAX_MEMBERS:
            raise ValueError("バックアップ内のファイル数が上限を超えています。")
        matches = [member for member in members if member.filename in ("pastlog.sqlite", "./pastlog.sqlite")]
        if len(matches) != 1:
            raise ValueError("対応する閲覧履歴を1件に特定できません。")
        member = matches[0]
        if member.file_size > MAX_DATABASE_BYTES or member.is_dir():
            raise ValueError("閲覧履歴のサイズが上限を超えています。")
        any_other_name = any(
            PurePosixPath(entry.filename.replace("\\", "/")).name == "pastlog.sqlite" and entry != member
            for entry in members
        )
        if any_other_name:
            raise ValueError("閲覧履歴のファイル名が重複しています。")
        snapshot = Path(directory) / "history.sqlite"
        with archive.open(member) as stream, snapshot.open("xb") as destination:
            data = stream.read(MAX_DATABASE_BYTES + 1)
            if len(data) != member.file_size or not data.startswith(b"SQLite format 3\0"):
                raise ValueError("閲覧履歴のファイル形式が対応外です。")
            destination.write(data)

        with closing(sqlite3.connect(snapshot.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
            db.execute("PRAGMA query_only=ON")
            db.execute("PRAGMA trusted_schema=OFF")
            table = db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='past_entries'").fetchone()
            if not table or not (table[0] or "").upper().startswith("CREATE TABLE "):
                raise ValueError("このSikiの版の閲覧履歴形式には対応していません。")
            columns = {column[1] for column in db.execute("PRAGMA table_info(past_entries)")}
            if not {"location", "title", "updatedAt"}.issubset(columns):
                raise ValueError("このSikiの版の閲覧履歴形式には対応していません。")
            rows = db.execute(
                """SELECT substr(location,1,2049), substr(title,1,512), updatedAt
                   FROM past_entries ORDER BY updatedAt DESC, location, title LIMIT ?""", (MAX_ROWS,)
            )
            for raw_url, raw_title, updated in rows:
                url = thread_url(raw_url)
                if url is None or url in records or type(updated) is not int or not 0 <= updated <= 253402300799999:
                    continue
                title = re.sub(r"[\x00-\x1f\x7f]", " ", raw_title).strip() if isinstance(raw_title, str) else ""
                records[url] = {"url": url, "title": title, "updatedAtMs": updated}
    return sorted(records.values(), key=lambda row: row["url"])


def write_snapshot(directory: Path, entries: list[dict], *, filename: str = OUTPUT_NAME) -> bool:
    if filename not in {OUTPUT_NAME, "chmate-received.v1.json"}:
        raise ValueError("未対応の出力名です。")
    if not directory.is_dir():
        raise ValueError("既存の交換先フォルダを指定してください。")
    data = (json.dumps({"format": FORMAT, "version": VERSION, "entries": entries},
                       ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
    if len(data) > MAX_OUTPUT_BYTES:
        raise ValueError("書き出しサイズが上限を超えています。")
    target = directory / filename
    if target.is_symlink():
        raise ValueError("出力先にシンボリックリンクがあります。")
    if target.exists():
        if not target.is_file() or target.stat().st_size > MAX_OUTPUT_BYTES:
            raise ValueError("同名の出力先を安全に更新できません。")
        with target.open("rb") as stream:
            old_data = stream.read(MAX_OUTPUT_BYTES + 1)
        if data == old_data:
            return False
        old = json.loads(old_data)
        if not isinstance(old, dict) or old.get("format") != FORMAT or old.get("version") != VERSION:
            raise ValueError("同名の別形式ファイルがあるため保存を中止しました。")
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=directory, prefix=".siki-export-", suffix=".tmp", delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, target)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return True


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="backslashreplace")
    parser = argparse.ArgumentParser(description="Sikiのバックアップから閲覧履歴だけを書き出します。")
    parser.add_argument("backup", type=Path)
    parser.add_argument("output_directory", type=Path)
    args = parser.parse_args()
    try:
        rows = reading_history(args.backup)
        if not rows:
            raise ValueError("対応する閲覧履歴がありません。既存の交換ファイルは維持します。")
        changed = write_snapshot(args.output_directory, rows)
    except (ValueError, OSError, sqlite3.Error, BadZipFile, RuntimeError):
        parser.exit(2, "書き出せませんでした。Sikiのバックアップ形式・サイズと保存先を確認してください。\n")
    print(f"{'書き出し完了' if changed else '変更なし'}（{len(rows)}件）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
