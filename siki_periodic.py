"""Check a local Siki backup directory at a user-selected interval."""
import argparse
import sys
import time
from pathlib import Path
from zipfile import BadZipFile
import sqlite3

from siki_export import OUTPUT_NAME, reading_history, write_snapshot
from siki_open import phone_files, load_entries

PHONE_CACHE = "chmate-received.v1.json"


def refresh(backup_dir, exchange, received, previous):
    if not backup_dir.is_dir() or not exchange.is_dir() or not received.is_dir():
        raise ValueError("フォルダが存在しません。")
    # Process each direction independently even when a backup is missing or mid-copy.
    issues = []
    try:
        candidates = (p for p in backup_dir.iterdir() if p.is_file() and not p.is_symlink()
                      and p.suffix.lower() == ".zip")
        newest = max(candidates, key=lambda p: (p.stat().st_mtime_ns, p.name), default=None)
        if newest:
            signature = stamp(newest)
            if previous.get("pc") != signature or not (exchange / OUTPUT_NAME).is_file():
                rows = reading_history(newest)
                if rows and stamp(newest) == signature:
                    write_snapshot(exchange, rows)
                    previous["pc"] = signature
    except (OSError, ValueError, RuntimeError, BadZipFile, sqlite3.Error):
        issues.append("PC側バックアップの書き出し")
    try:
        files = phone_files(exchange)
        for newest in files:
            signature = stamp(newest)
            target = received / PHONE_CACHE
            if previous.get("phone") == signature and target.is_file():
                break
            try:
                entries = load_entries(newest)
            except (ValueError, OSError, RecursionError):
                continue
            if stamp(newest) != signature:
                continue
            rows = [{"url": url, "title": title, "updatedAtMs": updated} for updated, title, url in entries]
            write_snapshot(received, rows, filename=PHONE_CACHE)
            previous["phone"] = signature
            break
        else:
            if files:
                issues.append("スマホ側履歴の読み込み")
    except (ValueError, OSError, RecursionError):
        issues.append("スマホ側履歴の保存")
    if issues:
        raise ValueError("、".join(issues) + "を完了できませんでした。")


def stamp(path):
    st = path.stat()
    return (path.name, st.st_size, st.st_mtime_ns)


def main():
    parser = argparse.ArgumentParser(description="Siki・ChMate間の交換フォルダを定期的に更新します。")
    parser.add_argument("backup", type=Path)
    parser.add_argument("exchange", type=Path)
    parser.add_argument("received", type=Path)
    parser.add_argument("--minutes", type=int, choices=range(15, 1441), metavar="15〜1440", default=60)
    parser.add_argument("--once", action="store_true", help="一度だけ確認して終了")
    args = parser.parse_args()
    previous = {}
    while True:
        try:
            refresh(args.backup, args.exchange, args.received, previous)
        except (OSError, ValueError) as error:
            print(str(error), file=sys.stderr)
            if args.once:
                return 1
        if args.once:
            return 0
        try:
            time.sleep(args.minutes * 60)
        except KeyboardInterrupt:
            return 0


if __name__ == "__main__":
    raise SystemExit(main())
