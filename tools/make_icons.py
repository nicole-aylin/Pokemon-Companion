"""Builds the app's Pokemon-style icons from the drawings below.

Writes one SVG per icon to assets/icons/ (with preview.html, to see them all) and js/pk-icons.js,
which the screens use. Run it from anywhere after changing a drawing, then run tools/stamp.py:
    python app/tools/make_icons.py
"""
import math, os, sys, html, json
APPDIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(APPDIR, 'assets', 'icons')
os.makedirs(OUT, exist_ok=True)

RED, DARK, BLUE, GOLD, GREEN, PURPLE = '#c8102e', '#23262d', '#3a9be0', '#f3c623', '#2f7d3a', '#5b3fa8'
S = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"'

def ball(top=RED, cx=12, cy=12, r=9.5, button='#fff', extra=''):
    return (f'<path d="M{cx-r} {cy}a{r} {r} 0 0 1 {2*r} 0z" fill="{top}"/>'
            f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="none" stroke="currentColor" stroke-width="2"/>'
            f'{extra}'
            f'<path d="M{cx-r} {cy}h{r*0.66:.2f}M{cx+r*0.34:.2f} {cy}h{r*0.66:.2f}" stroke="currentColor" stroke-width="2"/>'
            f'<circle cx="{cx}" cy="{cy}" r="{r*0.32:.2f}" fill="{button}" stroke="currentColor" stroke-width="2"/>')

def star(cx, cy, R, r, n):
    pts = []
    for i in range(2 * n):
        a = math.pi * i / n - math.pi / 2
        rr = R if i % 2 == 0 else r
        pts.append(f'{cx + rr*math.cos(a):.1f} {cy + rr*math.sin(a):.1f}')
    return 'M' + 'L'.join(pts) + 'z'

GLYPH = {
  'electric': ('M13.5 2L4.5 13.5h6L9.5 22l9-12h-6z', 'f', '#f2c418'),
  'grassy': ('M4 20C4 10 10 4 20.5 3.5C20.5 14 14 20 4 20zM4 20l8.5-8.5', 'f', GREEN),
  'misty': ('M12 2l2.3 7.7L22 12l-7.7 2.3L12 22l-2.3-7.7L2 12l7.7-2.3z', 'f', '#c2407e'),
  'psychic': ('M2 12s4-6.5 10-6.5S22 12 22 12s-4 6.5-10 6.5S2 12 2 12zM9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0z', 's', '#c8336b'),
}
def terrain(k):
    d, mode, col = GLYPH[k]
    g = (f'<path d="{d}" fill="{col}" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>' if mode == 'f'
         else f'<path d="{d}" fill="none" stroke="{col}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>')
    return (f'<g transform="translate(4.1 -0.4) scale(.66)">{g}</g>'
            '<path d="M2 20.5c2.5-1.6 4.5-1.8 6.7 0s4.5 1.6 6.6 0s4.5-1.6 6.7 0" ' + S + '/>'
            '')

def tag(text, bg, ink):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="18" viewBox="0 0 40 18" role="img" aria-label="{text}">'
            f'<rect x="1" y="1" width="38" height="16" rx="4" fill="{bg}" stroke="{DARK}" stroke-width="1.5"/>'
            f'<text x="20" y="13" text-anchor="middle" font-family="Space Grotesk, Inter, Arial, sans-serif" font-size="11" font-weight="700" fill="{ink}" letter-spacing=".5">{text}</text></svg>')

ICONS = {}  # name -> (group, label, replaces, body, note)
def add(group, name, label, replaces, body, note=''):
    ICONS[name] = (group, label, replaces, body, note)

# ---- Nav tabs
add('Nav tabs', 'nav-team', 'Team', '☺', ball())
burst = star(12, 12, 11, 7.6, 10)
add('Nav tabs', 'nav-battle', 'Battle', '⚔',
    f'<path d="{burst}" fill="{RED}" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>'
    '<path d="M6.6 9l2 6l2-6M16.6 9.6c-.4-.6-1-.9-1.8-.9c-1 0-1.7.6-1.7 1.4c0 1.9 3.6 1.1 3.6 3.1c0 .8-.8 1.5-1.9 1.5c-.8 0-1.5-.3-1.9-.9" fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>',
    'A VS burst: reads as a Pokemon battle, not a sword fight')
