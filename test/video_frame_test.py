"""Native frame validation and opt-in real SDL/GLES pixel checks.

Set NETFLIX_TV_NATIVE_VIEWER_TEST to a built candidate to run the offscreen
integration checks. Fixtures are synthetic; no service, account or DRM is used.
"""
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]


def i420_packet(width, height, payload, sequence=1, fmt=1, colorspace=1):
    return b'NTV1' + struct.pack('<5I', width, height, sequence, fmt, colorspace) + payload


def bars(width, height):
    colors = [(235, 128, 128), (210, 16, 146), (170, 166, 16),
              (145, 54, 34), (106, 202, 222), (81, 90, 240),
              (41, 240, 110), (16, 128, 128)]
    planes = []
    for plane in range(3):
        w, h = (width, height) if plane == 0 else ((width + 1) // 2, (height + 1) // 2)
        row = bytes(colors[min(7, x * 8 // w)][plane] for x in range(w))
        planes.append(row * h)
    return b''.join(planes)


def ppm(data):
    magic, dimensions, maximum, pixels = data.split(b'\n', 3)
    if magic != b'P6' or maximum != b'255':
        raise AssertionError('Expected native PPM screenshot')
    width, height = map(int, dimensions.split())
    if len(pixels) != width * height * 3:
        raise AssertionError('Incomplete native screenshot')
    return width, height, pixels


def pixel(image, x, y):
    width, _, pixels = image
    at = (y * width + x) * 3
    return tuple(pixels[at:at + 3])


class VideoFrameValidationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not shutil.which('gcc'):
            raise unittest.SkipTest('gcc is unavailable')
        cls.temporary = tempfile.TemporaryDirectory()
        cls.work = Path(cls.temporary.name)
        source = cls.work / 'video_probe.c'
        source.write_text('''#include "video_frame.h"
int main(int argc, char **argv) {
    if (argc != 2) return 64;
    NtvVideoFrame frame;
    FILE *f = ntv_video_open(argv[1], &frame);
    if (!f) return 65;
    unsigned char *p = malloc(frame.payload_size);
    int ok = p && fread(p,1,frame.payload_size,f)==frame.payload_size && fgetc(f)==EOF && !ferror(f);
    if (ok) printf("%u %u %u %zu\\n",frame.width,frame.height,frame.format,frame.payload_size);
    free(p); fclose(f); return ok ? 0 : 66;
}
''')
        cls.probe = cls.work / 'video_probe'
        subprocess.run(['gcc', '-Wall', '-Wextra', '-I', str(ROOT / 'src/native'),
                        str(source), '-o', str(cls.probe)], check=True, capture_output=True)

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def check_packet(self, packet, expected=0, mode=0o600):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            frame = root / 'video.rgba'
            frame.write_bytes(packet)
            frame.chmod(mode)
            result = subprocess.run([str(self.probe), str(frame)],
                                    env=dict(os.environ, NETFLIX_TV_FRAME_DIR=name),
                                    capture_output=True, text=True, timeout=3)
            self.assertEqual(result.returncode, expected, result.stderr)
            return result.stdout.strip()

    def test_both_exact_protocols_and_odd_chroma_dimensions(self):
        self.assertEqual(self.check_packet(i420_packet(3, 3, bytes(17))), '3 3 1 17')
        self.assertEqual(self.check_packet(struct.pack('<3I', 3, 3, 1) + bytes(36)), '3 3 0 36')

    def test_incomplete_and_extra_payloads_are_rejected(self):
        packet = i420_packet(4, 4, bytes(24))
        for invalid in [packet[:8], packet[:20], packet[:-1], packet + b'x']:
            with self.subTest(length=len(invalid)):
                self.check_packet(invalid, 65)

    def test_unknown_format_colorspace_and_invalid_geometry_are_rejected(self):
        for w, h, sequence, fmt, color in [(0, 4, 1, 1, 1), (8192, 4, 1, 1, 1),
                                           (4, 4, 0, 1, 1), (4, 4, 1, 2, 1),
                                           (4, 4, 1, 1, 2), (0xffffffff, 0xffffffff, 1, 1, 1)]:
            with self.subTest(width=w, height=h, sequence=sequence, format=fmt, color=color):
                self.check_packet(i420_packet(w, h, bytes(24), sequence, fmt, color), 65)
        self.check_packet(b'NTV2' + bytes(44), 65)

    def test_public_frames_and_unsafe_origin_are_rejected(self):
        packet = i420_packet(4, 4, bytes(24))
        self.check_packet(packet, 65, 0o644)
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            frame = root / 'video.rgba'
            frame.write_bytes(packet); frame.chmod(0o600)
            for kind in ['symlink', 'hardlink', 'outside', 'directory-symlink', 'public-directory']:
                with self.subTest(kind=kind):
                    link = root / 'link'
                    origin = root
                    candidate = frame
                    if kind == 'symlink':
                        link.symlink_to(frame); candidate = link
                    elif kind == 'hardlink':
                        os.link(frame, link); candidate = link
                    elif kind == 'outside':
                        origin = root / 'other'; origin.mkdir(mode=0o700)
                    elif kind == 'directory-symlink':
                        link.symlink_to(root, target_is_directory=True); origin = link; candidate = link / 'video.rgba'
                    else:
                        root.chmod(0o755)
                    result = subprocess.run([str(self.probe), str(candidate)],
                                            env=dict(os.environ, NETFLIX_TV_FRAME_DIR=str(origin)),
                                            capture_output=True, timeout=3)
                    self.assertEqual(result.returncode, 65)
                    if link.is_symlink() or link.exists():
                        link.unlink()
                    root.chmod(0o700)

    def test_oversized_sparse_packet_and_special_file_are_rejected(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            frame = root / 'video.rgba'
            with frame.open('wb') as output:
                output.write(b'NTV1' + struct.pack('<5I', 8191, 8191, 1, 1, 1))
                output.truncate(128 * 1024 * 1024 + 25)
            frame.chmod(0o600)
            env = dict(os.environ, NETFLIX_TV_FRAME_DIR=name)
            result = subprocess.run([str(self.probe), str(frame)], env=env,
                                    capture_output=True, timeout=3)
            self.assertEqual(result.returncode, 65)
            frame.unlink(); os.mkfifo(frame, 0o600)
            result = subprocess.run([str(self.probe), str(frame)], env=env,
                                    capture_output=True, timeout=3)
            self.assertEqual(result.returncode, 65)


class VideoFrameGpuTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        candidate = os.environ.get('NETFLIX_TV_NATIVE_VIEWER_TEST')
        if not candidate or not Path(candidate).is_file() or not shutil.which('ffmpeg'):
            raise unittest.SkipTest('Set NETFLIX_TV_NATIVE_VIEWER_TEST and install FFmpeg to run offscreen GPU checks')
        cls.viewer = str(Path(candidate).resolve())
        cap = subprocess.run([cls.viewer, '--capabilities'], capture_output=True, text=True, check=True)
        cls.capabilities = json.loads(cap.stdout)
        reference = subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-threads', '1',
                                    '-filter_threads', '1', '-f', 'rawvideo', '-pix_fmt', 'yuv420p',
                                    '-s', '256x144', '-i', 'pipe:0', '-frames:v', '1',
                                    '-vf', 'scale=in_color_matrix=bt601:in_range=tv:out_range=pc',
                                    '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
                                   input=bars(256, 144), capture_output=True, check=True, timeout=10)
        cls.reference = (256, 144, reference.stdout)

    def render(self, packet, width, height, rounded=False, last_frame=False):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            frame = root / ('gibbon_video_0.rgba.last' if last_frame else 'gibbon_video_0.rgba')
            frame.write_bytes(packet); frame.chmod(0o600)
            scene = root / 'scene.txt'
            if rounded:
                content = f'W 1 20 20 80 80 00000000 0.5 1\nM {frame} 100 -1\nK 16\n'
            else:
                content = f'W 1 0 0 {width} {height} 00000000 1 1\nM {frame} 100 -1\n'
            scene.write_text(f'VIEW {width} {height}\nW 0 0 0 {width} {height} 000000ff 1 1\n' + content)
            state = root / 'window.txt'; state.write_text(f'0 {width} {height} -1 -1\n')
            shot = root / 'snapshot.ppm'
            env = dict(os.environ, NETFLIX_TV_RUNTIME_DIR=name, NETFLIX_TV_FRAME_DIR=name,
                       SDL_VIDEODRIVER='offscreen', SDL_AUDIODRIVER='dummy',
                       LIBGL_ALWAYS_SOFTWARE='1', NOSPLASH='1', WINDOW_STATE=str(state),
                       SNAP=str(shot), SNAPFRAMES='3')
            for key in ['NETFLIX_FULLSCREEN', 'GAMESCOPE_WAYLAND_DISPLAY', 'SteamGamepadUI']:
                env.pop(key, None)
            result = subprocess.run([self.viewer, str(scene)], env=env, capture_output=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stderr.decode(errors='replace'))
            self.assertNotIn(b'shader:', result.stderr)
            return ppm(shot.read_bytes())

    def test_capabilities_and_gpu_colors_match_ffmpeg_bt601(self):
        self.assertEqual(self.capabilities, {'frameFormats': ['rgba', 'i420'],
                                            'frameProtocol': 'NTV1', 'maxDimension': 8191})
        result = self.render(i420_packet(640, 360, bars(640, 360)), 640, 360)
        self.assertEqual(result[:2], (640, 360))
        for bar in range(8):
            for y in [20, 72, 120]:
                actual = pixel(result, bar * 80 + 40, y * 2)
                expected = pixel(self.reference, bar * 32 + 16, y)
                self.assertLessEqual(max(abs(a - b) for a, b in zip(actual, expected)), 4,
                                     (bar, actual, expected))

    def test_actual_4k_i420_frame_is_rendered(self):
        result = self.render(i420_packet(3840, 2160, bars(3840, 2160)), 3840, 2160)
        self.assertEqual(result[:2], (3840, 2160))
        for bar in range(8):
            actual = pixel(result, bar * 480 + 240, 1080)
            expected = pixel(self.reference, bar * 32 + 16, 72)
            self.assertLessEqual(max(abs(a - b) for a, b in zip(actual, expected)), 4,
                                 (bar, actual, expected))

    def test_legacy_rgba_frame_and_invalid_i420_packet(self):
        width, height = 320, 240
        packet = struct.pack('<3I', width, height, 1) + bytes((30, 90, 210, 255)) * width * height
        result = self.render(packet, width, height)
        self.assertEqual(pixel(result, 160, 120), (30, 90, 210))
        bad = i420_packet(width, height, bytes(width * height * 3 // 2), colorspace=99)
        self.assertEqual(pixel(self.render(bad, width, height), 160, 120), (0, 0, 0))

    def test_rounding_and_opacity_are_preserved(self):
        width, height = 320, 240
        payload = bytes([81]) * 64 * 64 + bytes([90]) * 32 * 32 + bytes([240]) * 32 * 32
        result = self.render(i420_packet(64, 64, payload), width, height, rounded=True)
        self.assertEqual(pixel(result, 20, 20), (0, 0, 0))
        expected = pixel(self.reference, 5 * 32 + 16, 72)
        actual = pixel(result, 60, 60)
        self.assertLessEqual(max(abs(a - round(b * 0.5)) for a, b in zip(actual, expected)), 4)

    def test_last_frame_retains_planar_format(self):
        payload = bars(640, 360)
        result = self.render(i420_packet(640, 360, payload), 640, 360, last_frame=True)
        for bar in range(8):
            actual = pixel(result, bar * 80 + 40, 180)
            expected = pixel(self.reference, bar * 32 + 16, 72)
            self.assertLessEqual(max(abs(a - b) for a, b in zip(actual, expected)), 4)


if __name__ == '__main__':
    unittest.main()
