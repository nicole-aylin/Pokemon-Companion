"""Stamps index.html so browsers fetch new versions of the app's files straight after a push.

    python tools/stamp.py           (from the app folder; the git pre-commit hook runs it)

GitHub Pages tells browsers to keep each file for 10 minutes, and a normal refresh often reuses
cached scripts, so an update could take a while to show. This gives every script and the
stylesheet an address with a fingerprint of its contents (js/days.js?v=1a2b3c4d5e). A file's
fingerprint changes only when the file does, so browsers download just the files that changed.

The scripts import each other by plain paths ('../days.js'). An import map in index.html points
each of those at its stamped address, so the scripts themselves never need editing. The entry
script and the stylesheet are stamped in their own tags.

It also writes the page's Content-Security-Policy, which lets scripts run only from this site and
the few places the app loads them from (Firebase, Google sign-in, Leaflet), plus the import map
itself by its hash. A script slipped into the page some other way (as text saved in a campaign
that a screen failed to escape) won't run. The hash changes with the import map, so the two are
always written together.

Run it again after adding, renaming or removing a script. The hook does this on every commit.
"""
import base64
import hashlib
import json
import re
import sys
from pathlib import Path

APP = Path(__file__).resolve().parent.parent
INDEX = APP / 'index.html'
START, END = '<!-- stamp:start -->', '<!-- stamp:end -->'
# Where scripts may come from, besides this site and the import map (see main):
# Firebase's SDK, Google's sign-in button (and the Firebase pop-up's helper), and Leaflet for the map.
SCRIPT_SOURCES = [
    'https://www.gstatic.com/firebasejs/',
    'https://accounts.google.com/gsi/',
    'https://apis.google.com',
    'https://unpkg.com/leaflet@1.9.4/',
]


def fingerprint(path):
    # line endings are ignored, so a checkout with CRLF gets the same stamp as one with LF
    data = path.read_bytes().replace(b'\r\n', b'\n')
    return hashlib.sha1(data).hexdigest()[:10]


def stamped(rel):
    return f'./{rel}?v={fingerprint(APP / rel)}'


def main():
    scripts = sorted(p.relative_to(APP).as_posix() for p in (APP / 'js').rglob('*.js'))
    imports = {f'./{rel}': stamped(rel) for rel in scripts}
    importmap = json.dumps({'imports': imports}, indent=2).replace('\n', '\n  ')
    inline = f'\n  {importmap}\n  '   # exactly the text between the import map's tags
    digest = base64.b64encode(hashlib.sha256(inline.encode('utf-8')).digest()).decode()
    csp = '; '.join([
        "script-src 'self' " + f"'sha256-{digest}' " + ' '.join(SCRIPT_SOURCES),
        "object-src 'none'",
        "base-uri 'self'",
    ])
    block = (f'{START}\n'
             f'  <meta http-equiv="Content-Security-Policy" content="{csp}">\n'
             f'  <script type="importmap">{inline}</script>\n'
             f'  <link rel="stylesheet" href="{stamped("css/app.css")}">\n'
             f'  <script type="module" src="{stamped("js/app.js")}"></script>\n'
             f'  {END}')

    html = INDEX.read_text(encoding='utf-8')
    if START in html:
        new = re.sub(re.escape(START) + r'.*?' + re.escape(END), lambda _: block, html, flags=re.S)
    else:
        # first run: take out the unstamped stylesheet and entry script, and put the block in <head>
        new = re.sub(r'\s*<link rel="stylesheet" href="css/app\.css[^"]*">', '', html)
        new = re.sub(r'\s*<script type="module" src="js/app\.js[^"]*"></script>', '', new)
        new = new.replace('</head>', f'  {block}\n</head>', 1)
    if new != html:
        INDEX.write_text(new, encoding='utf-8', newline='\n')
        print(f'stamp: index.html updated ({len(scripts)} scripts)')
    else:
        print('stamp: index.html already up to date')


if __name__ == '__main__':
    sys.exit(main())