add('Nav tabs', 'nav-calendar', 'Calendar', '▦',
    '<rect x="3.5" y="5" width="17" height="15.5" rx="2" ' + S + '/><path d="M3.5 9.5h17M8 3v4M16 3v4" ' + S + '/>'
    '<circle cx="12" cy="15" r="3.3" ' + S + '/><path d="M12 11.7a3.3 3.3 0 0 1 0 6.6z" fill="currentColor"/>',
    'A calendar with a day-and-night disc, like the Pokégear clock')
add('Nav tabs', 'nav-world', 'World', '⌖',
    '<path d="M3 6.5l6-2.5l6 2.5l6-2.5v13.5l-6 2.5l-6-2.5l-6 2.5z" ' + S + '/><path d="M9 4v13.5M15 6.5V20" ' + S + ' opacity=".55"/>'
    f'<path d="M12 6.8a3.1 3.1 0 0 0-3.1 3.1c0 2.4 3.1 5.6 3.1 5.6s3.1-3.2 3.1-5.6a3.1 3.1 0 0 0-3.1-3.1z" fill="{RED}" stroke="currentColor" stroke-width="1.5"/><circle cx="12" cy="9.9" r="1.1" fill="#fff"/>',
    'The Town Map, with a pin')
add('Nav tabs', 'nav-campaigns', 'Campaigns', '◫',
    '<rect x="2.5" y="5" width="19" height="14" rx="2" ' + S + '/>'
    f'<path d="M2.5 9V7a2 2 0 0 1 2-2h15a2 2 0 0 1 2 2v2z" fill="{RED}"/>'
    '<rect x="2.5" y="5" width="19" height="14" rx="2" ' + S + '/>'
    '<circle cx="8" cy="12.3" r="1.8" ' + S + '/><path d="M5 17.2a3 3 0 0 1 6 0" ' + S + '/><path d="M13.5 12h5M13.5 15h3.5" ' + S + '/>',
    'A Trainer Card')

# ---- Header buttons
add('Header buttons', 'hdr-dice', 'Dice', '⚄',
    '<path d="M12 2.5l8.5 5v9.5l-8.5 5l-8.5-5V7.5z" ' + S + '/><path d="M12 7l4.5 8h-9z" ' + S + '/>'
    '<path d="M12 2.5V7M3.5 7.5L12 7M20.5 7.5L12 7M3.5 7.5l4 7.5M20.5 7.5l-4 7.5M3.5 17l4-2M20.5 17l-4-2M12 21.5L7.5 15M12 21.5l4.5-6.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" opacity=".7"/>',
    'A d20: the game uses d4 to d20')
add('Header buttons', 'hdr-oracle', 'Oracle', '◎',
    '<path d="M5.5 9.5a6.5 6.5 0 1 1 10.4 5.2c-1.9 1.3-3.9 2.2-3.9 4.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>'
    '<ellipse cx="12" cy="9.5" rx="3.6" ry="2.8" fill="#fff" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="9.5" r="1.5" fill="currentColor"/>'
    '<circle cx="12" cy="22" r="1.4" fill="currentColor"/>',
    'An Unown ? with its eye')
add('Header buttons', 'hdr-rules', 'Rules', '❖',
    f'<rect x="4.5" y="2.5" width="15" height="19" rx="2.5" fill="{RED}" stroke="currentColor" stroke-width="2"/>'
    f'<circle cx="9" cy="7.2" r="2.2" fill="{BLUE}" stroke="#fff" stroke-width="1.3"/>'
    '<rect x="7.5" y="12" width="9" height="6" rx="1.2" fill="#fff"/>',
    'A Pokédex: the screen is dex, move and ability lookup')
add('Header buttons', 'hdr-chat', 'Chat (phone button)', '✉',
    '<path d="M4 5.5h16v10H10l-4.5 4v-4H4z" ' + S + '/><path d="M8 9.5h8M8 12.5h5" ' + S + '/>',
    'The speech bubble the header already uses, so both chat buttons match')
add('Header buttons', 'save-ok', 'Save light: saved', 'green dot', ball(button='#3ccf5a'), 'The Poké Ball centre button lights up')
add('Header buttons', 'save-busy', 'Save light: saving / offline', 'red dot', ball(button='#ff3b3b'))

