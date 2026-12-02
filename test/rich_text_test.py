"""Exercise the shared native text layout with requests from the actual JS parser."""
import importlib.util
import json
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class RichTextRasterTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not shutil.which('node') or not shutil.which('fc-match'):
            raise unittest.SkipTest('Node and fontconfig are required')
        try:
            from PIL import Image
        except ImportError:
            raise unittest.SkipTest('Pillow is required')
        spec = importlib.util.spec_from_file_location('native_imgtext', ROOT / 'src/native/imgtext.py')
        cls.helper = importlib.util.module_from_spec(spec); spec.loader.exec_module(cls.helper)

    def request(self, text, **options):
        request = dict(text=text, rich=True, family='Noto Sans', size=27,
                       color='#ffffffff', **options)
        result = subprocess.run(['node', '-e',
            'const fs=require("node:fs");const {prepareRichTextRequest}=require("./src/core/rich-text.cjs");const request=JSON.parse(fs.readFileSync(0,"utf8"));process.stdout.write(JSON.stringify(prepareRichTextRequest(request)));'],
            input=json.dumps(request), text=True, capture_output=True, cwd=ROOT, timeout=5)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def raster(self, request, width=640, height=100):
        from PIL import Image
        with tempfile.TemporaryDirectory() as name:
            output = Path(name) / 'text.rgba'
            report = self.helper.do_txt(dict(request, out=str(output), w=width, h=height))
            data = output.read_bytes()
            dimensions = struct.unpack('<II', data[:8])
            image = Image.frombytes('RGBA', dimensions, data[8:])
            return report, image

    def assert_shared_metrics(self, request, width, height=200):
        measured = self.helper.do_measure(dict(request, width=width))
        rendered, image = self.raster(request, width, height)
        self.assertEqual(rendered['contentWidth'], measured['width'])
        self.assertEqual(rendered['contentHeight'], measured['height'])
        self.assertEqual(rendered['lines'], measured['lines'])
        self.assertEqual(rendered['ellipsized'], measured['ellipsized'])
        return measured, image

    def test_episode_label_measures_visible_text_instead_of_markup(self):
        text = 'S1 E1  <smaller><span color="#ffffff66">●</span></smaller>  The God Who Destroys'
        request = self.request(text)
        measured, image = self.assert_shared_metrics(request, 640)
        literal = self.helper.do_measure(dict(request, text=text, textRuns=None, rich=False))
        self.assertLess(measured['width'], literal['width'] * 0.7)
        self.assertEqual(measured['lines'], 1)
        self.assertIsNotNone(image.getbbox())
        self.assertFalse(measured['ellipsized'])

    def test_relative_size_and_inline_opacity_are_rasterized(self):
        small = self.request('<smaller><span color="#ffffff66">●</span></smaller>')
        regular = self.request('●')
        small_report, small_image = self.raster(small)
        normal_report, normal_image = self.raster(regular)
        self.assertLess(small_report['contentWidth'], normal_report['contentWidth'])
        self.assertLess(small_image.getbbox()[3] - small_image.getbbox()[1],
                        normal_image.getbbox()[3] - normal_image.getbbox()[1])
        self.assertLessEqual(small_image.getchannel('A').getextrema()[1], 102)
        self.assertEqual(normal_image.getchannel('A').getextrema()[1], 255)

    def test_greek_title_ellipsis_respects_maximum_width(self):
        request = self.request('Κύκλος 1 • Επεισόδιο 1 — Η επιστροφή του Λουπέν',
                               maxLines=1, truncation='ellipsis')
        measured, image = self.assert_shared_metrics(request, 220)
        self.assertTrue(measured['ellipsized'])
        self.assertLessEqual(measured['width'], 220)
        self.assertEqual(measured['lines'], 1)
        self.assertIsNotNone(image.getbbox())

    def test_styled_wrapping_clamps_lines_without_measuring_tags(self):
        request = self.request('<b>Ένα μεγάλο <i>επεισόδιο</i></b><br>με <span color="#e50914">πολλές λέξεις</span> και συνέχεια',
                               wrap=True, maxLines=2)
        measured, image = self.assert_shared_metrics(request, 180)
        self.assertTrue(measured['ellipsized'])
        self.assertEqual(measured['lines'], 2)
        self.assertLessEqual(measured['width'], 180)
        self.assertIsNotNone(image.getbbox())

    def test_explicit_breaks_and_blank_lines_match_raster_height(self):
        request = self.request('Αρχή<br><br/><b>τέλος</b>')
        measured, _ = self.assert_shared_metrics(request, 300)
        self.assertEqual(measured['lines'], 3)

    def test_unknown_markup_does_not_execute_or_trigger_external_resources(self):
        request = self.request('<script>plain()</script><img src="https://invalid/"><span color="not-a-color">Λουπέν</span>')
        self.assertEqual(request['text'], 'plain()Λουπέν')
        measured, image = self.assert_shared_metrics(request, 300)
        self.assertGreater(measured['width'], 0)
        self.assertIsNotNone(image.getbbox())

    def test_long_ellipsis_is_bounded_and_fits_the_requested_width(self):
        request = self.request('Α' * 65536, maxLines=1, truncation='ellipsis')
        request.update(op='measure', width=220)
        result = subprocess.run(['python3', str(ROOT / 'src/native/imgtext.py')],
                                input=json.dumps(request), text=True, capture_output=True,
                                timeout=5)
        self.assertEqual(result.returncode, 0, result.stderr)
        measured = json.loads(result.stdout)
        self.assertTrue(measured['ok'])
        self.assertTrue(measured['ellipsized'])
        self.assertLessEqual(measured['width'], 220)


if __name__ == '__main__':
    unittest.main()
