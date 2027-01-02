"""Tests of build_region.py's gazetteer readers, including what stays GM-only."""
import unittest

import helpers  # noqa: F401
import build_region as R

GAZ = """# Region Gazetteer

## Cities and Towns

### Northern Isles

#### The Coast

**1. Brindle** (City, Fire Gym, Normal Contest Hall). *Based on Hobart:* the old harbour.
- **Theme:** *Old harbour.* A town of ships.
- **Local type:** Water.
- **Gym type:** Fire. **Leader:** Ada Smith. Uses sun teams.
- **Hooks:** A missing ship.
- **Local places:**
  - **The Wharf**: fish market.
  - **Bell Tower**. It rings.
> A GM aside.

**2. Pebble** (Town). *Based on Ross:* a village.
- **Gym type:** none here, sorry

## Points of Interest

| # | Place | Where | Basis | Theme |
|---|---|---|---|---|
| 1 | **Old Mill** (Huon Isle) | north | A mill | ruins |
| 2 | Lighthouse | coast | A light | sea |

## The Totem of Lighthouse

- A great Pokemon sleeps here.
> It wakes in storms.

## Smaller extras

- **Bog**: Wet. *(GM only: a lab is under it)*
- **Bell**: Rings at noon.

---

## Named routes

| Route | Where | Ends | Basis | Theme |
|---|---|---|---|---|
| **Coast Road** (Route 1) | south | Brindle and *Pebble* | A1 | sea |

## Numbered routes

| Route | Ends | Safety | Basis | Distance |
|---|---|---|---|---|
| Route 2 | Brindle – Pebble | Safe | B road | 1,160 km (via the hills) |
| Route 3 | Pebble – Bog | Wild | C road | ⚠️ a guess |
""".splitlines()


class Text(unittest.TestCase):
    def test_slug(self):
        self.assertEqual(R.slug('Route 1: The Coast Road'), 'route-1-the-coast-road')
        self.assertEqual(R.slug('Kate’s *Inn*'), 'kate-s-inn')

    def test_plain(self):
        self.assertEqual(R.plain(' **bold** and *it* `code` '), 'bold and it code')
        self.assertEqual(R.plain('2 * 3 * 4'), '2 * 3 * 4', 'a lone asterisk is not italics')

    def test_cells_and_tables(self):
        self.assertEqual(R.cells('| a | b |'), ['a', 'b'])
        header, rows = R.table_after(['text', '| A | B |', '|---|---|', '| 1 | 2 |', 'after'], 0)
        self.assertEqual([header, rows], [['A', 'B'], [['1', '2']]])
        with self.assertRaises(SystemExit):
            R.find_heading(GAZ, 'No such heading')


class Gazetteer(unittest.TestCase):
    def setUp(self):
        R.problems.clear()

    def test_towns(self):
        brindle, pebble = R.parse_towns(GAZ)
        self.assertEqual([brindle['number'], brindle['name'], brindle['kind'], brindle['group'], brindle['area']],
                         [1, 'Brindle', 'city', 'Northern Isles', 'The Coast'])
        self.assertEqual([brindle['theme'], brindle['description'], brindle['localType']], ['Old harbour', 'A town of ships.', 'Water'])
        self.assertEqual([brindle['gymType'], brindle['leader'], brindle['contestHall']], ['Fire', 'Ada Smith', 'Normal Contest Hall'])
        self.assertEqual(brindle['gm']['basedOn'], 'Hobart: the old harbour.')
        self.assertEqual(brindle['gm']['hooks'], 'A missing ship.')
        self.assertEqual(brindle['gm']['localPlaces'], [{'name': 'The Wharf', 'text': 'fish market.'}, {'name': 'Bell Tower', 'text': 'It rings.'}])
        self.assertEqual(brindle['gm']['notes'], ['Gym: Uses sun teams.', 'A GM aside.'])
        self.assertEqual([pebble['kind'], pebble['area']], ['town', 'The Coast'])

    def test_a_gym_line_it_cannot_read_is_a_problem(self):
        R.parse_towns(GAZ)
        self.assertEqual(R.problems, ["Gazetteer: Pebble: can't read the gym line"])

    def test_the_real_world_basis_is_gm_only(self):
        brindle = R.parse_towns(GAZ)[0]
        public = {k: v for k, v in brindle.items() if k != 'gm'}
        self.assertNotIn('Hobart', str(public))

    def test_points_of_interest_and_the_totem(self):
        pois, totem = R.parse_pois(GAZ)
        self.assertEqual([(p['number'], p['name'], p['aside']) for p in pois], [(1, 'Old Mill', 'Huon Isle'), (2, 'Lighthouse', '')])
        self.assertEqual([totem['title'], totem['place']], ['The Totem of Lighthouse', 'Lighthouse'])
        self.assertEqual(totem['text'], 'A great Pokemon sleeps here.\nIt wakes in storms.')

    def test_smaller_extras_keep_gm_notes_apart(self):
        ex = R.parse_extras(GAZ)
        self.assertEqual(ex, {'Bog': {'text': 'Wet.', 'basis': 'a lab is under it'}, 'Bell': {'text': 'Rings at noon.', 'basis': ''}})

    def test_routes(self):
        named, numbered = R.parse_routes(GAZ)
        self.assertEqual([(r['number'], r['name'], r['ends']) for r in named], [(1, 'Coast Road', ['Brindle', 'Pebble'])])
        self.assertEqual([(r['number'], r['ends'], r['safe']) for r in numbered], [(2, ['Brindle', 'Pebble'], True), (3, ['Pebble', 'Bog'], False)])

    def test_route_distances(self):
        named, numbered = R.parse_routes(GAZ)
        self.assertEqual([r['km'] for r in named + numbered], [None, 1160, None], 'no column, a distance, no km in the cell')
        self.assertEqual(numbered[0]['distance'], '1,160 km (via the hills)')

    def test_travel_days_are_half_scale_to_the_half_day(self):
        self.assertEqual(R.travel_days(880), 15)      # 880 / 2 / 29 = 15.2
        self.assertEqual(R.travel_days(170), 3)       # 2.9
        self.assertEqual(R.travel_days(1160), 20)
        self.assertEqual(R.travel_days(10), 0.5, 'never less than half a day')
        self.assertIsNone(R.travel_days(None))

    def test_public_items_drop_hidden_and_gm_places(self):
        self.assertEqual(R.public_items(['Brindle', 'Cave 🔒', 'Lab 🕶️', 'Bog ⚠️']), ['Brindle', 'Bog'])


class RealGazetteer(unittest.TestCase):
    """The campaign's own Setting files read without problems."""

    def test_the_real_setting_files(self):
        R.problems.clear()
        gz = (R.SETTING / 'Region-Gazetteer.md').read_text(encoding='utf-8').splitlines()
        self.assertTrue(R.parse_towns(gz))
        self.assertTrue(R.parse_pois(gz)[0])
        R.parse_extras(gz)
        named, numbered = R.parse_routes(gz)
        self.assertTrue(named or numbered)
        self.assertTrue(R.parse_nearby())
        self.assertTrue(R.map_constants())
        self.assertEqual(R.problems, [])


if __name__ == '__main__':
    unittest.main()
