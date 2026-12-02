"""Keep host graphics ABI libraries out of the private AppImage closure."""
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest import mock

SOURCE = Path(__file__).resolve().parents[1] / 'packaging/bundle-native.py'


def load_bundler():
    spec = importlib.util.spec_from_file_location('packaging_bundle_native', SOURCE)
    module = importlib.util.module_from_spec(spec)
    # Importing the classifier for validation must not create /out or stage files.
    with mock.patch.object(Path, 'mkdir', side_effect=AssertionError('import wrote a directory')):
        spec.loader.exec_module(module)
    return module


class PackagingHostLibrariesTests(unittest.TestCase):
    def setUp(self):
        self.bundler = load_bundler()

    def test_driver_and_display_client_families_use_the_host(self):
        names = [
            'ld-linux-x86-64.so.2', 'libc.so.6', 'libm.so.6',
            'libstdc++.so.6', 'libgcc_s.so.1', 'libGL.so.1',
            'libEGL.so.1', 'libGLESv2.so.2', 'libGLdispatch.so.0',
            'libdrm.so.2', 'libdrm_amdgpu.so.1', 'libgbm.so.1',
            'libwayland-client.so.0', 'libwayland-server.so.0',
            'libwayland-egl.so.1', 'libwayland-cursor.so.0',
            'libX11.so.6', 'libX11-xcb.so.1', 'libxcb.so.1',
            'libxcb-dri3.so.0', 'libxcb-shm.so.0', 'libxcb-present.so.0',
            'libxkbcommon.so.0', 'libxkbcommon-x11.so.0',
        ]
        for name in names:
            with self.subTest(name=name):
                self.assertTrue(self.bundler.is_host_library(name))

    def test_codec_text_tls_and_software_dependencies_remain_private(self):
        # In particular, x264/x265 are codecs, not X11 client libraries. Retaining
        # Expat/zstd is supported by the actual Mesa EGL/GLX load regression.
        for name in ['libSDL2-2.0.so.0', 'libasound.so.2', 'libpulse.so.0',
                     'libavcodec.so.58', 'libx264.so.163', 'libx265.so.199',
                     'libexpat.so.1', 'libzstd.so.1', 'libffi.so.8',
                     'libglib-2.0.so.0', 'libjpeg.so.8', 'libssl.so.3',
                     'libcrypto.so.3', 'libfontconfig.so.1']:
            with self.subTest(name=name):
                self.assertFalse(self.bundler.is_host_library(name))

    def test_closure_records_host_requirements_without_copying_them(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            self.bundler.LIB = root / 'bundle'
            self.bundler.LIB.mkdir()
            host = root / 'libwayland-client.so.0'
            host.write_bytes(b'old-client-that-must-not-shadow-host')
            private = root / 'libavcodec.so.58'
            private.write_bytes(b'private-codec')
            with mock.patch.object(self.bundler, 'owner'):
                self.bundler.bundle_dependency(host)
                self.bundler.bundle_dependency(private)
            self.assertEqual(self.bundler.excluded, {'libwayland-client.so.0'})
            self.assertFalse((self.bundler.LIB / host.name).exists())
            self.assertEqual((self.bundler.LIB / private.name).read_bytes(), b'private-codec')
            self.assertEqual(host.read_bytes(), b'old-client-that-must-not-shadow-host')

    def test_private_library_name_conflicts_still_fail_closed(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            self.bundler.LIB = root / 'bundle'
            self.bundler.LIB.mkdir()
            private = root / 'libavcodec.so.58'
            private.write_bytes(b'new-codec')
            target = self.bundler.LIB / private.name
            target.write_bytes(b'existing-codec')
            with self.assertRaisesRegex(SystemExit, 'Conflicting library name'):
                self.bundler.bundle_dependency(private)
            self.assertEqual(target.read_bytes(), b'existing-codec')


if __name__ == '__main__':
    unittest.main()
