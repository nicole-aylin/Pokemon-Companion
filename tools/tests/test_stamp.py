"""Tests of stamp.py: the import map, the stamped addresses and the Content-Security-Policy."""
import base64
import hashlib
import json
import re
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import helpers
import stamp


def csp_and_map(html):
    """The script-src hash in the CSP, and the import map's text, from a stamped page."""
    h = re.search(r"script-src 'self' 'sha256-([^']+)'", html).group(1)
    inline = re.search(r'<script type="importmap">(.*?)</script>', html, re.S).group(1)
    return h, inline


def sha(text):
    return base64.b64encode(hashlib.sha256(text.encode('utf-8')).digest()).decode()


class Fingerprint(unittest.TestCase):
    def test_line_endings_do_not_change_it(self):
        with tempfile.TemporaryDirectory() as d:
            a, b = Path(d) / 'a.js', Path(d) / 'b.js'
            a.write_bytes(b'one\ntwo\n')
            b.write_bytes(b'one\r\ntwo\r\n')
            self.assertEqual(stamp.fingerprint(a), stamp.fingerprint(b))
            self.assertRegex(stamp.fingerprint(a), r'^[0-9a-f]{10}$')
            b.write_bytes(b'one\ntwo!\n')
            self.assertNotEqual(stamp.fingerprint(a), stamp.fingerprint(b))


class Main(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        app = Path(self.tmp.name)
        (app / 'js' / 'views').mkdir(parents=True)
        (app / 'css').mkdir()
        (app / 'js' / 'app.js').write_text("import './days.js';\n", encoding='utf-8')
        (app / 'js' / 'days.js').write_text('export const x = 1;\n', encoding='utf-8')
        (app / 'js' / 'views' / 'team.js').write_text('export {};\n', encoding='utf-8')
        (app / 'css' / 'app.css').write_text('body{}\n', encoding='utf-8')
        (app / 'index.html').write_text('<html><head>\n  <link rel="stylesheet" href="css/app.css">\n'
                                        '  <script type="module" src="js/app.js"></script>\n</head><body></body></html>\n', encoding='utf-8')
        self.app = app
        self.patch = mock.patch.multiple(stamp, APP=app, INDEX=app / 'index.html')
        self.patch.start()

    def tearDown(self):
        self.patch.stop()
        self.tmp.cleanup()

    def run_stamp(self):
        with mock.patch('builtins.print') as p:
            stamp.main()
        return p.call_args[0][0]

    def html(self):
        return (self.app / 'index.html').read_text(encoding='utf-8')

    def test_first_run_replaces_the_plain_tags_with_the_stamped_block(self):
        self.assertIn('updated (3 scripts)', self.run_stamp())
        html = self.html()
        self.assertEqual(html.count('href="css/app.css"'), 0)
        self.assertEqual(html.count('src="js/app.js"'), 0)
        self.assertEqual(html.count(stamp.START), 1)
        self.assertLess(html.index(stamp.END), html.index('</head>'))
        imports = json.loads(csp_and_map(html)[1])['imports']
        self.assertEqual(sorted(imports), ['./js/app.js', './js/days.js', './js/views/team.js'])
        self.assertEqual(imports['./js/days.js'], f"./js/days.js?v={stamp.fingerprint(self.app / 'js' / 'days.js')}")
        self.assertIn('<script type="module" src="./js/app.js?v=', html)

    def test_the_csp_hash_is_the_import_maps(self):
        self.run_stamp()
        h, inline = csp_and_map(self.html())
        self.assertEqual(h, sha(inline))
        self.assertIn("object-src 'none'", self.html())
        for src in stamp.SCRIPT_SOURCES:
            self.assertIn(src, self.html())

    def test_a_second_run_changes_nothing_and_an_edit_changes_one_stamp(self):
        self.run_stamp()
        first = self.html()
        self.assertIn('already up to date', self.run_stamp())
        (self.app / 'js' / 'days.js').write_text('export const x = 2;\n', encoding='utf-8')
        self.run_stamp()
        old = json.loads(csp_and_map(first)[1])['imports']
        new = json.loads(csp_and_map(self.html())[1])['imports']
        self.assertEqual([k for k in old if old[k] != new[k]], ['./js/days.js'])
        h, inline = csp_and_map(self.html())
        self.assertEqual(h, sha(inline), 'the hash follows the new map')
        self.assertEqual(self.html().count(stamp.START), 1)


class RealIndex(unittest.TestCase):
    """The app's own index.html: its CSP allows exactly its import map, and every script is in it.
    (The stamps themselves are refreshed by the pre-commit hook, so they aren't checked here.)"""

    def test_csp_matches_the_import_map(self):
        html = (helpers.APP / 'index.html').read_text(encoding='utf-8')
        h, inline = csp_and_map(html)
        self.assertEqual(h, sha(inline))
        imports = json.loads(inline)['imports']
        scripts = sorted(f'./{p.relative_to(helpers.APP).as_posix()}' for p in (helpers.APP / 'js').rglob('*.js'))
        self.assertEqual(sorted(imports), scripts, 'run tools/stamp.py after adding or removing a script')


if __name__ == '__main__':
    unittest.main()
