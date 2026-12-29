"""Builds the Tasmere NPC and rumor import file for the app (features 6 and 8).

    python app/tools/build_story.py

Reads Setting/Local-NPCs.md, Setting/Gym-Leaders.md and Setting/Villain-Teams.md, plus the
rumours named in Setting/Region-Gazetteer.md and the NPC files, and writes
App-Import/tasmere-story.json.

Like the region file, it holds GM-only material (real-world bases, hooks, the villain plan), so
it's written outside app/ and never published. The campaign owner loads it on the Story screen
(People tab → Import NPCs and rumors). Every NPC, faction and rumor starts hidden from players.

Each record has a public part and a `gm` part (owner only: GM notes). Places are named, not keyed:
the app matches them to the campaign's own places by name.
"""
import json
import re
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SETTING = ROOT / 'Setting'
OUT = ROOT / 'App-Import' / 'tasmere-story.json'

problems = []


def plain(s):
    """Strips Markdown bold, italics and code marks, and trims."""
    s = re.sub(r'\*\*(.+?)\*\*', r'\1', s)
    s = re.sub(r'(?<!\*)\*(?!\s)(.+?)\*', r'\1', s)
    return s.replace('`', '').strip()


def cells(line):
    return [c.strip() for c in line.strip().strip('|').split('|')]


def bullets(block):
    """The '- **Label:** text' bullets of one entry: {label: text}. Sub-bullets join their parent."""
    out, last = {}, None
    for line in block:
        m = re.match(r'^- \*\*(.+?):?\*\*:?\s*(.*)$', line)
        if m:
            last = m.group(1).rstrip(':').strip()
            out[last] = m.group(2).strip()
        elif re.match(r'^\s+- ', line) and last:
            out[last] += '\n' + line.strip()
    return out


def entries(path, town_of):
    """(heading text, town heading text, block lines) for each ### entry under a ## heading."""
    lines = path.read_text(encoding='utf-8').splitlines()
    town, cur, out = None, None, []
    for line in lines:
        if line.startswith('## '):
            town = line[3:].strip()
            cur = None
        elif line.startswith('### ') and town:
            cur = (line[4:].strip(), town, [])
            out.append(cur)
        elif cur and line.startswith('---'):
            cur = None
        elif cur is not None:
            cur[2].append(line)
    return [(h, town_of(t), b) for h, t, b in out]


def split_change(text):
    """Pulls a team **Change:** note out of a Pokemon line: (public text, GM note)."""
    m = re.search(r'\s*\*\*Change:\*\*\s*(.+)$', text, re.S)
    if not m:
        return text.strip(), ''
    return text[:m.start()].strip(), f'Team change: {m.group(1).strip()}'


def name_of(heading):
    return plain(heading.split(',')[0])


def role_kind(name, who):
    t = f'{name} {who}'.lower()
    if 'professor' in t:
        return 'professor'
    if 'ranger' in t or 'league' in t:
        return 'league'
    return 'townsperson'


def gm_text(*parts):
    return '\n\n'.join(p for p in parts if p)


def local_npcs():
    out = []
    for heading, town, block in entries(SETTING / 'Local-NPCs.md', lambda t: t):
        f = bullets(block)
        name = name_of(heading)
        if 'Who' not in f:
            problems.append(f'Local-NPCs.md: {heading} has no **Who:** line')
            continue
        pokemon, change = split_change(f.get('Pokemon', ''))
        out.append({
            'kind': 'npc', 'name': name, 'roleKind': role_kind(name, f['Who']), 'role': plain(f['Who']).split('. "')[0].rstrip('.'),
            'town': town, 'foundAt': plain(f.get('Found at', '')).rstrip('.'), 'pokemon': pokemon,
            'sideQuest': f.get('Side quest', ''), 'quirk': f.get('Quirk', ''), 'notes': f['Who'],
            'gm': {'basedOn': plain(f.get('Based on (GM only)', '')), 'hooks': f.get('Hooks', ''), 'text': gm_text(change)},
        })
    return out


