"""Open a selected ChMate history entry with the Siki desktop application."""
import argparse
import sys
import json
from pathlib import Path
import re
import subprocess
import unicodedata

from siki_export import FORMAT, MAX_OUTPUT_BYTES, MAX_ROWS, thread_url


def load_entries(path):
    with path.open("rb") as source:
        data = source.read(MAX_OUTPUT_BYTES + 1)
    if len(data) > MAX_OUTPUT_BYTES:
        raise ValueError("交換ファイルが大きすぎます。")
    obj = json.loads(data.decode("utf-8"))
    if (not isinstance(obj, dict) or obj.get("format") != FORMAT or type(obj.get("version")) is not int
            or obj["version"] != 1 or not isinstance(obj.get("entries"), list) or len(obj["entries"]) > MAX_ROWS):
        raise ValueError("対応していない閲覧履歴です。")
    result = []
    for entry in obj["entries"]:
        if not isinstance(entry, dict):
            raise ValueError("閲覧履歴が不正です。")
        url, title, updated = entry.get("url"), entry.get("title"), entry.get("updatedAtMs")
        if (not url or url != thread_url(url) or not isinstance(title, str) or len(title) > 512
                or type(updated) is not int or not 0 <= updated <= 253402300799999):
            raise ValueError("閲覧履歴の項目が不正です。")
        result.append((updated, title, url))
    return sorted(result, key=lambda item: item[0], reverse=True)


def display(text):
    return "".join(ch if unicodedata.category(ch)[0] != "C" else " " for ch in text)


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="backslashreplace")
    parser = argparse.ArgumentParser(description="ChMateの履歴から選んだスレをSikiで開きます。")
    parser.add_argument("history", type=Path)
    parser.add_argument("--siki", type=Path, help="Siki本体の実行ファイル。省略するとURLを表示します。")
    args = parser.parse_args()
    try:
        entries = load_entries(args.history)
        if not entries:
            print("履歴はありません。")
            return
        query = input("タイトルかサイト名で検索（全件はEnter）: ").strip().casefold()
        choices = [entry for entry in entries if query in (entry[1] + " " + entry[2]).casefold()]
        if not choices:
            print("一致するスレはありません。")
            return
        for i, (_, title, url) in enumerate(choices, 1):
            print(f"{i}. {display(title)}  {display(url)}")
        selected = input("開く番号（終了はEnter）: ").strip()
        if not selected:
            return
        if not re.fullmatch(r"[0-9]{1,5}", selected) or not 1 <= int(selected) <= len(choices):
            parser.exit(2, "一覧にある番号を入力してください。\n")
        url = choices[int(selected) - 1][2]
        if args.siki is None:
            print("SikiのURL欄に貼り付けてください。\n" + display(url))
        else:
            executable = args.siki.resolve(strict=True)
            if not executable.is_file() or executable.suffix.lower() in {".cmd", ".bat"}:
                raise ValueError("Sikiの実行ファイルを指定してください。")
            subprocess.Popen([str(executable), "--uri=" + url], shell=False)
    except (ValueError, OSError, RecursionError, EOFError) as error:
        parser.exit(2, f"開けませんでした。{display(str(error))}\n")


if __name__ == "__main__":
    main()
