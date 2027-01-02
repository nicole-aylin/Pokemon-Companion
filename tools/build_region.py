"""Builds the Tasmere region import file for the app.

    python app/tools/build_region.py

Reads Setting/Region-Gazetteer.md, Setting/Biome-Encounters.md, Setting/Nearby-Locations.md
and the route, railway and ferry lists in Setting/build_region_map.py, and writes
App-Import/tasmere-region.json.

That file holds GM-only material (real-world bases, hooks, hideouts, hidden places), so it is
written outside app/ and is never published with the app. The campaign owner picks it in the
app's setup screen; the browser reads it and saves it into the campaign, with the GM-only parts
going to owner-only collections.

Each location in the output has a public part (what players may see once it is revealed) and a
`gm` part (owner only). `hidden: true` places start hidden from players.
"""
import ast
import json
import re
import sys
from datetime import date
from pathlib import Path

from mdtable import cells, plain, slug, table_at as table_after  # noqa: F401

ROOT = Path(__file__).resolve().parents[2]
SETTING = ROOT / 'Setting'
OUT = ROOT / 'App-Import' / 'tasmere-region.json'

problems = []

# Each town's Pokemart: whether it is on the coast (Bait, else Honey) and the surrounds whose
# berries and gear it stocks (app/js/marts.js SURROUNDS). Set from each town's real-world basis.
MARTS = {
    'Sailshell': (True, ['coast']), 'Solace': (False, ['wetland', 'forest']), 'Serenea': (True, ['coast', 'forest']),
    'Wildplain': (False, ['farmland']), 'Accordia': (False, ['farmland']), 'Laurelbourne': (True, ['coast']),
    'Vinera': (True, ['farmland']), 'Delvedown': (False, ['desert', 'caves']), 'Finwater Port': (True, ['coast']),
    'Ochrespring': (False, ['desert', 'mountains']), 'Stormbreak': (True, ['coast', 'tropical', 'wetland']),
    'Mount Bullhorn': (False, ['desert', 'caves']), 'Coralfern': (True, ['coast', 'tropical']),
    'Bastion': (True, ['coast', 'tropical']), 'Blackswan': (True, ['coast']), 'Nacre': (True, ['coast', 'tropical', 'desert']),
    'Hopeshore': (True, ['coast']), 'Huonwood': (True, ['coast', 'snow', 'mountains']), 'Cinderharbour': (True, ['coast', 'volcanic']),
    'Gustport': (True, ['coast']), 'Brimpool': (False, ['volcanic', 'forest']), 'Kowhai': (True, ['coast', 'farmland']),
    'Leapwater': (False, ['mountains', 'snow']), 'Kelpcove': (True, ['coast']), 'Fiordgate': (False, ['mountains', 'snow', 'wetland']),
    'Lakatoi': (True, ['coast', 'tropical']), 'Paradisa': (True, ['coast', 'tropical']), 'Calderhome': (True, ['coast', 'volcanic']),
    'Drumfire': (True, ['coast', 'volcanic']), 'Scaleport': (True, ['coast', 'tropical']),
}


def find_heading(lines, text):
    for i, l in enumerate(lines):
        if l.startswith('#') and text in l:
            return i
    raise SystemExit(f'Heading not found: {text}')


# ------------------------------------------------------------------ map script constants
def map_constants():
    src = (SETTING / 'build_region_map.py').read_text(encoding='utf-8')
    tree = ast.parse(src)
    wanted = {'PLAYER_HIDE', 'FERRIES', 'MAIN_ROUTES', 'RAILWAYS'}
    out = {}
    for node in tree.body:
        if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name) and node.targets[0].id in wanted:
            out[node.targets[0].id] = ast.literal_eval(node.value)
    return out


