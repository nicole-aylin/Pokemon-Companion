"""Tests of build_sprites.py's naming rules, which sprites.js must match."""
import re
import tempfile
import unittest
from pathlib import Path

import helpers
import build_sprites as S


class Names(unittest.TestCase):
    def test_key_ignores_case_spaces_and_punctuation(self):
        self.assertEqual(S.key('Mr. Mime'), 'mrmime')
        self.assertEqual(S.key("Farfetch'd"), 'farfetchd')
        self.assertEqual(S.key('  PIKA-CHU '), 'pikachu')

    def test_base_drops_the_form(self):
        self.assertEqual(S.base('Avalugg (Regional)'), 'Avalugg')
        self.assertEqual(S.base('Pikachu'), 'Pikachu')

    def test_code_is_the_fnv1a_that_sprites_js_uses(self):
        # sprites.js found Pikachu's sprite under this code in the browser tests (test/sprites.html)
        self.assertEqual(S.code('Pikachu'), '1abd9088')
        self.assertEqual(S.code('pika chu'), S.code('Pikachu'))
        self.assertRegex(S.code(''), r'^[0-9a-f]{8}$')
        self.assertEqual(S.code(''), '811c9dc5', 'FNV-1a offset basis for no bytes')

    def test_art_file_names_for_forms(self):
        self.assertEqual(S.art_keys('Gyarados (Regional)'), ['gyaradosregional'])
        self.assertEqual(S.art_keys('Chatot (Regional, Galah Form)'), ['chatotgalahregional', 'chatotregionalgalahform'])
        self.assertEqual(S.art_keys("Oricorio (Pa'u Style)"), ['oricoriopau', 'oricoriopaustyle'])
        self.assertEqual(S.art_keys('Corsola'), ['corsola', 'corsolacanon'])
        self.assertNotIn('gyarados', S.art_keys('Gyarados (Regional)'), "a form never uses the species' plain image")

    def test_dex_names(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / 'dex.md'
            p.write_text('# Dex\n\n| Pokemon Name | Type |\n|---|---|\n| Albuff | Normal |\n| Pikachu (Regional) | Electric |\n'
                         '\n| :--- | --- |\n|  | empty |\n', encoding='utf-8')
            self.assertEqual(S.dex_names(p), ['Albuff', 'Pikachu (Regional)'])


class SpriteIndex(unittest.TestCase):
    """js/sprite-index.js (made by build_sprites.py) is in the shape sprites.js reads."""

    def test_index_keys_and_fingerprints(self):
        text = (helpers.APP / 'js' / 'sprite-index.js').read_text(encoding='utf-8')
        pairs = re.findall(r"'([^']+)': '([^']+)'", text)
        self.assertTrue(pairs)
        for k, v in pairs:
            self.assertRegex(k, r'^[0-9a-f]{8}(-[mf])?$')
            self.assertRegex(v, r'^[0-9a-f]{10}$')
        self.assertEqual(len({k for k, _ in pairs}), len(pairs), 'no key twice')


if __name__ == '__main__':
    unittest.main()
