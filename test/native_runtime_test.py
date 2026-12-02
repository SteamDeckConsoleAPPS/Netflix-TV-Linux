import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class RuntimePathTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not shutil.which('gcc'):
            raise unittest.SkipTest('gcc is unavailable')
        cls.temporary = tempfile.TemporaryDirectory()
        cls.work = Path(cls.temporary.name)
        source = cls.work / 'path_probe.c'
        source.write_text('''#include "runtime_paths.h"
int main(int argc, char **argv) {
    char out[PATH_MAX];
    if (ntv_runtime_path(out, sizeof out, argc > 1 ? argv[1] : "cdm.sock")) return 64;
    puts(out); return 0;
}
''')
        cls.probe = cls.work / 'path_probe'
        subprocess.run(['gcc', '-I', str(ROOT / 'src/native'), str(source), '-o',
                        str(cls.probe)], check=True)

    @classmethod
    def tearDownClass(cls):
        if hasattr(cls, 'temporary'):
            cls.temporary.cleanup()

    def probe_path(self, directory=None, leaf='cdm.sock'):
        env = dict(os.environ)
        env.pop('NETFLIX_TV_RUNTIME_DIR', None)
        if directory is not None:
            env['NETFLIX_TV_RUNTIME_DIR'] = str(directory)
        return subprocess.run([str(self.probe), leaf], env=env, text=True,
                              capture_output=True)

    def test_explicit_private_directory_required(self):
        self.assertEqual(self.probe_path().returncode, 64)
        self.assertEqual(self.probe_path('relative').returncode, 64)

    def test_owned_private_directory_accepted(self):
        with tempfile.TemporaryDirectory() as name:
            result = self.probe_path(name)
            self.assertEqual(result.returncode, 0)
            self.assertEqual(result.stdout.strip(), str(Path(name) / 'cdm.sock'))

    def test_shared_directory_and_symlink_rejected(self):
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name) / 'shared'
            directory.mkdir(mode=0o777)
            directory.chmod(0o777)
            self.assertEqual(self.probe_path(directory).returncode, 64)
            target = Path(name) / 'private'
            target.mkdir(mode=0o700)
            link = Path(name) / 'link'
            link.symlink_to(target, target_is_directory=True)
            self.assertEqual(self.probe_path(link).returncode, 64)

    def test_private_output_rejects_symlink_and_hardlink_without_truncating(self):
        source = self.work / 'output_probe.c'
        source.write_text('#include "runtime_paths.h"\nint main(int argc, char **argv) {\n    if (argc != 2) return 64;\n    FILE *f = ntv_private_file(argv[1]);\n    if (!f) return 64;\n    fputs("ok", f); fclose(f); return 0;\n}\n')
        output_probe = self.work / 'output_probe'
        subprocess.run(['gcc', '-I', str(ROOT / 'src/native'), str(source), '-o',
                        str(output_probe)], check=True)
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            original = directory / 'original'
            original.write_text('keep')
            link = directory / 'link'
            link.symlink_to(original)
            result = subprocess.run([str(output_probe), str(link)])
            self.assertEqual(result.returncode, 64)
            self.assertEqual(original.read_text(), 'keep')
            link.unlink()
            os.link(original, link)
            result = subprocess.run([str(output_probe), str(link)])
            self.assertEqual(result.returncode, 64)
            self.assertEqual(original.read_text(), 'keep')
            link.unlink()
            destination = directory / 'frame.ppm'
            result = subprocess.run([str(output_probe), str(destination)])
            self.assertEqual(result.returncode, 0)
            self.assertEqual(destination.stat().st_mode & 0o777, 0o600)

    def test_child_paths_cannot_escape_runtime_directory(self):
        with tempfile.TemporaryDirectory() as name:
            for leaf in ['..', '.', '../other', 'nested/socket', '']:
                with self.subTest(leaf=leaf):
                    self.assertEqual(self.probe_path(name, leaf).returncode, 64)


class CdmStartupTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not shutil.which('g++'):
            raise unittest.SkipTest('g++ is unavailable')
        cls.temporary = tempfile.TemporaryDirectory()
        cls.binary = Path(cls.temporary.name) / 'cdmhost'
        subprocess.run(['g++', '-std=c++17', '-Wno-attributes',
                        str(ROOT / 'src/native/cdmhost.cpp'), '-ldl', '-pthread',
                        '-o', str(cls.binary)], check=True)

    @classmethod
    def tearDownClass(cls):
        if hasattr(cls, 'temporary'):
            cls.temporary.cleanup()

    def test_explicit_store_is_validated_before_loading_external_library(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            runtime = root / 'runtime'
            runtime.mkdir(mode=0o700)
            store = root / 'store'
            store.mkdir(mode=0o777)
            store.chmod(0o777)
            env = dict(os.environ, NETFLIX_TV_RUNTIME_DIR=str(runtime),
                       NETFLIX_TV_CDM_STORE_DIR=str(store))
            result = subprocess.run([str(self.binary), '/not-a-cdm'], env=env,
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 73)
            self.assertIn('CDM_STORE_NOT_PRIVATE', result.stderr)
            store.chmod(0o700)
            result = subprocess.run([str(self.binary), '/not-a-cdm'], env=env,
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 1)
            self.assertIn('dlopen', result.stderr)
            self.assertFalse((runtime / 'cdm.sock').exists())


class NativeSourceTests(unittest.TestCase):
    def test_hardware_protection_cannot_be_selected_through_environment(self):
        source = (ROOT / 'src/native/cdmhost.cpp').read_text()
        self.assertNotIn('CDM_OPS', source)
        self.assertNotIn('kLinkTypeHDMI', source)
        self.assertNotIn('kProtectionHDCP', source)
        self.assertIn('OnQueryOutputProtectionStatus(cdm::kQueryFailed, 0, 0)', source)

    def test_helpers_do_not_use_global_temporary_paths(self):
        for filename in ['cdmhost.cpp', 'scene_viewer.c', 'imgtext.py']:
            with self.subTest(filename=filename):
                self.assertNotIn('/tmp/', (ROOT / 'src/native' / filename).read_text())

    def test_provisioning_does_not_embed_a_service_key(self):
        source = (ROOT / 'src/native/cdmhost.cpp').read_text()
        self.assertNotIn('AIza', source)
        self.assertIn('PROVISIONING_URL_REQUIRED', source)


if __name__ == '__main__':
    unittest.main()