# ---- Battle
add('Battle', 'bt-priority', 'Priority Phase', '⚡',
    f'<path d="M5 20C4 13 6 7.5 10 4C8.6 9 8.2 14 8.6 20zM10.2 20c-.4-6.6 1.5-12 5.5-15.6c-1.4 5-1.9 10.2-1.6 15.6zM15.4 20c0-5.6 1.7-10 5.1-13.2c-1.2 4.6-1.6 8.8-1.4 13.2z" fill="{GOLD}" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>'
    '<path d="M3.5 20.5h17" ' + S + '/>',
    'The Quick Claw')
add('Battle', 'bt-turn', 'Turn Order', '📣',
    '<g transform="translate(0 -2.5)">' f'<path d="M4.5 14.5a7.5 7.2 0 0 1 15 0z" fill="{RED}" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>'
    '<path d="M4.5 14.5h15l2.5 2.6H4.5z" fill="#fff" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>'
    '<path d="M9.6 14.5a2.4 2.4 0 0 1 4.8 0" fill="#fff" stroke="currentColor" stroke-width="1.5"/></g>',
    'A trainer cap')
add('Battle', 'bt-tera', 'Terastallized', '💎',
    '<path d="M7 4h10l4 5l-9 12L3 9z" fill="#74cdd2" fill-opacity=".55" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>'
    '<path d="M3 9h18M9 4L7.5 9L12 21l4.5-12L15 4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>',
    'The Tera jewel; the app would fill it in the Tera Type\'s colour')
add('Battle', 'bt-shiny', 'Shiny', '✦ / ✨',
    f'<path d="M10 2.5l1.8 5.7l5.7 1.8l-5.7 1.8L10 17.5l-1.8-5.7L2.5 10l5.7-1.8z" fill="{GOLD}" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>'
    f'<path d="M18 12.5l.9 2.6l2.6.9l-2.6.9l-.9 2.6l-.9-2.6l-2.6-.9l2.6-.9z" fill="{GOLD}" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>',
    'One gold sparkle everywhere, instead of ✦ on Team and ✨ elsewhere')
add('Battle', 'bt-friendship', 'Friendship', '♡',
    f'<path d="M12 3.5v1.5" {S}/><path d="M6 17v-6a6 6 0 0 1 12 0v6l1.5 2h-15z" fill="{GOLD}" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>'
    '<path d="M10.4 21a1.7 1.7 0 0 0 3.2 0" ' + S + '/>'
    f'<path d="M12 15.2s-2.6-1.5-2.6-3.3a1.35 1.35 0 0 1 2.6-.6a1.35 1.35 0 0 1 2.6.6c0 1.8-2.6 3.3-2.6 3.3z" fill="{RED}"/>',
    'A Soothe Bell with a heart')
for k, lbl in [('electric', 'Electric Terrain'), ('grassy', 'Grassy Terrain'), ('misty', 'Misty Terrain'), ('psychic', 'Psychic Terrain')]:
    add('Battle', f'terrain-{k}', lbl, {'electric': '⚡', 'grassy': '🌿', 'misty': '🌸', 'psychic': '🔮'}[k], terrain(k),
        'The gym badge symbol over the ground' if k == 'electric' else '')

# ---- Team and elsewhere
add('Team and elsewhere', 'tm-box', 'To the box', 'a cube',
    '<path d="M2.5 5.5h19v3.5h-19z" ' + S + '/><path d="M4 9v10a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19V9" ' + S + '/>'
    + ball(cx=12, cy=14.6, r=3.4).replace('stroke-width="2"', 'stroke-width="1.5"'),
    'A PC box with a Poké Ball on it')
add('Team and elsewhere', 'tm-team', 'To the team', 'a cube', ball(), 'The Poké Ball')
add('Team and elsewhere', 'tm-rest', 'Rest an hour', '⌛',
    '<path d="M3 11l9-7l9 7v9.5H3z" ' + S + '/>'
    f'<path d="M12 11v7.5M8.3 14.7h7.4" stroke="{RED}" stroke-width="2.8" stroke-linecap="round"/>',
    'A Pokemon Center')
add('Team and elsewhere', 'tm-ration', 'Rations (daily digest)', '🍖',
    f'<circle cx="12" cy="14" r="6.5" fill="#2563b8" stroke="currentColor" stroke-width="2"/>'
    f'<path d="M12 7.5c-1-2.5-3.5-3.5-6-3c1 2.5 3.5 3.5 6 3zM12 7.5c1-2.5 3.5-3.5 6-3c-1 2.5-3.5 3.5-6 3z" fill="{GREEN}" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>'
    '<path d="M8.8 12.6a3.6 3.6 0 0 1 2.2-2.3" stroke="#fff" stroke-width="1.5" stroke-linecap="round" fill="none"/>',
    'An Oran Berry')
