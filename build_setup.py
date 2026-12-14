"""Build a standalone setup program for the current OS and architecture."""
import argparse
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from setup_sync import PLUGIN_FILES, WORKER


def run() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    output = args.output.resolve()
    project = Path(__file__).resolve().parent
    npm = shutil.which('npm.cmd' if sys.platform == 'win32' else 'npm')
    if not npm:
        parser.error('Node.js and npm are required to build')

    with tempfile.TemporaryDirectory(prefix='siki-sync-build-') as temp:
        scratch = Path(temp)
        payload = scratch / 'payload'
        payload.mkdir()
        for name in PLUGIN_FILES:
            entry = project / name
            if entry.is_dir():
                shutil.copytree(entry, payload / name)
            else:
                shutil.copy2(entry, payload / name)
        subprocess.run([npm, 'ci', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund'], cwd=payload, check=True)
        packer = [sys.executable, '-m', 'PyInstaller', '--noconfirm', '--onefile',
                  '--specpath', str(scratch), '--workpath', str(scratch / 'work')]
        subprocess.run([*packer, '--console', '--distpath', str(payload), '--name', Path(WORKER).stem,
                        str(project / 'setup_worker.py')], check=True, cwd=project)
        # A console gives unattended builds meaningful output. On Windows the
        # graphical launcher hides it during a normal double-click.
        mode = ['--hide-console', 'minimize-early'] if sys.platform == 'win32' else []
        subprocess.run([*packer, *mode, '--distpath', str(output), '--name', 'Siki-Haiagaru-Setup',
                        '--add-data', f'{payload}:plugin', str(project / 'setup_sync.py')], check=True, cwd=project)


if __name__ == '__main__':
    run()
