"""Tests of build_story.py's NPC file readers."""
import tempfile
import unittest
from pathlib import Path

import helpers  # noqa: F401
import build_story as S


class Readers(unittest.TestCase):
    def test_plain_and_cells(self):
        self.assertEqual(S.plain(' **Ana** the *baker* `x` '), 'Ana the baker x')
        self.assertEqual(S.cells('| a | b |'), ['a', 'b'])

    def test_bullets_with_sub_bullets(self):
        b = S.bullets(['- **Who:** A sailor.', '  - likes tea', '- **Pokemon:** Wingull', '- **Hooks**: a storm', 'loose text'])
        self.assertEqual(b, {'Who': 'A sailor.\n- likes tea', 'Pokemon': 'Wingull', 'Hooks': 'a storm'})

    def test_a_team_change_is_pulled_out_for_the_gm(self):
        self.assertEqual(S.split_change('Wingull, Lv 3 **Change:** gets Pelipper'), ('Wingull, Lv 3', 'Team change: gets Pelipper'))
        self.assertEqual(S.split_change(' Wingull '), ('Wingull', ''))

    def test_names_and_role_kinds(self):
        self.assertEqual(S.name_of('**Ana Bell**, the baker'), 'Ana Bell')
        self.assertEqual(S.role_kind('Prof. Elm', 'the region\'s Professor'), 'professor')
        self.assertEqual(S.role_kind('Jo', 'a Ranger'), 'league')
        self.assertEqual(S.role_kind('Kit', 'works for the League'), 'league')
        self.assertEqual(S.role_kind('Ana', 'a baker'), 'townsperson')
        self.assertEqual(S.gm_text('a', '', 'b'), 'a\n\nb')

    def test_entries_by_town(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / 'npcs.md'
            p.write_text('# NPCs\n### Too early\n## Brindle\n### Ana, the baker\n- **Who:** A baker.\n---\nstray\n'
                         '### Bo\n- **Who:** A kid.\n## Pebble\n### Cy\n', encoding='utf-8')
            out = S.entries(p, lambda t: t.upper())
            self.assertEqual([(h, t, b) for h, t, b in out],
                             [('Ana, the baker', 'BRINDLE', ['- **Who:** A baker.']), ('Bo', 'BRINDLE', ['- **Who:** A kid.']), ('Cy', 'PEBBLE', [])])

    def test_table_rows(self):
        self.assertEqual(S.table_rows(['x', '| A | B |', '|---|---|', '| 1 | 2 |'], 0), [{'A': '1', 'B': '2'}])


class RealStory(unittest.TestCase):
    """The campaign's own NPC files read without problems, and the rumours still match their sources."""

    def test_the_real_setting_files(self):
        S.problems.clear()
        npcs = S.local_npcs() + S.gym_leaders()
        factions, team = S.villains()
        rumors = S.rumors()
        self.assertTrue(npcs and factions and rumors)
        self.assertEqual(S.problems, [])
        names = [n['name'].lower() for n in npcs + team + factions]
        self.assertEqual(len(names), len(set(names)), 'no two NPCs share a name')
        for n in npcs + team:
            self.assertIn('gm', n)


if __name__ == '__main__':
    unittest.main()