add('Team and elsewhere', 'tm-trade', 'Trades', '⇄ / ↔',
    ball(cx=6.5, cy=8, r=3.7).replace('stroke-width="2"', 'stroke-width="1.5"')
    + ball(cx=17.5, cy=16, r=3.7).replace('stroke-width="2"', 'stroke-width="1.5"')
    + '<path d="M12 6.5h8l-2.3-2.3M12 17.5H4l2.3 2.3" ' + S + '/>',
    'Two Poké Balls swapping, as in the games\' trade screen')
add('Team and elsewhere', 'tm-rare', 'Ultra Rare / Pseudo-legendary', '★',
    ball(top=PURPLE, extra=f'<circle cx="7.6" cy="7.6" r="1.5" fill="#e47aa9"/><circle cx="16.4" cy="7.6" r="1.5" fill="#e47aa9"/>'
         '<path d="M10 9.4V6.3l2 1.8l2-1.8v3.1" fill="none" stroke="#fff" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>'),
    'A Master Ball')

# ---- App icon
APP = (f'<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 64 64" role="img" aria-label="Tasmere Companion">'
       f'<rect width="64" height="64" rx="14" fill="{RED}"/>'
       f'<path d="M10 32a22 22 0 0 1 44 0z" fill="#e8394f"/><path d="M10 32a22 22 0 0 0 44 0z" fill="#fff"/>'
       f'<circle cx="32" cy="32" r="22" fill="none" stroke="{DARK}" stroke-width="4"/>'
       f'<path d="M10 32h14.5M39.5 32H54" stroke="{DARK}" stroke-width="4"/>'
       f'<circle cx="32" cy="32" r="7" fill="#fff" stroke="{DARK}" stroke-width="4"/><circle cx="32" cy="32" r="2.6" fill="none" stroke="#c9cec6" stroke-width="1.5"/>'
       f'<path d="M17 20a17 17 0 0 1 9-6" stroke="#fff" stroke-opacity=".55" stroke-width="3" stroke-linecap="round" fill="none"/></svg>')

TAGS = {'status-psn': ('PSN', '#8b3fa8', '#fff'), 'status-tox': ('TOX', '#5c1f78', '#fff'), 'status-brn': ('BRN', '#c2410c', '#fff'),
        'status-par': ('PAR', '#f2c418', DARK), 'status-slp': ('SLP', '#6b6b5a', '#fff'), 'status-frz': ('FRZ', '#74cdd2', DARK),
        'status-cnf': ('CNF', '#c8336b', '#fff')}

def svg(name, body, label):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" role="img" aria-label="{html.escape(label)}">{body}</svg>')

files = {}
for name, (group, label, rep, body, note) in ICONS.items():
    files[name] = svg(name, body, label)
files['app-icon'] = APP
for n, t in TAGS.items():
    files[n] = tag(*t)
for n, s in files.items():
    with open(os.path.join(OUT, n + '.svg'), 'w', encoding='utf8') as f:
        f.write(s + '\n')

# ---- gallery fragment (used for the chat widget and for preview.html)
def sized(s, px):
    return s.replace('width="24" height="24"', f'width="{px}" height="{px}"', 1)
groups = {}
for name, (group, label, rep, body, note) in ICONS.items():
    groups.setdefault(group, []).append((name, label, rep, note))
cards = []
for g, items in groups.items():
    cards.append(f'<h3 style="margin:1.4rem 0 .6rem">{g}</h3><div class="grid">')
    for name, label, rep, note in items:
        cards.append(f'<div class="card"><div class="ic">{sized(files[name], 40)}{sized(files[name], 20)}</div>'
                     f'<div class="nm">{html.escape(label)}</div><div class="was">was {html.escape(rep)}</div>'
                     + (f'<div class="note">{html.escape(note)}</div>' if note else '') + '</div>')
    cards.append('</div>')
cards.append('<h3 style="margin:1.4rem 0 .6rem">Status tags and app icon</h3><div class="grid">')
cards.append('<div class="card wide"><div class="ic" style="flex-wrap:wrap;gap:6px">' + ''.join(files[n] for n in TAGS) + '</div>'
             '<div class="nm">Status condition tags</div><div class="was">was words only</div><div class="note">Game-style tags in each condition\'s colour</div></div>')
