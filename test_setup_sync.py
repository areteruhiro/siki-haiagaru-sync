import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from setup_sync import PLUGIN, PLUGIN_FILES, RECEIVED_SITE, SAVED_STATE, WORKER, install


class SetupTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='siki-setup-')
        self.addCleanup(temp.cleanup)
        folder = Path(temp.name)
        self.profile = folder / 'Siki プロファイル'
        self.profile.mkdir()
        (self.profile / 'pastlog.sqlite').touch()
        self.plugins = folder / 'Plugin Directory'
        self.exchange = folder / '同期'
        self.payload = folder / 'payload'
        self.payload.mkdir()
        for name in PLUGIN_FILES:
            payload = self.payload / name
            if name == RECEIVED_SITE:
                payload.mkdir()
                (payload / 'package.json').write_text(json.dumps({'name': RECEIVED_SITE}), encoding='utf-8')
            else:
                payload.write_text('', encoding='utf-8')
        (self.payload / 'package.json').write_text(json.dumps({'name': PLUGIN}), encoding='utf-8')
        (self.payload / WORKER).touch()
        (self.payload / 'node_modules').mkdir()

    def install(self, minutes):
        return install(self.profile, self.plugins, self.exchange, minutes, self.payload)

    def test_fresh_install_and_update(self):
        target, backup = self.install(10)
        self.assertIsNone(backup)
        self.assertTrue((self.plugins / RECEIVED_SITE / 'package.json').is_file())
        config = target / 'sync-config.json'
        self.assertEqual(json.loads(config.read_text(encoding='utf-8')), {
            'profileDirectory': str(self.profile.resolve()), 'exchangeDirectory': str(self.exchange.resolve()),
            'intervalMinutes': 10, 'megaDirect': True,
        })
        for name in SAVED_STATE:
            (target / name).write_text('fixture', encoding='utf-8')
        saved = json.loads(config.read_text(encoding='utf-8'))
        saved.update(autoSync=False, syncOnStartup=False)
        config.write_text(json.dumps(saved), encoding='utf-8')
        _, backup = self.install(30)
        updated = json.loads(config.read_text(encoding='utf-8'))
        self.assertEqual(updated['intervalMinutes'], 30)
        self.assertIs(updated['autoSync'], False)
        self.assertIs(updated['syncOnStartup'], False)
        self.assertEqual(json.loads((backup / 'sync-config.json').read_text(encoding='utf-8'))['intervalMinutes'], 10)
        for name in SAVED_STATE:
            self.assertEqual((target / name).read_text(encoding='utf-8'), 'fixture')
            self.assertFalse((backup / name).exists())

    def test_failed_update_restores_active_plugin(self):
        target, _ = self.install(10)
        (target / SAVED_STATE[0]).write_bytes(b'fixture')
        rename = Path.rename

        def fail_install(path, destination):
            if path.parent.name.startswith('.siki-sync-setup-') and path.name == PLUGIN:
                raise OSError('install failure')
            return rename(path, destination)

        with patch.object(Path, 'rename', fail_install), self.assertRaises(OSError):
            self.install(20)
        self.assertEqual((target / SAVED_STATE[0]).read_bytes(), b'fixture')
        self.assertEqual(json.loads((target / 'sync-config.json').read_text(encoding='utf-8'))['intervalMinutes'], 10)

    def test_unrelated_plugin_stays_in_place(self):
        occupied = self.plugins / PLUGIN
        occupied.mkdir(parents=True)
        manifest = occupied / 'package.json'
        manifest.write_text('{"name":"unrelated"}', encoding='utf-8')
        with self.assertRaises(ValueError):
            self.install(10)
        self.assertEqual(json.loads(manifest.read_text(encoding='utf-8'))['name'], 'unrelated')
