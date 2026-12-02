import os
from pathlib import Path
import shutil
import subprocess
import sys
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
                        str(ROOT / 'src/native/cdmhost.cpp'), '-pthread',
                        *([] if sys.platform == 'darwin' else ['-ldl']),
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


class SocketWriterTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not shutil.which('g++'):
            raise unittest.SkipTest('g++ is unavailable')
        cls.temporary = tempfile.TemporaryDirectory()
        work = Path(cls.temporary.name)
        # Compile the actual writer body, not a second implementation of it.
        source = (ROOT / 'src/native/cdmhost.cpp').read_text()
        writer = source.split('static bool write_full(', 1)[1].split('static std::string S(', 1)[0]
        harness = work / 'socket_writer.cpp'
        harness.write_text('''#include <sys/socket.h>
#include <unistd.h>
#include <signal.h>
#include <stdint.h>
#include <errno.h>
#include <string.h>
static bool write_full(''' + writer + r'''
int main() {
    signal(SIGPIPE, SIG_DFL);
    int pair[2];
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, pair)) return 10;
    close(pair[1]);
    if (write_full(pair[0], "closed", 6)) return 11;
    close(pair[0]);
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, pair)) return 12;
    char received[4] = {};
    if (!write_full(pair[0], "test", 4) || read(pair[1], received, 4) != 4 ||
        memcmp(received, "test", 4)) return 13;
    close(pair[0]); close(pair[1]);
    return 0;
}
''')
        cls.probe = work / 'socket_writer'
        subprocess.run(['g++', '-std=c++17', str(harness), '-o', str(cls.probe)], check=True)
        # Exercise Darwin's separate API branch on non-Darwin CI as a bounded
        # syscall fixture. This is not a claim that macOS itself was tested.
        darwin = work / 'darwin_socket_writer.cpp'
        darwin.write_text(r'''#include <sys/socket.h>
#include <stdint.h>
#include <errno.h>
#undef MSG_NOSIGNAL
#ifndef SO_NOSIGPIPE
#define SO_NOSIGPIPE 0x1022
#endif
static int options, sends, option_result, failure, seen_flags;
static int fixture_setsockopt(int, int level, int name, const void* value, socklen_t size) {
    options++;
    if (level != SOL_SOCKET || name != SO_NOSIGPIPE || size != sizeof(int) ||
        *static_cast<const int*>(value) != 1) failure = 1;
    return option_result;
}
static ssize_t fixture_send(int, const void*, size_t size, int flags) {
    sends++; seen_flags |= flags;
    if (sends == 1) { errno = EINTR; return -1; }
    return size > 1 ? 1 : size;
}
#define setsockopt fixture_setsockopt
#define send fixture_send
static bool write_full(''' + writer + r'''
int main() {
    option_result = -1;
    if (write_full(9, "test", 4) || options != 1 || sends) return 20;
    option_result = 0;
    if (!write_full(9, "test", 4) || options != 2 || sends != 5 ||
        seen_flags || failure) return 21;
    return 0;
}
''')
        cls.darwin_probe = work / 'darwin_socket_writer'
        subprocess.run(['g++', '-std=c++17', str(darwin), '-o', str(cls.darwin_probe)], check=True)

    @classmethod
    def tearDownClass(cls):
        if hasattr(cls, 'temporary'):
            cls.temporary.cleanup()

    def test_closed_client_cannot_kill_host_with_default_sigpipe_handler(self):
        result = subprocess.run([str(self.probe)], capture_output=True, timeout=3)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b'')
        self.assertEqual(result.stderr, b'')

    def test_darwin_socket_option_failure_partial_writes_and_eintr_fixture(self):
        result = subprocess.run([str(self.darwin_probe)], capture_output=True, timeout=3)
        self.assertEqual(result.returncode, 0)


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