cards.append('<div class="card"><div class="ic">' + APP.replace('width="512" height="512"', 'width="64" height="64"') + APP.replace('width="512" height="512"', 'width="24" height="24"') + '</div>'
             '<div class="nm">App icon</div><div class="was">was none</div><div class="note">Browser tab and phone home screen</div></div>')
cards.append('<div class="card"><div class="ic" style="font-size:20px;font-weight:600"><span style="color:#d2374a">▲</span><span style="color:#3a78d0">▼</span>'
             '<span style="color:#3a78d0">♂</span><span style="color:#d2374a">♀</span></div><div class="nm">Nature arrows and gender</div><div class="was">was uncoloured</div><div class="note">Same symbols, coloured as in the games</div></div>')
cards.append('</div>')
FRAG = ''.join(cards)
STYLE = ('.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}'
         '.card{border:0.5px solid var(--border);border-radius:12px;padding:.8rem;background:var(--surface-2)}.card.wide{grid-column:span 2}'
         '.ic{display:flex;align-items:center;gap:12px;min-height:64px;color:var(--text-primary)}'
         '.nm{font-size:14px;font-weight:500;margin-top:6px}.was{font-size:12px;color:var(--text-secondary)}.note{font-size:12px;color:var(--text-secondary);margin-top:4px;line-height:1.4}')
with open(os.path.join(OUT, 'preview.html'), 'w', encoding='utf8') as f:
    f.write('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Icon suggestions</title><style>'
            ':root{--border:#0002;--surface-2:#fff;--text-primary:#1a1d22;--text-secondary:#5e646c}'
            'body{font-family:Inter,Arial,sans-serif;max-width:900px;margin:2rem auto;padding:0 1rem;background:#f4f5f2;color:#1a1d22}'
            'body.dark{--border:#fff2;--surface-2:#23262d;--text-primary:#eef0ea;--text-secondary:#a8aeb5;background:#16181c}'
            + STYLE + '</style></head><body><h1>Icon suggestions</h1><p><button onclick="document.body.classList.toggle(\'dark\')">Light / dark</button></p>' + FRAG + '</body></html>\n')
# ---- the module the screens use: each icon's drawing, for pkIcon(name) in icons.js
mod = {n: b for n, (g, l, r, b, note) in ICONS.items()}
mod['save'] = ball(button='#fff').replace('r="3.04" fill="#fff"', 'r="3.04" class="pk-light" fill="#3ccf5a"')
with open(os.path.join(APPDIR, 'js', 'pk-icons.js'), 'w', encoding='utf8') as f:
    f.write('// Made by tools/make_icons.py from its drawings: edit those and run it again, not this file.\n'
            '// Each icon is the inside of a 24 x 24 SVG. Lines are drawn in the text colour (currentColor).\n'
            'export const PK_ICONS = ' + json.dumps(mod, ensure_ascii=False, indent=0) + ';\n')
print(len(files), 'svg files, and js/pk-icons.js')

# ---- the phone home-screen icon as a PNG (iPhones don't take an SVG one): the app icon, drawn again
try:
    from PIL import Image, ImageDraw
    k = 16; N = 64 * k                       # drawn big, then shrunk, for smooth edges
    im = Image.new('RGBA', (N, N), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    S_ = lambda v: int(v * k)
    d.rounded_rectangle([0, 0, N - 1, N - 1], radius=S_(14), fill=RED)
    box = [S_(10), S_(10), S_(54), S_(54)]
    d.pieslice(box, 180, 360, fill='#e8394f'); d.pieslice(box, 0, 180, fill='#ffffff')
    d.ellipse(box, outline=DARK, width=S_(4))
    d.rectangle([S_(10), S_(30), S_(54), S_(34)], fill=DARK)
    d.ellipse([S_(23), S_(23), S_(41), S_(41)], fill=DARK); d.ellipse([S_(27), S_(27), S_(37), S_(37)], fill='#ffffff')
    for px in (180, 192, 512):
        im.resize((px, px), Image.LANCZOS).save(os.path.join(OUT, f'app-icon-{px}.png'))
    print('and the PNG app icons')
except ImportError:
    print('PIL is not installed: the PNG app icons were not remade')
