"""Makes the app's sprites for every species with art in Art/Pokemon/.

    python app/tools/build_sprites.py          (from the PokemonTTRPG folder, or anywhere)

Needs Pillow (pip install pillow).

Every species in Rules/Data/TM-Dex.md (the Tasmere dex) and Rules/Data/Pokedex.md (the standard
dex) can get one: custom species, canon species and their forms, and Tasmere's regional forms. A
species with no art shows the app's usual type-coloured initial.

For each one it takes its image from Art/Pokemon/ (case, spaces and punctuation ignored):
  - a species: its name, such as Albuff.png or Gyarados.png (or <Species>_Canon, such as
    Corsola_Canon.png)
  - a regional form: <Species>_Regional or <Species>_<FormName>_Regional, such as
    Gyarados_Regional.png, or Chatot_Galah_Regional.png for "Chatot (Regional, Galah Form)"
  - another form: <Species>_<FormName>, such as Oricorio_Baile.png for "Oricorio (Baile Style)"
A form never uses its species' plain image (Gyarados.png is the canon look, not the regional one):
with no image of its own, it shows the initial. A species whose male
and female look different can have <name>_male and <name>_female images instead, or as well: the
app shows the one that matches each Pokemon's gender. For each image it:
  - makes a plain white background transparent, if the image has no transparency of its own
  - trims the empty border, centres it on a square and shrinks it to SIZE pixels
  - saves it as app/assets/sprites/<code>.webp (<code>-m.webp and <code>-f.webp for male and female)
The full-size art in Art/ stays outside the app and is never published.

Sprite files are named by a short code made from the species name (sprites.js has the same
code), so the app's code doesn't list the species by name. The images themselves aren't published
with the site (.gitignore): tools/upload_sprites.py puts them in the private sprite bucket, which
only signed-in players can read.

It also writes js/sprite-index.js, the list of codes with a fingerprint of each image, so the app
knows which species have a sprite without asking for files that aren't there, and a changed
image is fetched again at once. Sprites no longer needed are deleted.

Run it again after adding or changing art. Then run tools/upload_sprites.py, and commit
js/sprite-index.js (never app/assets/sprites/).
"""
from __future__ import annotations

import hashlib
import re
import sys
from pathlib import Path

try:
    from PIL import Image, ImageDraw
except ImportError:
    sys.exit("build_sprites: Pillow isn't installed. Run:  pip install pillow")

HERE = Path(__file__).resolve().parent
APP = HERE.parent
ROOT = APP.parent                                   # the PokemonTTRPG folder
ART = ROOT / "Art" / "Pokemon"
DEX = ROOT / "Rules" / "Data" / "TM-Dex.md"
OFFICIAL = ROOT / "Rules" / "Data" / "Pokedex.md"
OUT = APP / "assets" / "sprites"
INDEX = APP / "js" / "sprite-index.js"
SIZE = 256          # pixels; the largest avatar is about 56px, so this is sharp on any screen
PAD = 0.04          # space left round the trimmed image, as a share of its longer side
EXTS = {".png", ".webp", ".jpg", ".jpeg"}


def dex_names(path: Path) -> list[str]:
    """The first cell of every row of every table in a dex file."""
    names = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.startswith("|") or re.match(r"^\|\s*:?-", line):
            continue
        cell = line.strip().strip("|").split("|")[0].strip()
        if cell and cell != "Pokemon Name":
            names.append(cell)
    return names


def base(name: str) -> str:
    """The species without its form: "Avalugg (Regional)" → "Avalugg"."""
    return re.sub(r"\s*\(.*\)\s*$", "", name).strip()


def key(name: str) -> str:
    """Name with case, spaces and punctuation ignored. sprites.js uses the same rule."""
    return re.sub(r"[^a-z0-9]", "", name.lower())


def code(name: str) -> str:
    """FNV-1a (32-bit) of the key, as 8 hex digits. sprites.js computes the same code."""
    h = 0x811C9DC5
    for b in key(name).encode("utf-8"):
        h = ((h ^ b) * 0x01000193) & 0xFFFFFFFF
    return f"{h:08x}"