# ------------------------------------------------------------------ biomes
def parse_biomes():
    lines = (SETTING / 'Biome-Encounters.md').read_text(encoding='utf-8').splitlines()
    regions, biomes, restricted = [], [], []
    region = None
    i = 0
    while i < len(lines):
        l = lines[i]
        m = re.match(r'^## (\d+)\. (.+)$', l)
        if l.startswith('## 15. Restricted'):
            m = None
        if m:
            num, name = int(m.group(1)), m.group(2).strip()
            if name.startswith('Restricted') or name.startswith('New species'):
                region = None
            else:
                # intro: first non-empty paragraph after the heading
                j = i + 1
                while j < len(lines) and not lines[j].strip():
                    j += 1
                intro = plain(lines[j]) if j < len(lines) and not lines[j].startswith('#') else ''
                region = {'key': slug(name), 'name': name, 'order': num, 'description': intro, 'places': []}
                # "Sailshell, Solace and Accordia: the settled west coast..." or "Coralfern and Bastion, where..."
                lead = re.match(r'^(.+?)(?::|, where)\s', intro)
                if lead:
                    names = re.split(r',\s*|\s+and\s+', lead.group(1))
                    region['places'] = [n.strip() for n in names if n.strip()]
                region['places'].append(name)   # a place named after the region (The Albatross Isles)
                regions.append(region)
            i += 1
            continue
        m = re.match(r'^### (\d+\.\d+) (.+)$', l)
        if m and region:
            name = m.group(2).strip()
            b = {'key': slug(name), 'regionKey': region['key'], 'name': name, 'where': '', 'habitats': '',
                 'lists': {'common': [], 'uncommon': [], 'rare': []}, 'notes': ''}
            j = i + 1
            while j < len(lines) and not lines[j].startswith('|'):
                t = lines[j]
                w = re.search(r'\*\*Where:\*\*\s*(.+?)(?:\s*\*\*Dex habitats:\*\*\s*(.+))?$', t)
                if w:
                    b['where'] = plain(w.group(1))
                    b['habitats'] = plain(w.group(2) or '').rstrip('.')
                j += 1
            header, rows = table_after(lines, j)
            if [h.lower() for h in header[1:4]] != ['common', 'uncommon', 'rare'] or len(rows) != 6:
                problems.append(f'Biome-Encounters.md: {name}: expected a d6 table with Common, Uncommon and Rare')
            for r in rows:
                for col, cell in zip(['common', 'uncommon', 'rare'], r[1:4]):
                    marks = ''.join(ch for ch in ['†', '📍', '★'] if ch in cell)
                    species = cell.replace('†', '').replace('📍', '').replace('★', '').strip()
                    b['lists'][col].append({'species': species, 'marks': marks} if species else None)
            # notes: the quote block after the table
            k = j
            while k < len(lines) and lines[k].startswith('|') or (k < len(lines) and not lines[k].strip()):
                k += 1
            notes = []
            while k < len(lines) and lines[k].startswith('>'):
                notes.append(plain(lines[k].lstrip('> ')))
                k += 1
            b['notes'] = ' '.join(notes)
            biomes.append(b)
            i = j
            continue
        if l.startswith('## 15. Restricted'):
            header, rows = table_after(lines, i)
            for r in rows:
                species, found, why, where = (plain(c) for c in r[:4])
                rolled = not where.lower().startswith('not rolled')
                restricted.append({'species': species, 'foundOnly': found, 'why': why,
                                   'biomes': [x.strip() for x in where.split(',')] if rolled else [],
                                   'placedByGM': not rolled})
        i += 1
    names = {b['name'] for b in biomes}
    for r in restricted:
        for bn in r['biomes']:
            if bn not in names:
                problems.append(f'Biome-Encounters.md: restricted {r["species"]}: no biome called "{bn}"')
    return regions, biomes, restricted


# ------------------------------------------------------------------ towns
TOWN_RE = re.compile(r'^\*\*(\d+)\. (.+?)\*\* \(([^)]*)\)\.\s*\*Based on (.+?):\*\s*(.*)$')