def gym_leaders():
    out = []
    def town_of(h):
        m = re.match(r'(\w+): ([^(,]+)', h)
        return (m.group(1), m.group(2).strip()) if m else (None, None)
    for heading, (typ, town), block in entries(SETTING / 'Gym-Leaders.md', town_of):
        if not typ:
            problems.append(f'Gym-Leaders.md: no type and town in the heading above {heading}')
            continue
        f = bullets(block)
        side = next((f[k] for k in f if k.startswith('Side task')), '')
        when = next((re.search(r'\((.+)\)', k).group(1) for k in f if k.startswith('Side task (')), '')
        warn = '\n'.join(l.strip()[2:] for l in side.splitlines()[1:])
        side = side.splitlines()[0] if side else ''
        out.append({
            'kind': 'npc', 'name': plain(heading), 'roleKind': 'gym-leader', 'role': f'{typ} Gym Leader',
            'town': town, 'foundAt': f'{town} Gym', 'pokemon': f.get('Ace', ''),
            'sideQuest': f'{f"({when}) " if when else ""}{side}', 'quirk': f.get('Quirk', ''), 'notes': f.get('Theme', ''),
            'gm': {'basedOn': plain(f.get('Based on (GM only)', '')), 'hooks': f.get('Beyond the gym', ''), 'text': gm_text(warn)},
        })
    return out


def table_rows(lines, start):
    i = start
    while i < len(lines) and not lines[i].startswith('|'):
        i += 1
    header = cells(lines[i])
    rows, i = [], i + 2
    while i < len(lines) and lines[i].startswith('|'):
        rows.append(dict(zip(header, cells(lines[i]))))
        i += 1
    return rows


def villains():
    lines = (SETTING / 'Villain-Teams.md').read_text(encoding='utf-8').splitlines()
    top = {plain(r['Team']): r for r in table_rows(lines, 0)}
    factions, npcs = [], []
    for key, fname in (('The Landbridge Foundation', 'The Landbridge Foundation'), ('The Saltmarket', 'The Saltmarket')):
        r = top.get(key)
        if not r:
            problems.append(f'Villain-Teams.md: no row for {key} in the first table')
            continue
        factions.append({'kind': 'faction', 'name': fname, 'villain': True, 'role': plain(r['Public face']),
                         'gm': {'text': gm_text(f"**Real goal:** {plain(r['Real goal'])}", f"**Faction Die:** {plain(r['Faction Die']).replace(' (see below)', '')}", 'Its countdowns are in `Setting/Villain-Teams.md`: add them on the Factions tab.')}})
    # the two leadership tables, in order: the Foundation's, then the Saltmarket's
    starts = [i for i, l in enumerate(lines) if l.strip() == '### Leadership']
    if len(starts) != 2:
        problems.append(f'Villain-Teams.md: expected 2 "### Leadership" tables, found {len(starts)}')
    for start, fname in zip(starts, ('The Landbridge Foundation', 'The Saltmarket')):
        for r in table_rows(lines, start):
            name = plain(r['Trainer'])
            nick = re.search(r'"(.+?)"', name)
            role = plain(r.get('Public role') or r.get('Role') or '')
            team = plain(next((v for k, v in r.items() if k.startswith('Team')), ''))
            npcs.append({'kind': 'npc', 'name': name.split(',')[0].strip(), 'roleKind': 'villain', 'role': role.split('.')[0],
                         'faction': fname, 'town': '', 'foundAt': '', 'pokemon': team, 'sideQuest': '', 'quirk': '', 'notes': role,
                         'gm': {'basedOn': '', 'hooks': '', 'text': gm_text(f"**What drives them:** {plain(r['What drives them'])}" if r.get('What drives them') else '',
                                                                           '⚠️ Team Ranks are placeholders (Villain-Teams.md).')}})
    return factions, npcs


