"""CPU-side viewer telemetry checks; these do not establish GPU scanout timing."""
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


class ViewerPerformanceAggregationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not shutil.which('gcc'):
            raise unittest.SkipTest('gcc is unavailable')
        cls.temporary = tempfile.TemporaryDirectory()
        cls.work = Path(cls.temporary.name)
        source = cls.work / 'perf_probe.c'
        source.write_text('''#include "viewer_performance.h"
static NtvViewerPerf perf;
int main(int argc, char **argv) {
    if (ntv_viewer_perf_init(&perf,1,1,0)) return 64;
    if (argc>1 && (!strcmp(argv[1],"capacity") || !strcmp(argv[1],"lifetime"))) {
        double step=!strcmp(argv[1],"lifetime")?16.0:0.1;
        for (int i=0;i<9000;i++) {
            double now=1000+i*step;
            ntv_viewer_perf_begin(&perf,now);
            ntv_viewer_perf_end(&perf,now+0.01,now+0.02);
        }
        ntv_viewer_perf_report(&perf,1000+9000*step,1); return 0;
    }
    ntv_viewer_perf_begin(&perf,1000);
    ntv_viewer_perf_read(&perf,50,100000,1);
    ntv_viewer_perf_upload(&perf,20,1020,3,0,1);
    ntv_viewer_perf_draw(&perf,5,1025,1);
    ntv_viewer_perf_end(&perf,1025,1030);
    ntv_viewer_perf_begin(&perf,12000);
    ntv_viewer_perf_read(&perf,1.25,200,1);
    ntv_viewer_perf_upload(&perf,2.5,12003,3,4,6);
    ntv_viewer_perf_draw(&perf,0.5,12004,1);
    ntv_viewer_perf_end(&perf,12004,12005);
    ntv_viewer_perf_report(&perf,12005,1); return 0;
}
''')
        cls.probe = cls.work / 'perf_probe'
        subprocess.run(['gcc', '-Wall', '-Wextra', '-I', str(ROOT / 'src/native'),
                        str(source), '-o', str(cls.probe)], check=True, capture_output=True)

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def run_probe(self, root, scenario='rolling'):
        return subprocess.run([str(self.probe), scenario],
                              env=dict(os.environ, NETFLIX_TV_RUNTIME_DIR=str(root)),
                              capture_output=True, timeout=5)

    def test_exact_rolling_window_counts_and_cpu_timing_scope(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            result = self.run_probe(root)
            self.assertEqual(result.returncode, 0, result.stderr)
            path = root / 'viewer-performance.json'
            report = json.loads(path.read_text())
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(report['renderLoops'], 1)
            self.assertEqual(report['frameFile']['bytesRead'], 200)
            self.assertEqual(report['frameFile']['readMsMean'], 1.25)
            self.assertEqual(report['videoTextures']['frameUploads'], 1)
            self.assertEqual(report['videoTextures']['planeUploads'], 3)
            self.assertEqual(report['videoTextures']['uploadCallsMsMean'], 2.5)
            self.assertEqual(report['videoSequences']['numbersNotUploaded'], 1)
            self.assertEqual(report['videoDraws']['newSequenceDraws'], 1)
            self.assertEqual(report['swap']['returnsContainingNewVideo'], 1)
            self.assertEqual(report['swap']['callMsMean'], 1)
            self.assertEqual(report['swap']['newVideoUploadToReturnMsMean'], 2)
            self.assertEqual(report['swap']['newVideoDrawToReturnMsMean'], 1)
            self.assertFalse(report['gpuCompletionObserved'])
            self.assertFalse(report['displayScanoutObserved'])
            serialized = path.read_text()
            self.assertNotIn(name, serialized)
            self.assertNotIn('video.rgba', serialized)

    def test_sample_capacity_is_bounded_and_declared(self):
        with tempfile.TemporaryDirectory() as name:
            result = self.run_probe(name, 'capacity')
            self.assertEqual(result.returncode, 0, result.stderr)
            report = json.loads((Path(name) / 'viewer-performance.json').read_text())
            self.assertEqual(report['renderLoops'], 8192)
            self.assertEqual(report['sampleCapacity'], 8192)
            self.assertTrue(report['capacityLimited'])

    def test_saturated_lifetime_ring_does_not_imply_a_capacity_limited_recent_window(self):
        with tempfile.TemporaryDirectory() as name:
            result = self.run_probe(name, 'lifetime')
            self.assertEqual(result.returncode, 0, result.stderr)
            report = json.loads((Path(name) / 'viewer-performance.json').read_text())
            self.assertGreater(report['renderLoops'], 600)
            self.assertLess(report['renderLoops'], 650)
            self.assertFalse(report['capacityLimited'])
            self.assertGreaterEqual(report['observedWindowMs'], 9980)

    def test_unsafe_runtime_and_symlinked_temporary_output_are_rejected(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            root.chmod(0o755)
            self.assertEqual(self.run_probe(root).returncode, 64)
            root.chmod(0o700)
            target = root / 'keep'
            target.write_text('untouched')
            (root / 'viewer-performance.json.tmp').symlink_to(target)
            self.assertEqual(self.run_probe(root).returncode, 0)
            self.assertEqual(target.read_text(), 'untouched')
            self.assertFalse((root / 'viewer-performance.json').exists())


class ViewerPerformanceOffscreenTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        candidate = os.environ.get('NETFLIX_TV_NATIVE_VIEWER_TEST')
        if not candidate or not Path(candidate).is_file():
            raise unittest.SkipTest('Set NETFLIX_TV_NATIVE_VIEWER_TEST to run the offscreen viewer test')
        cls.viewer = str(Path(candidate).resolve())

    def test_atomic_video_sequences_are_uploaded_drawn_and_reported_without_ui_changes(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            frame = root / 'gibbon_video_0.rgba'
            payload = bytes([81]) * 320 * 240 + bytes([90]) * 160 * 120 + bytes([240]) * 160 * 120
            def write(sequence):
                temporary = root / 'next'
                temporary.write_bytes(b'NTV1' + struct.pack('<5I', 320, 240, sequence, 1, 1) + payload)
                temporary.chmod(0o600); temporary.replace(frame)
            write(1)
            scene = root / 'scene.txt'
            scene.write_text(f'VIEW 320 240\nW 0 0 0 320 240 000000ff 1 1\nW 1 0 0 320 240 00000000 1 1\nM {frame} 100 -1\n')
            state = root / 'window.txt'; state.write_text('0 320 240 -1 -1\n')
            env = dict(os.environ, NETFLIX_TV_RUNTIME_DIR=name, NETFLIX_TV_FRAME_DIR=name,
                       SDL_VIDEODRIVER='offscreen', SDL_AUDIODRIVER='dummy',
                       LIBGL_ALWAYS_SOFTWARE='1', NOSPLASH='1', WINDOW_STATE=str(state))
            for key in ['NETFLIX_FULLSCREEN', 'GAMESCOPE_WAYLAND_DISPLAY', 'SteamGamepadUI', 'SNAP', 'SNAPFRAMES']:
                env.pop(key, None)
            process = subprocess.Popen([self.viewer, str(scene)], env=env,
                                       stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            try:
                started = time.monotonic()
                sequence = 1
                path = root / 'viewer-performance.json'
                while time.monotonic() - started < 6:
                    sequence += 1; write(sequence); time.sleep(0.04)
                    if path.exists():
                        current = json.loads(path.read_text())
                        if current['observedWindowMs'] >= 1800 or current['capacityLimited']:
                            break
                report = json.loads(path.read_text())
                retained = os.environ.get('NETFLIX_TV_NATIVE_PERF_TEST_REPORT')
                if retained:
                    destination = Path(retained)
                    destination.write_text(json.dumps(report, indent=2) + '\n')
                    destination.chmod(0o600)
                self.assertEqual(report['scope'], 'native-viewer-cpu-timings')
                self.assertEqual(report['windowMs'], 10000)
                # This is a telemetry contract check, not an FPS benchmark of
                # the software offscreen GL driver on an otherwise busy PC.
                self.assertGreater(report['videoTextures']['frameUploads'], 1)
                self.assertEqual(report['videoTextures']['planeUploads'], report['videoTextures']['frameUploads'] * 3)
                self.assertGreater(report['videoDraws']['newSequenceDraws'], 1)
                self.assertGreater(report['swap']['returnsContainingNewVideo'], 1)
                self.assertLessEqual(report['videoDraws']['newSequenceDraws'], report['videoTextures']['frameUploads'])
                self.assertEqual(report['renderLoops'], report['swap']['calls'])
                self.assertFalse(report['gpuCompletionObserved'])
                self.assertFalse(report['displayScanoutObserved'])
                self.assertGreaterEqual(report['frameFile']['fullPayloadReads'], report['videoTextures']['frameUploads'])
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            finally:
                process.terminate()
                process.communicate(timeout=5)


if __name__ == '__main__':
    unittest.main()