def parse_towns(lines):
    start = find_heading(lines, 'Cities and Towns')
    end = find_heading(lines, 'Points of Interest')
    towns = []
    group = area = ''
    group_note = ''
    cur = None
    key = None
    for l in lines[start:end]:
        if l.startswith('### '):
            group, area, cur = l[4:].strip(), '', None
            continue
        if l.startswith('#### '):
            area, cur = l[5:].strip(), None
            continue
        m = TOWN_RE.match(l)
        if m:
            num, name, kind, based, basis = m.groups()
            tags = [plain(t) for t in kind.split(',')]
            cur = {'number': int(num), 'name': plain(name), 'kind': 'city' if tags[0] == 'City' else 'town',
                   'group': group, 'area': area or group, 'theme': '', 'description': '', 'localType': '',
                   'gymType': '', 'leader': '', 'contestHall': '', 'gm': {
                       'basedOn': f'{plain(based)}: {plain(basis)}', 'hooks': '', 'localPlaces': [], 'notes': []}}
            for t in tags[1:]:
                if t.endswith(' Gym'):
                    cur['gymType'] = t[:-4]
                elif 'Contest Hall' in t:
                    cur['contestHall'] = t
            towns.append(cur)
            key = None
            continue
        if not cur:
            continue
        m = re.match(r'^- \*\*(.+?):\*\*\s*(.*)$', l)
        if m:
            key, text = m.group(1), m.group(2)
            if key == 'Theme':
                t = re.match(r'^\*(.+?)\*\s*(.*)$', text)
                cur['theme'], cur['description'] = (plain(t.group(1)).rstrip('.'), plain(t.group(2))) if t else ('', plain(text))
            elif key == 'Local type':
                cur['localType'] = plain(text).rstrip('.')
            elif key == 'Gym type':
                g = re.match(r'^(\w+)\.\s*\*\*Leader:\*\*\s*([^.]+(?:\.\s*[A-Z]\.)?)\.?\s*(.*)$', text)
                if g:
                    cur['gymType'] = g.group(1)
                    cur['leader'] = plain(g.group(2))
                    if g.group(3):
                        cur['gm']['notes'].append('Gym: ' + plain(g.group(3)))
                else:
                    problems.append(f'Gazetteer: {cur["name"]}: can\'t read the gym line')
            elif key == 'Hooks':
                cur['gm']['hooks'] = plain(text)
            elif key == 'Contest Hall':
                cur['contestDescription'] = plain(text)
            elif key == 'Local places':
                pass
            continue
        m = re.match(r'^  - \*\*(.+?)\*\*[:.]?\s*(.*)$', l)
        if m and key == 'Local places':
            cur['gm']['localPlaces'].append({'name': plain(m.group(1)), 'text': plain(m.group(2))})
            continue
        if l.startswith('> '):
            cur['gm']['notes'].append(plain(l[2:]))
    return towns


# ------------------------------------------------------------------ other places
def parse_pois(lines):
    i = find_heading(lines, 'Points of Interest')
    header, rows = table_after(lines, i)
    out = []
    for r in rows:
        num, place, where, basis, theme = r[:5]
        out.append({'number': int(num), 'name': plain(re.sub(r'\s*\((Huon Isle|Victory Road)\)', '', place)),
                    'aside': (re.search(r'\((Huon Isle|Victory Road)\)', place) or [None, ''])[1],
                    'where': plain(where), 'basis': plain(basis), 'theme': plain(theme)})
    # a "The Totem of <place>" section goes to that place's GM notes. The script is published with
    # the app, so it doesn't name the place: the gazetteer heading does.
    t = find_heading(lines, 'The Totem of ')
    e = find_heading(lines, 'Smaller extras')
    title = re.sub(r'^#+\s*', '', lines[t]).strip()
    totem = {'title': title, 'place': title.split('The Totem of ', 1)[1].strip(),
             'text': '\n'.join(plain(l.lstrip('-> ')) for l in lines[t + 1:e] if l.strip())}
    return out, totem


def parse_extras(lines):
    i = find_heading(lines, 'Smaller extras')
    out = {}
    for l in lines[i + 1:]:
        if l.startswith('#') or l.startswith('---'):
            break
        m = re.match(r'^- \*\*(.+?)\*\*:\s*(.*)$', l)
        if m:
            text = m.group(2)
            gm = re.search(r'\*\(GM only:\s*(.+?)\)\*', text)
            text = re.sub(r'\s*\*\(GM only:.+?\)\*', '', text)
            out[plain(m.group(1))] = {'text': plain(text), 'basis': plain(gm.group(1)) if gm else ''}
    return out