# ------------------------------------------------------------------ rumors
# The rumours already in the setting, written as a player would hear them. `check` is text that
# must still be in `source`, so a rewrite of the setting stops the build instead of going stale.
# ⚠️ The setting doesn't say which rumours are true: truth is left for the GM to set.
RUMORS = [
    {'text': 'Deep in the opal fields there is a jewelled legend: a Pokemon made of gemstone.', 'where': 'Delvedown',
     'points': 'Delvedown opal fields', 'heardFrom': '"Opal" Annie Kovač',
     'source': 'Region-Gazetteer.md', 'check': 'Rumours of a jewelled legend deep in the opal fields'},
    {'text': "Something alien is inside the meteorite they're studying at Site Nine.", 'where': 'Ochrespring',
     'points': 'Site Nine; Starfall Crater', 'heardFrom': 'Mack Durran',
     'source': 'Region-Gazetteer.md', 'check': 'there are rumours of something alien inside it'},
    {'text': "Black Tom Maddox's pirate hoard was never found. It's on one of the Hundred Isles, and a Ghost Pokemon guards the island.",
     'where': 'Hopeshore', 'points': 'The Hundred Isles', 'heardFrom': '',
     'source': 'Region-Gazetteer.md', 'check': 'His hoard was never found'},
    {'text': 'Kakaplume, thought gone from the isles, have been heard booming at night in a hidden valley.', 'where': 'Fiordgate',
     'points': 'Cascade Sound', 'heardFrom': '',
     'source': 'Region-Gazetteer.md', 'check': 'A rumour of Kakaplume, thought to be gone from the isles'},
    {'text': 'A vast sleeper lies under the desert at Sunfire Rock.', 'where': 'Sunfire Rock',
     'points': 'Sunfire Rock', 'heardFrom': '',
     'source': 'Region-Gazetteer.md', 'check': 'Legendary rumours of a vast sleeper under the desert'},
    {'text': 'A smuggling boat has been slipping in and out at night.', 'where': 'Stormbreak',
     'points': 'The Saltmarket', 'heardFrom': 'Hendra Tan',
     'source': 'Local-NPCs.md', 'check': 'a rumour (a smuggling boat, a strange Pokemon in Lilywater Marsh, a villain sighting)'},
    {'text': "There's a strange Pokemon in Lilywater Marsh.", 'where': 'Stormbreak',
     'points': 'Lilywater Marsh', 'heardFrom': 'Hendra Tan',
     'source': 'Local-NPCs.md', 'check': 'a strange Pokemon in Lilywater Marsh'},
    {'text': 'Someone saw people from the villain team near town.', 'where': 'Stormbreak',
     'points': 'The Landbridge Foundation', 'heardFrom': 'Hendra Tan',
     'source': 'Local-NPCs.md', 'check': 'a villain sighting'},
]


def rumors():
    out = []
    for r in RUMORS:
        text = (SETTING / r['source']).read_text(encoding='utf-8')
        if r['check'] not in text:
            problems.append(f"{r['source']} no longer says \"{r['check']}\": update RUMORS in build_story.py")
        out.append({'text': r['text'], 'where': r['where'], 'points': r['points'], 'heardFrom': r['heardFrom'],
                    'gm': {'truth': '', 'text': f"From `Setting/{r['source']}`: \"{r['check']}\". ⚠️ Truth not set: decide it."}})
    return out


def main():
    npcs = local_npcs() + gym_leaders()
    factions, team = villains()
    npcs += team
    rum = rumors()
    seen = {}
    for n in npcs + factions:
        key = n['name'].lower()
        if key in seen:
            problems.append(f"Two NPCs called {n['name']}")
        seen[key] = n
    if problems:
        print('build_story: problems found, nothing written:', file=sys.stderr)
        for p in problems:
            print(f'  - {p}', file=sys.stderr)
        sys.exit(1)
    data = {'app': 'tasmere-companion', 'kind': 'story-import', 'version': 1, 'built': date.today().isoformat(),
            'name': 'Tasmere', 'factions': factions, 'npcs': npcs, 'rumors': rum}
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding='utf-8')
    kinds = {}
    for n in npcs:
        kinds[n['roleKind']] = kinds.get(n['roleKind'], 0) + 1
    print(f'build_story: {len(factions)} factions, {len(npcs)} NPCs ({", ".join(f"{v} {k}" for k, v in kinds.items())}), {len(rum)} rumors -> {OUT.relative_to(ROOT)}')


if __name__ == '__main__':
    main()
