"""Tests of build_data.py: Markdown tables and RPG Sage macros into the rules data file."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import helpers  # noqa: F401  (puts tools/ on the path)
import build_data as B


class Rows(unittest.TestCase):
    def test_split_row(self):
        self.assertEqual(B.split_row('| a | b |'), ['a', 'b'])
        self.assertEqual(B.split_row('a | b'), ['a', 'b'])
        self.assertEqual(B.split_row('| `x|y` | z |'), ['`x|y`', 'z'], 'a pipe in code stays')
        self.assertEqual(B.split_row('| a \\| b | c |'), ['a | b', 'c'], 'an escaped pipe stays')
        self.assertEqual(B.split_row('| a |  |'), ['a', ''], 'an empty cell')

    def test_is_divider(self):
        self.assertTrue(B.is_divider(['---', ':--:', ' --- ', '--:']))
        self.assertFalse(B.is_divider(['-']))
        self.assertFalse(B.is_divider(['a']))
        self.assertFalse(B.is_divider([]))

    def test_clean(self):
        self.assertEqual(B.clean(' a<br>b<BR/>c<br /> '), 'a\nb\nc')
        self.assertEqual(B.clean('**bold** *it*'), '**bold** *it*', 'emphasis is kept')


class InTempRoot(unittest.TestCase):
    """Points build_data at a temporary PokemonTTRPG folder."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        (self.root / 'Rules' / 'Data').mkdir(parents=True)
        (self.root / 'RPG-Sage-Macros').mkdir()
        self.patch = mock.patch.multiple(B, ROOT=self.root, SRC=self.root / 'Rules' / 'Data',
                                         SAGE=self.root / 'RPG-Sage-Macros', OUT=self.root / 'App-Import' / 'rules-data.json')
        self.patch.start()

    def tearDown(self):
        self.patch.stop()
        self.tmp.cleanup()

    def write(self, rel, text):
        p = self.root / rel
        p.write_text(text, encoding='utf-8')
        return p


MOVES = """# Moves

Some text | with a pipe that isn't a table.
Not a divider | either

## Physical

| Name | Type | Effect |
|------|:----:|--------|
| Tackle | Normal | Hits.<br>Hard. |
| Slam | Normal | \\| sign |

## GM-only notes

| Name | Secret |
|---|---|
| Hidden | Do not publish |

## Special
| Name | Type | Effect |
| --- | --- | --- |
| Ember | Fire | Burns. |
"""


class ParseFile(InTempRoot):
    def test_tables_with_their_sections(self):
        d = B.parse_file(self.write('Rules/Data/Moves.md', MOVES))
        self.assertEqual(d['source'], 'Rules/Data/Moves.md')
        self.assertEqual(d['title'], 'Moves')
        self.assertEqual([t['section'] for t in d['tables']], ['Physical', 'Special'])
        self.assertEqual(d['tables'][0]['columns'], ['Name', 'Type', 'Effect'])
        self.assertEqual(d['tables'][0]['rows'][0], {'Name': 'Tackle', 'Type': 'Normal', 'Effect': 'Hits.\nHard.'})
        self.assertEqual(d['tables'][0]['rows'][1]['Effect'], '| sign')

    def test_gm_only_sections_are_left_out(self):
        d = B.parse_file(self.write('Rules/Data/Moves.md', MOVES))
        self.assertNotIn('Do not publish', json.dumps(d))

    def test_a_broken_row_names_its_line(self):
        p = self.write('Rules/Data/Bad.md', '# Bad\n\n| A | B |\n|---|---|\n| 1 | 2 |\n| 3 |\n')
        with self.assertRaises(B.TableError) as e:
            B.parse_file(p)
        self.assertIn('Rules/Data/Bad.md line 6: 1 cells, but the table header (line 3) has 2 columns', str(e.exception).replace('\\', '/'))

    def test_check_finds_empty_names_and_dex_duplicates(self):
        d = {'source': 'x', 'tables': [{'section': 'S', 'columns': ['Name'], 'rows': [{'Name': 'Pip'}, {'Name': ''}, {'Name': 'pip'}]}]}
        self.assertEqual(B.check('Moves.md', d), ['x [S] row 2: the first column (Name) is empty.'])
        self.assertIn("x: 'pip' is listed twice.", B.check('TM-Dex.md', d))


def macro(name, body):
    return f'sage! macro set name="{name}" dice="[{body}]" -y\n'