def parse_simple_table(lines, heading):
    return table_after(lines, find_heading(lines, heading))


# 🏠 Tasmere is drawn at half scale: a route's travel time is its real road distance ÷ 2, walked at
# 18 miles (29 km) a day (Rules/03), to the nearest half day. See the gazetteer's Routes section.
MAP_SCALE = 2
KM_A_DAY = 29


def parse_distance(text):
    """The real km in a Distance cell ("1,160 km (via ...)"), or None when it gives none."""
    m = re.search(r'([\d,]+(?:\.\d+)?)\s*km', text or '')
    return float(m.group(1).replace(',', '')) if m else None


def travel_days(km):
    """The on-foot travel time for a real distance: half scale, nearest half day, at least half a day."""
    if not km:
        return None
    return max(0.5, round(km / MAP_SCALE / KM_A_DAY * 2) / 2)


def parse_routes(lines):
    def distance(h, r):
        i = next((k for k, x in enumerate(h) if plain(x).startswith('Distance')), None)
        text = plain(r[i]) if i is not None and i < len(r) else ''
        return {'distance': text, 'km': parse_distance(text)}

    named = []
    h, rows = parse_simple_table(lines, 'Named routes')
    for r in rows:
        m = re.match(r'\*\*(.+?)\*\*\s*\(Route (\d+)\)', r[0])
        a, b = [plain(x) for x in r[2].split(' and ')]
        named.append({'number': int(m.group(2)), 'name': m.group(1), 'where': plain(r[1]), 'ends': [a, b],
                      'basis': plain(r[3]), 'theme': plain(r[4]), **distance(h, r)})
    numbered = []
    h, rows = parse_simple_table(lines, 'Numbered routes')
    for r in rows:
        num = int(re.search(r'\d+', r[0]).group())
        a, b = [plain(x) for x in r[1].split('–')]
        numbered.append({'number': num, 'name': '', 'where': '', 'ends': [a, b], 'safe': plain(r[2]) == 'Safe',
                         'basis': plain(r[3]), 'theme': '', **distance(h, r)})
    return named, numbered


def parse_nearby():
    lines = (SETTING / 'Nearby-Locations.md').read_text(encoding='utf-8').splitlines()
    out = {}
    for l in lines:
        if not l.startswith('| ') or l.startswith('| Location') or l.startswith('| ---'):
            continue
        name, kind, towns, places = cells(l)[:4]
        flags = {'hidden': '🔒' in name, 'gmOnly': '🕶️' in name}
        clean = name.replace('🔒', '').replace('🕶️', '').strip()

        def items(text, sep):
            if text in ('—', ''):
                return []
            # split on the separator, but not inside brackets: "Wildplain (The Haze Ranges, Route 22)"
            parts, depth, cur = [], 0, ''
            k = 0
            while k < len(text):
                ch = text[k]
                depth += ch == '('
                depth -= ch == ')'
                if depth == 0 and text.startswith(sep, k):
                    parts.append(cur); cur = ''; k += len(sep); continue
                cur += ch; k += 1
            parts.append(cur)
            return [x.strip() for x in parts if x.strip()]

        out[clean] = {**flags, 'type': kind, 'towns': items(towns, ', '), 'places': items(places, '; ')}
    return out


def public_items(items):
    """Nearby entries players may see: no hidden or GM-only places, and no ⚠️ guesses."""
    return [re.sub(r'\s*⚠️', '', x).strip() for x in items if '🔒' not in x and '🕶️' not in x]


