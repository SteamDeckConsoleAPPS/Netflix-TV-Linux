"""Synthetic renderer startup checks; no Netflix assets or playback are used."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
CAPABILITIES = '{"frameFormats":["rgba","i420"],"frameProtocol":"NTV1","maxDimension":8191}\n'
BACKENDS = {'x11', 'wayland', 'offscreen', 'kmsdrm', 'dummy', 'cocoa', 'windows', 'unknown'}
CODES = {'GRAPHICS_READY', 'SDL_INIT_FAILED', 'WINDOW_CREATE_FAILED',
         'GL_CONTEXT_FAILED', 'GL_SHADER_FAILED', 'GL_RENDER_FAILED'}


class GraphicsProbeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        candidate = os.environ.get('NETFLIX_TV_NATIVE_VIEWER_TEST')
        cls.temporary = tempfile.TemporaryDirectory()
        if candidate:
            cls.viewer = str(Path(candidate).resolve())
            if not Path(cls.viewer).is_file():
                raise unittest.SkipTest('The requested viewer candidate is unavailable')
            return
        if not shutil.which('gcc') or not shutil.which('pkg-config'):
            raise unittest.SkipTest('Native build tools are unavailable')
        flags = subprocess.run(['pkg-config', '--cflags', '--libs', 'sdl2', 'glesv2'],
                               capture_output=True, text=True, timeout=5)
        if flags.returncode:
            raise unittest.SkipTest('SDL2 and GLES development files are unavailable')
        cls.viewer = str(Path(cls.temporary.name) / 'scene_viewer')
        subprocess.run(['gcc', '-O2', '-pthread', '-o', cls.viewer,
                        str(ROOT / 'src/native/scene_viewer.c'), *flags.stdout.split(), '-lm'],
                       check=True, capture_output=True, timeout=40)

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def probe(self, driver):
        env = dict(os.environ, SDL_VIDEODRIVER=driver)
        env.pop('NETFLIX_TV_RUNTIME_DIR', None)
        return subprocess.run([self.viewer, '--check-graphics'], env=env,
                              capture_output=True, text=True, timeout=8)

    def report(self, result):
        value = json.loads(result.stdout)
        self.assertEqual(set(value), {'schemaVersion', 'status', 'code', 'backend'})
        self.assertEqual(value['schemaVersion'], 1)
        self.assertIn(value['backend'], BACKENDS)
        self.assertIn(value['code'], CODES)
        self.assertEqual(value['status'], 'ready' if value['code'] == 'GRAPHICS_READY' else 'failed')
        self.assertEqual(result.returncode, 0 if value['status'] == 'ready' else 70)
        return value

    def test_headless_capabilities_remain_byte_for_byte_unchanged(self):
        env = dict(os.environ, SDL_VIDEODRIVER='not-a-real-video-driver')
        env.pop('NETFLIX_TV_RUNTIME_DIR', None)
        result = subprocess.run([self.viewer, '--capabilities'], env=env,
                                capture_output=True, text=True, timeout=5)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout, CAPABILITIES)
        self.assertEqual(result.stderr, '')

    def test_bad_driver_returns_fixed_json_without_paths_or_raw_errors(self):
        secret = 'invalid-driver-PRIVATE_DEVICE_VALUE'
        result = self.probe(secret)
        self.assertEqual(self.report(result), {'schemaVersion': 1, 'status': 'failed',
                                             'code': 'SDL_INIT_FAILED', 'backend': 'unknown'})
        self.assertNotIn(secret, result.stdout + result.stderr)
        self.assertEqual(result.stderr, '')

    def test_dummy_driver_does_not_claim_graphics_ready(self):
        result = self.probe('dummy')
        value = self.report(result)
        self.assertEqual(value['status'], 'failed')
        self.assertIn(value['code'], {'SDL_INIT_FAILED', 'WINDOW_CREATE_FAILED', 'GL_CONTEXT_FAILED'})

    def test_offscreen_context_compiles_links_draws_and_reads_a_real_pixel(self):
        result = self.probe('offscreen')
        value = self.report(result)
        if value['code'] in {'SDL_INIT_FAILED', 'WINDOW_CREATE_FAILED', 'GL_CONTEXT_FAILED'}:
            self.skipTest('The host has no usable SDL offscreen GLES3 context')
        self.assertEqual(value, {'schemaVersion': 1, 'status': 'ready',
                                 'code': 'GRAPHICS_READY', 'backend': 'offscreen'})


if __name__ == '__main__':
    unittest.main()