class ParseSage(InTempRoot):
    def sage(self, *macros):
        return B.parse_sage([self.write('RPG-Sage-Macros/Encounters.md', ''.join(macros))])

    def test_list_macros_become_tables(self):
        d = self.sage(macro('loot', '1-5 Potion\n6 roll rare'), macro('rare', '1 Master Ball\n2-3 Nugget'),
                      macro('encounterCheck', '1d20 = 20'), macro('labels', '1 `x`'))
        self.assertEqual([t['section'] for t in d['tables']], ['loot', 'rare'], 'formula macros are left out')
        self.assertEqual(d['tables'][0]['rows'], [{'Result': 'Potion', 'Roll': '1-5', 'Table': 'loot'},
                                                  {'Result': 'roll rare', 'Roll': '6', 'Table': 'loot'}])
        self.assertEqual(d['source'], 'RPG-Sage-Macros/Encounters.md')

    def test_gaps_and_overlaps_are_refused(self):
        with self.assertRaisesRegex(B.TableError, 'should start at 6'):
            self.sage(macro('loot', '1-5 Potion\n7 Nugget'))
        with self.assertRaisesRegex(B.TableError, 'should start at 6'):
            self.sage(macro('loot', '1-5 Potion\n5 Nugget'))
        with self.assertRaisesRegex(B.TableError, 'isn\'t "N result"'):
            self.sage(macro('loot', '1 Potion\nNugget'))

    def test_a_roll_must_name_a_real_table(self):
        with self.assertRaisesRegex(B.TableError, 'names a table that isn\'t in'):
            self.sage(macro('loot', '1 roll missing'))

    def test_a_table_name_is_used_once(self):
        with self.assertRaisesRegex(B.TableError, 'also in'):
            self.sage(macro('Loot', '1 A'), macro('loot', '1 B'))


class Main(InTempRoot):
    def setUp(self):
        super().setUp()
        rows = '\n'.join(f'| Move{i} | {"x" * 40} |' for i in range(10))
        self.write('Rules/Data/Moves.md', f'# Moves\n\n| Name | Effect |\n|---|---|\n{rows}\n')
        self.write('RPG-Sage-Macros/Encounters.md', macro('loot', '1 Potion'))
        self.write('RPG-Sage-Macros/Item-Tables.md', macro('items', '1-2 Nugget'))
        self.more = mock.patch.multiple(B, FILES={'Moves.md': 'move'}, PART_BYTES=200)
        self.more.start()

    def tearDown(self):
        self.more.stop()
        super().tearDown()

    def run_main(self):
        with mock.patch('builtins.print'):
            return B.main()

    def test_writes_the_file_in_parts_under_the_size_limit(self):
        self.assertEqual(self.run_main(), 0)
        out = json.loads(B.OUT.read_text(encoding='utf-8'))
        self.assertEqual([out['app'], out['kind'], out['version']], ['tasmere-companion', 'rules-data', 1])
        moves = [p for p in out['parts'] if p['file'] == 'moves']
        self.assertGreater(len(moves), 1)
        self.assertEqual([p['id'] for p in moves], [f'moves-{i}' for i in range(1, len(moves) + 1)])
        self.assertTrue(all(p['parts'] == len(moves) and p['kind'] == 'move' for p in moves))
        names = [r['Name'] for p in moves for t in p['tables'] for r in t['rows']]
        self.assertEqual(names, [f'Move{i}' for i in range(10)], 'every row once, in order')
        for p in moves:
            size = sum(len(json.dumps(r, ensure_ascii=False).encode()) for t in p['tables'] for r in t['rows'])
            self.assertLessEqual(size, 200)
        files = {f['file']: f for f in out['files']}
        self.assertEqual([files['moves']['rows'], files['moves']['parts']], [10, len(moves)])
        self.assertEqual([files['sage-tables']['kind'], files['sage-tables']['rows']], ['table', 2])

    def test_writes_nothing_when_a_table_is_broken(self):
        self.write('Rules/Data/Moves.md', '| A | B |\n|---|---|\n| 1 |\n')
        self.assertEqual(self.run_main(), 1)
        self.assertFalse(B.OUT.exists())

    def test_writes_nothing_when_a_file_is_missing(self):
        (self.root / 'RPG-Sage-Macros' / 'Item-Tables.md').unlink()
        self.assertEqual(self.run_main(), 1)
        self.assertFalse(B.OUT.exists())


class RealRulesData(unittest.TestCase):
    """The campaign's own rules files build cleanly (what build_data.py would refuse)."""

    def test_every_rules_file_parses_and_checks(self):
        for name in B.FILES:
            with self.subTest(file=name):
                data = B.parse_file(B.SRC / name)
                self.assertEqual(B.check(name, data), [])
                self.assertTrue(data['tables'], 'has tables')

    def test_the_sage_tables_parse(self):
        d = B.parse_sage([B.SAGE / f for f in B.SAGE_FILES])
        self.assertTrue(d['tables'])


if __name__ == '__main__':
    unittest.main()


class Chapters(unittest.TestCase):
    def test_sections_become_rows(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / '02-Test.md'
            p.write_text('# Making a Trainer\n\nIntro.\n\n## Honour 🏠\n\nSpend 1 to reroll.\n\n'
                         '### Gaining it\n\n- Selfless acts\n\n```\n# not a heading\n```\n\n## GM-only notes\n\nSecret.\n\n## Empty\n',
                         encoding='utf-8')
            t = B.parse_chapters([p])['tables'][0]
        self.assertEqual(t['section'], 'Making a Trainer')
        self.assertEqual(t['columns'], ['Rule', 'Text'])
        self.assertEqual([r['Rule'] for r in t['rows']], ['Honour', 'Gaining it'], '🏠 dropped; GM-only and empty sections left out')
        self.assertIn('# not a heading', t['rows'][1]['Text'], 'a code block is kept whole')
