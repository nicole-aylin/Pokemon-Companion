"""Puts the sprites in the private sprite bucket, so the published app can show them.

    python app/tools/upload_sprites.py          (from the PokemonTTRPG folder, or anywhere)

Needs the Google Cloud CLI (gcloud), signed in with  gcloud auth login  as the Google account that
owns the Firebase project. The bucket is SPRITE_BUCKET in js/firebase-config.js (SETUP.md → Sprites).

It does two things, and both are safe to repeat:
  1. Sets the bucket's CORS from cors.json, so the browser lets the app read the bucket from
     GitHub Pages and from this PC.
  2. Makes gs://<bucket>/sprites/ match app/assets/sprites/: new and changed sprites go up, and
     sprites deleted here (build_sprites.py deletes the ones no longer needed) are deleted there.

Run it after build_sprites.py, then commit js/sprite-index.js. Players who already have a sprite
keep their copy until its fingerprint in sprite-index.js changes.
"""
from __future__ import annotations

import re
import shutil
import subprocess
import sys
from pathlib import Path

APP = Path(__file__).resolve().parent.parent
SPRITES = APP / 'assets' / 'sprites'
CORS = APP / 'cors.json'


def bucket() -> str:
    text = (APP / 'js' / 'firebase-config.js').read_text(encoding='utf-8')
    m = re.search(r'export const SPRITE_BUCKET\s*=\s*["\']([^"\']*)["\']', text)
    name = (m.group(1) if m else '').strip().removeprefix('gs://').strip('/')
    if not name:
        sys.exit('upload_sprites: SPRITE_BUCKET in js/firebase-config.js is empty. Set it to the bucket\'s name first (SETUP.md → Sprites).')
    return name


def run(gcloud: str, *args: str) -> None:
    print('>', 'gcloud', *args)
    if subprocess.run([gcloud, *args]).returncode:
        sys.exit('upload_sprites: gcloud failed (see above). Nothing after that step was done.')


def main() -> None:
    gcloud = shutil.which('gcloud')
    if not gcloud:
        sys.exit('upload_sprites: the Google Cloud CLI (gcloud) isn\'t installed, or isn\'t on PATH. Install it, run  gcloud auth login, then try again.')
    if not SPRITES.is_dir() or not any(SPRITES.glob('*.webp')):
        sys.exit('upload_sprites: there are no sprites in assets/sprites/. Run tools/build_sprites.py first.')
    name = bucket()
    run(gcloud, 'storage', 'buckets', 'update', f'gs://{name}', f'--cors-file={CORS}')
    run(gcloud, 'storage', 'rsync', str(SPRITES), f'gs://{name}/sprites',
        '--recursive', '--delete-unmatched-destination-objects')
    print(f'Done: {len(list(SPRITES.glob("*.webp")))} sprites in gs://{name}/sprites. Now commit js/sprite-index.js.')


if __name__ == '__main__':
    main()
