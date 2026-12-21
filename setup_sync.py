"""Install or update the Siki plugin, and create its MEGA sync settings."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import threading


PLUGIN = 'siki-haiagaru-sync'
RECEIVED_SITE = 'gpbc-plugin-haiagaru-sync-received'
WORKER = 'siki-sync-worker.exe' if sys.platform == 'win32' else 'siki-sync-worker'
PLUGIN_FILES = (
    'index.js', 'package.json', 'package-lock.json', 'README.md', 'docs',
    'test_mega_transport.js',
    'sync-settings.html', 'sync-settings.js', 'sync-history.html', 'sync-history.js', 'sync-history.css',
    'mega-login.html', 'mega-login.css', 'mega-login.js', 'mega-transport.js',
    'siki_export.py', 'siki_open.py', 'siki_periodic.py', 'siki_profile_sync.py',
    'sync-config.example.json', RECEIVED_SITE,
)
SAVED_STATE = (
    '.siki-haiagaru-mega-session.v1.enc', '.siki-haiagaru-mega-credentials.v1.enc',
    '.siki-haiagaru-sync-state.json',
)


def default_paths() -> tuple[Path, Path]:
    home = Path.home()
    if sys.platform == 'win32':
        return (Path(os.getenv('APPDATA', home / 'AppData/Roaming')) / 'Siki/profile',
                Path(os.getenv('LOCALAPPDATA', home / 'AppData/Local')) / 'Siki-Haiagaru-Sync/exchange')
    if sys.platform == 'darwin':
        support = home / 'Library/Application Support'
        return support / 'siki/profile', support / 'Siki-Haiagaru-Sync/exchange'
    return (Path(os.getenv('XDG_CONFIG_HOME') or home / '.config') / 'siki/profile',
            Path(os.getenv('XDG_DATA_HOME') or home / '.local/share') / 'siki-haiagaru-sync/exchange')


def is_link(path: Path) -> bool:
    if not os.path.lexists(path):
        return False
    entry = path.lstat()
    return stat.S_ISLNK(entry.st_mode) or bool(
        getattr(entry, 'st_file_attributes', 0) & getattr(stat, 'FILE_ATTRIBUTE_REPARSE_POINT', 0))


def installed_config(plugins: Path) -> dict:
    config = plugins / PLUGIN / 'sync-config.json'
    if is_link(config) or not config.is_file() or config.stat().st_size > 16384:
        return {}
    try:
        values = json.loads(config.read_text(encoding='utf-8'))
    except (ValueError, OSError):
        return {}
    return values if isinstance(values, dict) else {}


def install(profile: Path, plugins: Path, exchange: Path, minutes: int, source: Path) -> tuple[Path, Path | None]:
    profile, plugins, exchange = (item.expanduser().resolve() for item in (profile, plugins, exchange))
    target = plugins / PLUGIN
    if not (profile / 'pastlog.sqlite').is_file():
        raise ValueError('Sikiのプロファイルを確認できません。Sikiの「Tools → Home Path」を指定してください。')
    if not 5 <= minutes <= 1440:
        raise ValueError('同期間隔は5〜1440分で指定してください。')
    if exchange in (profile, plugins, target) or exchange.is_relative_to(plugins) or target.is_relative_to(exchange):
        raise ValueError('同期の作業フォルダには、プラグインと別のフォルダを指定してください。')
    site = plugins / RECEIVED_SITE
    if is_link(site) or site.exists() and (not site.is_dir() or not (site / 'package.json').is_file()
            or json.loads((site / 'package.json').read_text(encoding='utf-8')).get('name') != RECEIVED_SITE):
        raise ValueError('同期受信スレ一覧の配置先を確認してください。')
    if is_link(target) or target.exists() and not target.is_dir():
        raise ValueError('プラグインの配置先を確認してください。')
    if target.exists():
        manifest = target / 'package.json'
        if is_link(manifest) or not manifest.is_file() or manifest.stat().st_size > 65536:
            raise ValueError('配置先に別のファイルがあります。プラグインフォルダを確認してください。')
        metadata = json.loads(manifest.read_text(encoding='utf-8'))
        if not isinstance(metadata, dict) or metadata.get('name') != PLUGIN:
            raise ValueError('配置先に別のプラグインがあります。')

    plugins.mkdir(parents=True, exist_ok=True)
    exchange.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.siki-sync-setup-', dir=plugins) as temp:
        staged = Path(temp) / PLUGIN
        staged.mkdir()
        for name in PLUGIN_FILES:
            origin = source / name
            if name == RECEIVED_SITE and not origin.is_dir():
                origin = source.parent / RECEIVED_SITE
            if origin.is_dir():
                shutil.copytree(origin, staged / name)
            else:
                shutil.copy2(origin, staged / name)
        if (source / WORKER).is_file():
            shutil.copy2(source / WORKER, staged / WORKER)
            shutil.copytree(source / 'node_modules', staged / 'node_modules')
        else:
            npm = shutil.which('npm.cmd' if sys.platform == 'win32' else 'npm')
            if not npm:
                raise ValueError('ソース版のセットアップにはNode.jsとnpmが必要です。')
            subprocess.run([npm, 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'],
                           cwd=staged, check=True, capture_output=True, timeout=180)

        config = {
            'profileDirectory': str(profile), 'exchangeDirectory': str(exchange),
            'intervalMinutes': minutes, 'megaDirect': True,
        }
        previous_config = installed_config(plugins)
        for key in ('autoSync', 'syncOnStartup', 'importNativeHistory', 'showReceivedTab', 'sendThreadDetails',
                    'syncReadingHistory', 'syncThreadFavorites', 'syncReadPosition', 'syncPostHistory', 'syncResponseCounts', 'sendPostDetails',
                    'sendResponseCounts', 'receivePostHistory', 'receiveResponseCounts', 'syncBoardFavorites', 'syncOwnMarks'):
            value = previous_config.get(key)
            if isinstance(value, bool):
                config[key] = value
        if not (staged / WORKER).is_file():
            config.update(pythonExecutable=sys.executable, pythonArgs=['-I'])
        (staged / 'sync-config.json').write_text(json.dumps(config, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

        staged_site = Path(temp) / RECEIVED_SITE
        (staged / RECEIVED_SITE).rename(staged_site)
        site_backup = Path(temp) / 'previous-received-site'
        backup = None
        state_to_move = []
        if target.exists():
            for name in SAVED_STATE:
                saved = target / name
                if is_link(saved):
                    raise ValueError('保存済みの同期状態の配置を確認してください。')
                if saved.is_file():
                    state_to_move.append(name)
            # Siki discovers one level of plugin folders. Keep the previous
            # installation one level deeper, including any user-managed files.
            backup = Path(tempfile.mkdtemp(prefix='.siki-sync-backup-', dir=plugins)) / PLUGIN
            target.rename(backup)
        moved = []
        try:
            if backup is not None:
                for name in state_to_move:
                    (backup / name).rename(staged / name)
                    moved.append(name)
            if site.exists():
                site.rename(site_backup)
            staged_site.rename(site)
            staged.rename(target)
        except OSError:
            if not staged_site.exists() and site.exists():
                site.rename(staged_site)
            if site_backup.exists():
                site_backup.rename(site)
            if backup is not None:
                for name in moved:
                    (staged / name).rename(backup / name)
                backup.rename(target)
            raise
    return target, backup


def bundled_source() -> Path:
    if getattr(sys, 'frozen', False):
        return Path(sys._MEIPASS) / 'plugin'
    return Path(__file__).resolve().parent


def main() -> None:
    parser = argparse.ArgumentParser(description='Siki・ChMate 同期のセットアップ')
    parser.add_argument('--profile', type=Path, help='画面を使わずにセットアップする場合のSikiプロファイル')
    parser.add_argument('--plugins', type=Path, help='独自の Plugin Directory')
    parser.add_argument('--exchange', type=Path, help='同期のローカル作業フォルダ')
    parser.add_argument('--minutes', type=int, default=10, help='同期の間隔（分）')
    args = parser.parse_args()
    default_profile, default_exchange = default_paths()
    source = bundled_source()
    if args.profile is not None:
        try:
            target, _ = install(args.profile, args.plugins or args.profile / 'plugins',
                                args.exchange or default_exchange, args.minutes, source)
        except (ValueError, OSError, subprocess.SubprocessError) as error:
            parser.exit(1, f'{error}\n')
        print(target)
    else:
        show_window(default_profile, default_exchange, source)


def show_window(profile: Path, exchange: Path, source: Path) -> None:
    import tkinter as tk
    from tkinter import filedialog, messagebox, ttk

    root = tk.Tk()
    root.title('Siki・ChMate 同期セットアップ')
    root.minsize(680, 365)
    frame = ttk.Frame(root, padding=24)
    frame.grid(sticky='nsew')
    root.columnconfigure(0, weight=1)
    frame.columnconfigure(0, weight=1)
    body = ttk.Frame(frame)
    body.grid(row=1, column=0, sticky='ew')
    body.columnconfigure(1, weight=1)
    profile_value = tk.StringVar(value=str(profile))
    plugin_value = tk.StringVar()
    previous = installed_config(profile / 'plugins')
    exchange_value = tk.StringVar(value=previous.get('exchangeDirectory') or '')
    minutes = tk.StringVar(value=str(previous.get('intervalMinutes', 10)))
    status = tk.StringVar(value='Sikiを終了してからセットアップしてください。')
    ttk.Label(frame, text='SikiにChMate同期を追加', font=('TkDefaultFont', 17, 'bold')).grid(row=0, sticky='w', pady=(0, 16))

    def folder(row, label, variable):
        ttk.Label(body, text=label).grid(row=row, column=0, sticky='w', padx=(0, 12), pady=6)
        ttk.Entry(body, textvariable=variable).grid(row=row, column=1, sticky='ew', pady=6)

        def browse():
            directory = filedialog.askdirectory(parent=root, initialdir=variable.get() or profile_value.get())
            if directory:
                variable.set(directory)

        ttk.Button(body, text='参照…', command=browse).grid(row=row, column=2, padx=(8, 0))

    folder(0, 'Sikiのプロファイル', profile_value)
    folder(1, 'プラグインフォルダ（任意）', plugin_value)
    folder(2, '同期の作業フォルダ（任意）', exchange_value)
    ttk.Label(body, text='同期間隔（分）').grid(row=3, column=0, sticky='w', pady=6)
    ttk.Spinbox(body, from_=5, to=1440, textvariable=minutes, width=8).grid(row=3, column=1, sticky='w')
    ttk.Label(frame, textvariable=status, wraplength=600).grid(row=3, column=0, sticky='w', pady=(14, 0))

    def finish(message: str | None, backup: Path | None = None) -> None:
        button.state(['!disabled'])
        if message is not None:
            status.set('セットアップに失敗しました。')
            messagebox.showerror(root.title(), message, parent=root)
            return
        status.set('Sikiの設定 → プラグインで siki-haiagaru-sync を有効にし、Sikiを再起動してください。')
        details = status.get() + '\n\n再起動後にスマートフォンと同じMEGAアカウントでログインしてください。'
        if backup is not None:
            details += f'\n\n変更前のプラグインと同期設定を保存しました。\n{backup}'
        messagebox.showinfo(root.title(), details, parent=root)

    def start():
        if not profile_value.get().strip():
            return finish('Sikiのプロファイルを指定してください。')
        try:
            interval = int(minutes.get())
        except ValueError:
            return finish('同期間隔は5〜1440分で指定してください。')
        selected = Path(profile_value.get().strip())
        plugins = Path(plugin_value.get().strip()) if plugin_value.get().strip() else selected / 'plugins'
        working = Path(exchange_value.get().strip()) if exchange_value.get().strip() else exchange
        button.state(['disabled'])
        status.set('プラグインを配置しています…')

        def work():
            try:
                _, backup = install(selected, plugins, working, interval, source)
            except (ValueError, OSError, subprocess.SubprocessError) as error:
                root.after(0, finish, str(error))
            else:
                root.after(0, finish, None, backup)

        threading.Thread(target=work, daemon=True).start()

    button = ttk.Button(frame, text='セットアップ', command=start)
    button.grid(row=2, sticky='e', pady=(16, 0))
    root.protocol('WM_DELETE_WINDOW', lambda: root.destroy() if not button.instate(['disabled']) else None)
    root.mainloop()


if __name__ == '__main__':
    main()