# ------------------------------------------------------------------ assemble
def main():
    consts = map_constants()
    gz = (SETTING / 'Region-Gazetteer.md').read_text(encoding='utf-8').splitlines()
    regions, biomes, restricted = parse_biomes()
    towns = parse_towns(gz)
    pois, totem = parse_pois(gz)
    extras = parse_extras(gz)
    nearby = parse_nearby()
    named, numbered = parse_routes(gz)
    hide = set(consts['PLAYER_HIDE'])

    region_name = {r['key']: r['name'] for r in regions}
    region_of = {}
    for r in regions:
        for p in r.pop('places'):
            region_of[p] = r['key']
    biome_by_name = {b['name']: b['key'] for b in biomes}

    locations = []
    by_name = {}

    def add(loc):
        loc['key'] = slug(loc['name'])
        if loc['key'] in by_name:
            problems.append(f'Two places are both called {loc["name"]}')
        by_name[loc['name']] = loc
        locations.append(loc)
        return loc

    def near(name):
        if name in nearby:
            return nearby[name]
        for k, v in nearby.items():
            if len(k) > 4 and (k in name or name in k):
                return v
        return None

    def hidden_name(name):
        return any(h == name or (len(h) > 4 and h in name) for h in hide)

    def nearby_for(name, loc):
        n = near(name)
        if not n:
            return
        loc['nearby'] = {'towns': public_items(n['towns']), 'places': public_items(n['places'])}
        loc['gm']['nearby'] = {'towns': n['towns'], 'places': n['places']}

    # towns, with their gyms and contest halls
    gh, gyms = parse_simple_table(gz, 'Gyms (18)')
    gym_by_town = {plain(r[1]): {'type': plain(r[0]), 'leader': plain(r[2]), 'why': plain(r[3])} for r in gyms}
    ch, halls = parse_simple_table(gz, 'Contest Halls')
    hall_by_town = {plain(r[1]): {'name': plain(r[0]), 'why': plain(r[2])} for r in halls}
    for t in towns:
        name = t['name']
        gym = gym_by_town.get(name)
        if bool(gym) != bool(t['gymType']):
            problems.append(f'Gazetteer: {name}: the town entry and the Gyms table disagree about a gym')
        hall = hall_by_town.get(name)
        loc = add({
            'kind': t['kind'], 'name': name, 'number': t['number'], 'area': t['area'], 'group': t['group'],
            'regionKey': region_of.get(name, ''), 'biomeKey': '',
            'theme': t['theme'], 'description': t['description'], 'localType': t['localType'],
            'services': {'pokemart': True, 'pokemonCenter': True,
                         'gym': {'type': gym['type'], 'leader': gym['leader']} if gym else None,
                         'contestHall': hall['name'] if hall else ''},
            'mart': {'coastal': MARTS[name][0], 'surrounds': MARTS[name][1]} if name in MARTS else None,
            'hidden': False, 'gm': {
                'basedOn': t['gm']['basedOn'], 'hooks': t['gm']['hooks'],
                'localPlaces': t['gm']['localPlaces'], 'notes': t['gm']['notes'],
                'gymWhy': gym['why'] if gym else '', 'contest': (t.get('contestDescription') or (hall or {}).get('why', '')),
            }})
        # local places the player map hides are noted as hidden in the GM notes
        for lp in loc['gm']['localPlaces']:
            if lp['name'] in hide:
                lp['hidden'] = True
        nearby_for(name, loc)
        if not loc['regionKey']:
            problems.append(f'No biome region names {name} in its intro (Biome-Encounters.md)')

    def biome_for(name):
        for bn, key in biome_by_name.items():
            core = re.sub(r'^(The|Mt\.) ', '', name)
            if core and core in bn:
                return key
        return ''

    for p in pois:
        loc = add({'kind': 'poi', 'name': p['name'], 'number': p['number'], 'area': p['aside'], 'group': '',
                   'regionKey': region_of.get(p['name'], ''), 'biomeKey': biome_for(p['name']),
                   'description': p['where'], 'hidden': p['name'] in hide,
                   'gm': {'basedOn': p['basis'], 'theme': p['theme'], 'notes': []}})
        if p['name'] == totem['place']:
            loc['gm']['notes'].append(f"{totem['title']}. {totem['text']}")
            totem['used'] = True
        nearby_for(p['name'], loc)

    if not totem.get('used'):
        problems.append(f"Gazetteer: {totem['title']}: no point of interest called {totem['place']}")

    for name, e in extras.items():
        if name not in nearby:
            continue   # "The Big Things" is a theme, not a place
        loc = add({'kind': 'poi', 'name': name, 'area': '', 'group': 'Smaller extras', 'regionKey': region_of.get(name, ''),
                   'biomeKey': biome_for(name), 'description': '', 'hidden': name in hide or nearby[name]['hidden'],
                   'gm': {'basedOn': e['basis'], 'theme': e['text'], 'notes': []}})
        nearby_for(name, loc)

    # Starfall Crater and other route places listed in the nearby file
    for name, n in nearby.items():
        if n['type'].startswith('Route place') and name not in by_name:
            loc = add({'kind': 'poi', 'name': name, 'area': '', 'group': n['type'], 'regionKey': region_of.get(name, ''),
                       'biomeKey': '', 'description': n['type'], 'hidden': n['hidden'], 'gm': {'notes': []}})
            nearby_for(name, loc)

    # day cares
    dh, daycares = parse_simple_table(gz, 'Day Cares')
    for r in daycares:
        name = plain(r[0])
        n = near(name) or {}
        loc = add({'kind': 'daycare', 'name': name, 'area': '', 'group': 'Day care', 'regionKey': '',
                   'biomeKey': '', 'description': plain(r[1]), 'hidden': hidden_name(name) or n.get('hidden', False),
                   'gm': {'basedOn': plain(r[2]), 'theme': plain(r[3]), 'notes': []}})
        nearby_for(name, loc)

    # villain hideouts: always GM-only, and named as in the nearby list
    hh, hideouts = parse_simple_table(gz, 'Villain Hideout Ideas')
    hideout_names = [k for k, v in nearby.items() if v['type'] == 'Villain hideout']
    for r in hideouts:
        near_town, text = plain(r[0]), plain(r[1])
        match = [k for k in hideout_names if nearby[k]['towns'] and nearby[k]['towns'][0].startswith(near_town)]
        name = match[0] if match else f'Hideout near {near_town}'
        if not match:
            problems.append(f'Nearby-Locations.md: no hideout listed near {near_town}')
        name = name[0].upper() + name[1:]
        loc = add({'kind': 'hideout', 'name': name, 'area': '', 'group': 'Villain hideout',
                   'regionKey': region_of.get(near_town, ''), 'biomeKey': '', 'description': '',
                   'hidden': True, 'gmOnly': True, 'gm': {'theme': text, 'near': near_town, 'notes': []}})
        nearby_for(match[0] if match else name, loc)

    # region for places not named in a biome region's intro: from the first nearby town
    for loc in locations:
        if not loc['regionKey']:
            towns_near = (near(loc['name']) or {}).get('towns') or []
            for t in towns_near:
                t = re.split(r'[,;(]', re.sub(r'[⚠️🔒🕶️]', '', t))[0].strip()
                if t in by_name and by_name[t].get('regionKey'):
                    loc['regionKey'] = by_name[t]['regionKey']
                    break

    # routes: Safe if the pair is next to each other in one of the map's Safe chains
    safe_pairs = set()
    for safety, _, chain in consts['MAIN_ROUTES']:
        if safety == 'safe':
            for a, b in zip(chain, chain[1:]):
                safe_pairs.add(frozenset((a, b)))
    for r in sorted(named + numbered, key=lambda r: r['number']):
        a, b = r['ends']
        for end in (a, b):
            if end not in by_name:
                problems.append(f'Route {r["number"]}: no place called {end}')
        safe = r.get('safe', frozenset((a, b)) in safe_pairs)
        if 'safe' in r and (frozenset((a, b)) in safe_pairs) != safe:
            problems.append(f'Route {r["number"]}: the gazetteer and the map disagree about Safe or Unsafe')
        ra, rb = (by_name.get(a) or {}).get('regionKey', ''), (by_name.get(b) or {}).get('regionKey', '')
        name = f'{r["name"]} (Route {r["number"]})' if r['name'] else f'Route {r["number"]}'
        add({'kind': 'route', 'name': name, 'number': r['number'], 'area': '', 'group': 'Named route' if r['name'] else 'Route',
             'regionKey': ra or rb, 'biomeKey': '', 'description': r['where'], 'hidden': False,
             'route': {'ends': [slug(a), slug(b)], 'safe': safe, 'travelDays': travel_days(r.get('km')), 'terrain': '', 'dc': None},
             'gm': {'basedOn': r['basis'], 'theme': r['theme'], 'notes': ([] if ra == rb else
                    [f'Crosses from {region_name.get(ra, "?")} to {region_name.get(rb, "?")}: its region was taken from {a}.'])
                    + ([f'Real distance: {r["distance"]}. At half scale that is {travel_days(r["km"]):g} days on foot.'] if r.get('km') else [])}})
        if not r.get('km'):
            problems.append(f'Route {r["number"]}: no Distance in km, so the app will guess its travel time')

    # railways
    rh, rails = parse_simple_table(gz, 'Railways')
    for r in rails:
        name = plain(r[0])
        stops = [plain(s) for s in r[1].split('–')]
        for s in stops:
            if s not in by_name:
                problems.append(f'Railway {name}: no place called {s}')
        add({'kind': 'rail', 'name': name, 'area': '', 'group': 'Railway', 'regionKey': (by_name.get(stops[0]) or {}).get('regionKey', ''),
             'biomeKey': '', 'description': f'Passenger trains: {plain(r[2])}. Freight: {plain(r[3])}.', 'hidden': False,
             'rail': {'stops': [slug(s) for s in stops]},
             'gm': {'basedOn': plain(r[4]), 'theme': plain(r[5]) if len(r) > 5 else '', 'notes': []}})

    # ferries: every lane the map script draws
    for a, b in consts['FERRIES']:
        for end in (a, b):
            if end not in by_name:
                problems.append(f'Ferry {a}–{b}: no place called {end}')
        add({'kind': 'ferry', 'name': f'Ferry: {a} – {b}', 'area': '', 'group': 'Ferry lane',
             'regionKey': (by_name.get(a) or {}).get('regionKey', ''), 'biomeKey': '', 'description': '',
             'hidden': False, 'route': {'ends': [slug(a), slug(b)], 'safe': None, 'travelDays': None, 'terrain': 'Sea', 'dc': None},
             'gm': {'notes': []}})

    counts = {}
    for loc in locations:
        counts[loc['kind']] = counts.get(loc['kind'], 0) + 1
    expected = {'city': None, 'town': None, 'poi': None, 'daycare': 4, 'hideout': 7, 'route': 34}
    if counts.get('city', 0) + counts.get('town', 0) != 30:
        problems.append(f'Expected 30 towns and cities, found {counts.get("city", 0) + counts.get("town", 0)}')
    for k, n in expected.items():
        if n and counts.get(k) != n:
            problems.append(f'Expected {n} {k}, found {counts.get(k, 0)}')

    if problems:
        print('Problems found; nothing written:')
        for p in problems:
            print(' -', p)
        sys.exit(1)

    OUT.parent.mkdir(exist_ok=True)
    data = {'app': 'tasmere-companion', 'kind': 'region-import', 'version': 1, 'name': 'Tasmere',
            'built': date.today().isoformat(),
            'sources': ['Setting/Region-Gazetteer.md', 'Setting/Biome-Encounters.md',
                        'Setting/Nearby-Locations.md', 'Setting/build_region_map.py'],
            'regions': regions, 'biomes': biomes, 'restricted': restricted, 'locations': locations}
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f'Wrote {OUT.relative_to(ROOT)}')
    print(f'  {len(regions)} regions, {len(biomes)} biomes, {len(restricted)} restricted species')
    print('  ' + ', '.join(f'{v} {k}' for k, v in sorted(counts.items())))
    print(f'  hidden at the start: {sum(1 for l in locations if l["hidden"])}')


if __name__ == '__main__':
    main()
