"""Builds the interactive map's files for the app.

    python app/tools/build_map.py

Reads Setting/build_region_map.py (the places, and the roads, railways and ferry lanes it works
out for the player map) and Setting/Region-Map-Network.png (the player map), and writes:

- app/assets/tasmere-map.webp: the player map, published with the app. It shows only what the
  players may see: the places in PLAYER_HIDE are left off it.
- App-Import/tasmere-map.json: where every place and route sits on that image. It names hidden
  places, so it is written outside app/ and never published. The campaign owner loads it on the
  World -> Map screen; each position is saved on its place's record, so a hidden place's position
  is as hidden as the place.

Places are matched to the campaign's records by name (as App-Import/tasmere-region.json names
them; a place with no position of its own is tied to the town it's in or near), routes by number, ferries by their two ports (either way round) and railways by name.

Rebuild Region-Map-Network.png first (python Setting/build_region_map.py network) if you have
changed the map script, so the image and the positions agree.
"""
import importlib.util
import json
import re
import math
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SETTING = ROOT / 'Setting'
APP = ROOT / 'app'
IMAGE_IN = SETTING / 'Region-Map-Network.png'
IMAGE_OUT = APP / 'assets' / 'tasmere-map.webp'
REGION = ROOT / 'App-Import' / 'tasmere-region.json'
OUT = ROOT / 'App-Import' / 'tasmere-map.json'


# Villain hideouts that are inside their town rather than out near it (Region-Gazetteer.md,
# "Villain Hideout Ideas"). Every other place with no position is in its town.
IN_TOWN = {'The harbour warehouse'}


def load_map_script():
    spec = importlib.util.spec_from_file_location('build_region_map', SETTING / 'build_region_map.py')
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def slug(s):
    """As build_region.py makes a place's key."""
    s = re.sub(r'[*_`]', '', s).lower().replace('’', "'")
    return re.sub(r'[^a-z0-9]+', '-', s).strip('-')


def simplify(pts, tol=0.75):
    """Douglas-Peucker: drops points that lie within tol px of the line through their neighbours."""
    if len(pts) < 3:
        return list(pts)
    a, b = pts[0], pts[-1]
    dx, dy = b[0] - a[0], b[1] - a[1]
    n = math.hypot(dx, dy) or 1e-9
    far, idx = 0.0, 0
    for i, p in enumerate(pts[1:-1], 1):
        d = abs(dy * (p[0] - a[0]) - dx * (p[1] - a[1])) / n if n > 1e-9 else math.dist(p, a)
        if d > far:
            far, idx = d, i
    if far <= tol:
        return [a, b]
    return simplify(pts[:idx + 1], tol)[:-1] + simplify(pts[idx:], tol)


def flat(line):
    """[x1, y1, x2, y2, ...]: Firestore can't store an array of arrays."""
    return [round(v, 1) for p in simplify(line) for v in p]


