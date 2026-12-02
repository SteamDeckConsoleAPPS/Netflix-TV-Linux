"""Synthetic offscreen pixels for explicit rounded descendant clipping."""
import os
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


def pixel(image, x, y):
    width, _, pixels = image
    at = (y * width + x) * 3
    return tuple(pixels[at:at + 3])


class RoundedDescendantClipTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        candidate = os.environ.get('NETFLIX_TV_NATIVE_VIEWER_TEST')
        if not candidate or not Path(candidate).is_file():
            raise unittest.SkipTest('Set NETFLIX_TV_NATIVE_VIEWER_TEST for actual SDL/GLES pixel tests')
        cls.viewer = str(Path(candidate).resolve())

    def render(self, body, label):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            white = root / 'white.rgba'
            white.write_bytes(struct.pack('<II', 32, 32) + bytes((255, 255, 255, 255)) * 32 * 32)
            video = root / 'gibbon_video_0.rgba'
            video.write_bytes(b'NTV1' + struct.pack('<5I', 64, 64, 1, 1, 1) +
                              bytes([81]) * 64 * 64 + bytes([90]) * 32 * 32 + bytes([240]) * 32 * 32)
            white.chmod(0o600); video.chmod(0o600)
            body = body.replace('{image}', str(white)).replace('{video}', str(video))
            scene = root / 'scene.txt'
            scene.write_text('VIEW 320 240\nW 0 0 0 320 240 000000ff 1 1\n' + body)
            state = root / 'window.txt'; state.write_text('0 320 240 -1 -1\n')
            shot = root / 'snapshot.ppm'
            env = dict(os.environ, NETFLIX_TV_RUNTIME_DIR=name, NETFLIX_TV_FRAME_DIR=name,
                       SDL_VIDEODRIVER='offscreen', SDL_AUDIODRIVER='dummy', LIBGL_ALWAYS_SOFTWARE='1',
                       NOSPLASH='1', WINDOW_STATE=str(state), SNAP=str(shot), SNAPFRAMES='3')
            for key in ['NETFLIX_FULLSCREEN', 'GAMESCOPE_WAYLAND_DISPLAY', 'SteamGamepadUI']:
                env.pop(key, None)
            result = subprocess.run([self.viewer, str(scene)], env=env, capture_output=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stderr.decode(errors='replace'))
            self.assertNotIn(b'shader:', result.stderr)
            data = shot.read_bytes()
            magic, dimensions, maximum, pixels = data.split(b'\n', 3)
            self.assertEqual(magic, b'P6'); self.assertEqual(maximum, b'255')
            width, height = map(int, dimensions.split())
            self.assertEqual((width, height), (320, 240)); self.assertEqual(len(pixels), width * height * 3)
            proof = os.environ.get('NETFLIX_TV_NATIVE_CLIP_PROOF_DIR')
            if proof:
                out = Path(proof) / (label + '.ppm'); out.write_bytes(data); out.chmod(0o600)
            return width, height, pixels

    def test_solid_descendant_is_clipped_and_sibling_stack_is_restored(self):
        image = self.render('W 1 20 20 100 100 00000000 1 1\nK 30\nC 1\n'
                            'W 2 0 0 100 100 00ff00ff 1 1\n'
                            'W 1 200 20 80 80 0000ffff 1 1\n', 'solid-and-sibling')
        self.assertEqual(pixel(image, 20, 20), (0, 0, 0))
        self.assertEqual(pixel(image, 70, 70), (0, 255, 0))
        self.assertEqual(pixel(image, 200, 20), (0, 0, 255))

    def test_gradient_descendant_obeys_rounded_wrapper(self):
        image = self.render('W 1 20 20 100 100 00000000 1 1\nK 30\nC 1\n'
                            'W 2 0 0 100 100 00000000 1 1\n'
                            'R 0 0 00000000 ff0000ff 1 0 0 0 1 2 0 ff0000ff 1 0000ffff\n', 'gradient')
        self.assertEqual(pixel(image, 20, 20), (0, 0, 0))
        center = pixel(image, 70, 70)
        self.assertGreater(center[0], 80); self.assertGreater(center[2], 80)

    def test_image_descendant_obeys_rounded_wrapper(self):
        image = self.render('W 1 20 20 100 100 00000000 1 1\nK 30\nC 1\n'
                            'W 2 0 0 100 100 00000000 1 1\nI {image} 0\n', 'image')
        self.assertEqual(pixel(image, 20, 20), (0, 0, 0))
        self.assertEqual(pixel(image, 70, 70), (255, 255, 255))

    def test_i420_video_descendant_obeys_rounded_wrapper(self):
        image = self.render('W 1 20 20 100 100 00000000 1 1\nK 30\nC 1\n'
                            'W 2 0 0 100 100 00000000 1 1\nM {video} 100 -1\n', 'video')
        self.assertEqual(pixel(image, 20, 20), (0, 0, 0))
        self.assertGreater(pixel(image, 70, 70)[0], 245)
        self.assertLess(pixel(image, 70, 70)[1], 5)

    def test_nested_round_clips_intersect_in_world_coordinates(self):
        image = self.render('W 1 20 20 150 150 00000000 1 1\nK 35\nC 1\n'
                            'W 2 30 30 80 80 00000000 1 1\nK 20\nC 1\n'
                            'W 3 0 0 80 80 ffffffff 1 1\n', 'nested')
        self.assertEqual(pixel(image, 20, 20), (0, 0, 0))
        self.assertEqual(pixel(image, 50, 50), (0, 0, 0))
        self.assertEqual(pixel(image, 90, 90), (255, 255, 255))

    def test_scaled_parent_radius_matches_its_scaled_geometry(self):
        image = self.render('W 1 60 60 80 80 00000000 1 1.5\nK 20\nC 1\n'
                            'W 2 0 0 80 80 ffffffff 1 1\n', 'scaled')
        self.assertEqual(pixel(image, 41, 41), (0, 0, 0))
        self.assertEqual(pixel(image, 100, 100), (255, 255, 255))
        self.assertEqual(pixel(image, 161, 100), (0, 0, 0))

    def test_explicit_zero_radius_and_unclipped_parent_remain_square(self):
        for marker in ['K 0\nC 1\n', 'K 30\n']:
            with self.subTest(marker=marker):
                image = self.render('W 1 20 20 100 100 00000000 1 1\n' + marker +
                                    'W 2 0 0 100 100 ffffffff 1 1\n', 'square')
                self.assertEqual(pixel(image, 20, 20), (255, 255, 255))

    def test_focus_border_uses_its_supplied_radius(self):
        image = self.render('W 1 20 20 100 100 00000000 1 1\n'
                            'R 20 4 ffffffff 00000000 0 0 0 0 1\n', 'focus-border')
        self.assertEqual(pixel(image, 20, 20), (0, 0, 0))
        self.assertEqual(pixel(image, 70, 21), (255, 255, 255))
        self.assertEqual(pixel(image, 70, 70), (0, 0, 0))
        square = self.render('W 1 20 20 100 100 00000000 1 1\n'
                             'R 0 4 ffffffff 00000000 0 0 0 0 1\n', 'square-border')
        self.assertEqual(pixel(square, 20, 20), (255, 255, 255))

    def test_excessive_clip_depth_fails_closed(self):
        body = ''.join(f'W {depth} 0 0 100 100 00000000 1 1\nK 20\nC 1\n' for depth in range(1, 18))
        body += 'W 18 0 0 100 100 ffffffff 1 1\n'
        image = self.render(body, 'bounded-depth')
        self.assertEqual(pixel(image, 50, 50), (0, 0, 0))


if __name__ == '__main__':
    unittest.main()