def art_keys(name: str) -> list[str]:
    """The art file names (as keys) that can hold a species' image, best first:
    - a regional form: <Species>_Regional, or <Species>_<FormName>_Regional, the form's name
      without "Regional" and "Form": "Gyarados (Regional)" → Gyarados_Regional,
      "Chatot (Regional, Galah Form)" → Chatot_Galah_Regional
    - another form: <Species>_<FormName>, without "Style" or "Form":
      "Oricorio (Pa'u Style)" → Oricorio_Pau
    - anything: the whole name, as written in the TM Dex."""
    keys = []
    form = re.search(r"\((.*)\)", name)
    if form:
        words = key(re.sub(r"\b(regional|form|style)\b", "", form.group(1), flags=re.I))
        regional = re.search(r"\bregional\b", form.group(1), flags=re.I)
        keys.append(key(base(name)) + words + ("regional" if regional else ""))
    keys.append(key(name))
    if not form:
        keys.append(key(name) + "canon")      # Corsola_Canon.png, beside Corsola_Bleached_Regional.png
    return list(dict.fromkeys(keys))


def clear_white(im: Image.Image) -> Image.Image:
    """Make the white background transparent, starting from each corner, so white inside the
    design (eyes, highlights) is kept. Only for images with no transparency of their own."""
    im = im.convert("RGBA")
    if im.getextrema()[3][0] < 255:
        return im                                   # already has transparent pixels
    w, h = im.size
    for xy in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)):
        r, g, b, a = im.getpixel(xy)
        if a and min(r, g, b) >= 235:               # only a near-white corner
            ImageDraw.floodfill(im, xy, (255, 255, 255, 0), thresh=24)
    return im


def sprite(src: Path) -> Image.Image:
    im = clear_white(Image.open(src))
    box = im.getchannel("A").point(lambda a: 255 if a > 8 else 0).getbbox()
    if box:
        im = im.crop(box)
    side = round(max(im.size) * (1 + 2 * PAD))
    square = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    square.paste(im, ((side - im.width) // 2, (side - im.height) // 2))
    return square.resize((SIZE, SIZE), Image.LANCZOS)


def main() -> None:
    # every species in both dexes, Tasmere's first; a name in both is built once
    names = list(dict.fromkeys(dex_names(DEX) + dex_names(OFFICIAL)))
    art = {}
    for p in sorted(ART.iterdir()):
        if p.suffix.lower() in EXTS:
            art.setdefault(key(p.stem), p)

    codes = {}
    for n in names:
        c = code(n)
        if c in codes and codes[c][0] != n:
            sys.exit(f"build_sprites: {n} and {codes[c][0]} have the same code; rename one image.")
        srcs = []
        for k in art_keys(n):
            # the sprite for any gender, then the male and female ones: (file name, art)
            found = [(f, art.get(k + suffix)) for f, suffix in ((c, ""), (f"{c}-m", "male"), (f"{c}-f", "female"))]
            srcs = [(f, src) for f, src in found if src]
            if srcs:
                break
        codes[c] = (n, srcs)
    tm = set(dex_names(DEX))
    missing = sorted(n for n, srcs in codes.values() if not srcs and n in tm)
    used = {src for _, srcs in codes.values() for _, src in srcs}
    unused = sorted(p.name for p in set(art.values()) - used)

    OUT.mkdir(parents=True, exist_ok=True)
    made = {}
    for c, (n, srcs) in sorted(codes.items()):
        for f, src in srcs:
            dest = OUT / f"{f}.webp"
            sprite(src).save(dest, "WEBP", quality=86, method=6)
            made[f] = hashlib.sha1(dest.read_bytes()).hexdigest()[:10]

    for old in OUT.glob("*.webp"):
        if old.stem not in made:
            old.unlink()

    lines = ",\n".join(f"  '{c}': '{v}'" for c, v in sorted(made.items()))
    INDEX.write_text(
        "// Made by tools/build_sprites.py: don't edit. The species with a sprite in\n"
        "// assets/sprites/, by code (see sprites.js), with a fingerprint of each image.\n"
        "// <code>-m and <code>-f are a species' male and female sprites.\n"
        f"export const SPRITES = {{\n{lines}\n}};\n",
        encoding="utf-8", newline="\n")

    kb = sum(p.stat().st_size for p in OUT.glob("*.webp")) // 1024
    have = sum(1 for _, srcs in codes.values() if srcs)
    print(f"build_sprites: {len(made)} sprites for {have} of {len(codes)} species ({kb} KB).")
    if missing:
        print(f"No art in Art/Pokemon/ for {len(missing)} Tasmere dex species: " + ", ".join(missing))
    if unused:
        print(f"{len(unused)} images in Art/Pokemon/ match no species in either dex: " + ", ".join(unused))
    print("Now run  python app/tools/upload_sprites.py  and commit app/js/sprite-index.js "
          "(never app/assets/sprites/).")


if __name__ == "__main__":
    main()
