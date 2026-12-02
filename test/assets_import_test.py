import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('asset_import', Path(__file__).parents[1] / 'scripts/import-runtime-assets.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class AssetImportTests(unittest.TestCase):
    def fixture(self, root):
        source = root / 'source'
        for name, content in {'tvui/entry.js': 'fixture', 'port2/cache/fonts/font.ttf': 'fixture', 'port2/splash/error.js': 'fixture', 'port2/data/upgrade_policy.json': '{}', 'port2/data/nonmember_policy.txt': 'fixture'}.items():
            target = source / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content)
        return source

    def test_import_records_bytes_and_keeps_source_unchanged(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = self.fixture(root)
            result = module.import_assets(source, root / 'output', 'fixture-1')
            target = Path(result['assetsDir'])
            self.assertEqual(result['fileCount'], 5)
            self.assertEqual((source / 'tvui/entry.js').read_text(), 'fixture')
            self.assertEqual((target / 'tvui/entry.js').stat().st_mode & 0o777, 0o600)
            self.assertEqual(len(json.loads((target / 'files.json').read_text())['files']), 5)

    def test_existing_asset_set_is_not_replaced(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); source = self.fixture(root)
            module.import_assets(source, root / 'output', 'fixture-1')
            with self.assertRaises(ValueError):
                module.import_assets(source, root / 'output', 'fixture-1')
            self.assertEqual((root / 'output/fixture-1/tvui/entry.js').read_text(), 'fixture')

    def test_symlink_is_rejected_without_partial_installation(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); source = self.fixture(root)
            (source / 'tvui/link.js').symlink_to(source / 'tvui/entry.js')
            with self.assertRaises(ValueError):
                module.import_assets(source, root / 'output', 'fixture-1')
            self.assertEqual(list((root / 'output').iterdir()), [])


if __name__ == '__main__':
    unittest.main()