def main():
    if not REGION.exists():
        sys.exit(f'{REGION.relative_to(ROOT)} not found: run python app/tools/build_region.py first.')
    m = load_map_script()
    records = json.loads(REGION.read_text(encoding='utf-8'))['locations']
    names = [l['name'] for l in records if l['kind'] not in ('route', 'rail', 'ferry')]
    hide = set(m.PLAYER_HIDE)
    problems = []

    def record_name(name):
        """The campaign's name for a map place: the same, or with 'The', or the one name holding it."""
        for cand in (name, f'The {name}'):
            if cand in names:
                return cand
        hits = [n for n in names if name.lower() in n.lower()]
        return hits[0] if len(hits) == 1 else None

    # places
    places = []
    for name, kind, x, y, extras, side in m.PLACES:
        if x is None:
            continue
        rn = record_name(name)
        if not rn:
            print(f'  no place in the campaign for map place {name}: not exported')
            continue
        places.append({'name': rn, 'x': x, 'y': y, 'drawn': name not in hide})
    # a place with no position of its own belongs to the town (or place) it's in or near: its
    # first nearby town, or for a villain hideout the place the gazetteer puts it by. The app
    # lists it on that town's card. A hidden place stays hidden: it's still owner-only.
    found = {p['name'] for p in places}
    for l in records:
        if l['kind'] in ('route', 'rail', 'ferry') or l['name'] in found:
            continue
        towns = (l.get('nearby') or {}).get('towns') or []
        at = l['gm'].get('near') or (re.split(r'[(;,]', towns[0])[0].strip() if towns else '')
        if at not in found:
            print(f'  {l["name"]} ({l["kind"]}) has no position on the map, and no placed town to belong to')
            continue
        how = 'in' if l['name'] in IN_TOWN or l['kind'] != 'hideout' else 'near'
        places.append({'name': l['name'], 'at': at, 'how': how})
        print(f'  {l["name"]}: {how} {at}')

    # roads, railways and ferry lanes, worked out exactly as for the player map
    from PIL import Image
    print('Working out the roads (about a minute)...')
    base = Image.open(m.BASE).convert('RGBA')
    net = m.build_network(base.copy(), m.PLAYER_HIDE)

    ways = []
    number_of = {}
    for edge, (label, _t, *rest) in m.ROUTE_LABELS.items():
        number_of[edge] = int(label) if label.isdigit() else int(rest[1])
    route_numbers = {l['number'] for l in records if l['kind'] == 'route'}
    for edge, (line, major) in sorted(net['edges'].items()):
        if edge[0].startswith('_port_') or edge[1].startswith('_port_'):
            continue
        n = number_of.get(edge)
        if n is None:
            problems.append(f'The road {edge[0]} - {edge[1]} has no route number')
            continue
        if n not in route_numbers:
            problems.append(f'Route {n} is on the map but not in the campaign')
        ways.append({'kind': 'route', 'number': n, 'line': flat(line)})

    for (a, b), line in zip(m.FERRIES, net['ferry']):
        # the app matches a ferry by its two ports, so one added by hand in the app is found too
        if not any(l['kind'] == 'ferry' and {slug(a), slug(b)} == set(l['route']['ends']) for l in records):
            print(f'  ferry {a} - {b} is drawn but not in the region import (it will still be placed if the campaign has it)')
        ways.append({'kind': 'ferry', 'name': f'Ferry: {a} – {b}', 'ends': [a, b], 'line': flat(line)})

    rail_names = [l['name'] for l in records if l['kind'] == 'rail']
    for (name, status, _stops), (_s, line) in zip(m.RAILWAYS, net['rail']):
        rn = next((n for n in (name, f'The {name}') if n in rail_names), None)
        if not rn:
            problems.append(f'Railway {name} is on the map but not in the campaign')
            continue
        ways.append({'kind': 'rail', 'name': rn, 'line': flat(line)})

    if problems:
        print('Problems found; nothing written:')
        for p in problems:
            print(' -', p)
        sys.exit(1)

    # the player map, as WebP (about a tenth of the PNG's size)
    IMAGE_OUT.parent.mkdir(exist_ok=True)
    im = Image.open(IMAGE_IN).convert('RGB')
    im.save(IMAGE_OUT, 'WEBP', quality=86, method=6)

    data = {'app': 'tasmere-companion', 'kind': 'map-positions', 'version': 1, 'name': 'Tasmere',
            'built': date.today().isoformat(), 'image': 'assets/tasmere-map.webp',
            'width': im.width, 'height': im.height, 'places': places, 'ways': ways}
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f'Wrote {IMAGE_OUT.relative_to(ROOT)} ({IMAGE_OUT.stat().st_size // 1024} KB)')
    print(f'Wrote {OUT.relative_to(ROOT)}: {len(places)} places, '
          + ', '.join(f'{sum(1 for w in ways if w["kind"] == k)} {k}' for k in ('route', 'ferry', 'rail')))


if __name__ == '__main__':
    main()
