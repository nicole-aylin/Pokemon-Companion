"""Convert the campaign's Markdown rules tables into the rules data file the web app imports.

    python app/tools/build_data.py          (from the PokemonTTRPG folder, or anywhere)

Reads every table in Rules/Data/*.md and writes App-Import/rules-data.json. Rules files are the
source of truth: this script never edits them.

The rules data is NOT published with the app: the website carries no rules tables, not even the
names. The campaign owner loads this file into each campaign (on setup, or from the campaign
card), where only the campaign's members can read it. So the file is written outside app/.
Sections whose heading says "GM-only" are left out, because every member can read the data.

The file looks like:
    { "app": "tasmere-companion", "kind": "rules-data", "built": "2026-12-29",
      "files": [ { "file": "moves", "kind": "move", "title": "Moves", "source": ..., "rows": 863 } ],
      "parts": [ { "id": "moves-1", "file": "moves", "part": 1, "parts": 1, "kind": "move",
                   "title": "Moves", "source": "Rules/Data/Moves.md",
                   "tables": [ { "section": "Moves", "columns": [...], "rows": [ {col: value} ] } ] } ] }
Each part is one database record, so a big file is split into parts under PART_BYTES.

The script stops with a clear message (and writes nothing) if a table row is broken, such as a
row with a different number of cells from its header.
"""
from __future__ import annotations

import json
import re
import sys
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP = HERE.parent
ROOT = APP.parent                      # the PokemonTTRPG folder
SRC = ROOT / "Rules" / "Data"
OUT = ROOT / "App-Import" / "rules-data.json"
PART_BYTES = 700_000   # a Firestore record holds at most 1 MiB; this leaves room

# Files to build, with a short "kind" the app uses to label and filter lookup results.
FILES = {
    "Abilities.md": "ability",
    "Apps.md": "app",
    "Archetypes.md": "archetype",
    "Items-Economy.md": "item-standard",
    "Items-Tasmere.md": "item-tasmere",
    "Moves.md": "move",
    "Pokedex.md": "pokemon-standard",
    "Pokedex-Definitions.md": "definition",
    "TM-Dex.md": "pokemon-tasmere",
}
SKIP_SECTION = re.compile(r"GM[- ]only", re.I)


class TableError(Exception):
    pass


def split_row(line: str) -> list[str]:
    """Split a Markdown table row into cells. Pipes inside `code` or escaped as \\| are kept."""
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|") and not s.endswith("\\|"):
        s = s[:-1]
    cells, cur, in_code, i = [], [], False, 0
    while i < len(s):
        ch = s[i]
        if ch == "\\" and i + 1 < len(s) and s[i + 1] == "|":
            cur.append("|"); i += 2; continue
        if ch == "`":
            in_code = not in_code
        if ch == "|" and not in_code:
            cells.append("".join(cur).strip()); cur = []
        else:
            cur.append(ch)
        i += 1
    cells.append("".join(cur).strip())
    return cells


def is_divider(cells: list[str]) -> bool:
    return bool(cells) and all(re.fullmatch(r":?-{2,}:?", c.replace(" ", "")) for c in cells)


def clean(text: str) -> str:
    """Light clean-up: <br> to a newline, and unescape pipes. Markdown emphasis is kept."""
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
    return text.strip()


def parse_file(path: Path) -> dict:
    lines = path.read_text(encoding="utf-8").splitlines()
    title = path.stem
    section = None
    tables = []
    i = 0
    while i < len(lines):
        line = lines[i]
        m = re.match(r"^(#{1,6})\s+(.*)", line)
        if m:
            if m.group(1) == "#":
                title = m.group(2).strip()
            section = m.group(2).strip()
            i += 1
            continue
        if line.lstrip().startswith("|") and i + 1 < len(lines) and lines[i + 1].lstrip().startswith("|"):
            header = split_row(line)
            if not is_divider(split_row(lines[i + 1])):
                i += 1
                continue
            start = i + 1  # 1-based line of the header is i+1
            i += 2
            rows = []
            while i < len(lines) and lines[i].lstrip().startswith("|"):
                cells = split_row(lines[i])
                if len(cells) != len(header):
                    raise TableError(
                        f"{path.relative_to(ROOT)} line {i + 1}: {len(cells)} cells, but the table "
                        f"header (line {start}) has {len(header)} columns.\n  Row: {lines[i][:160]}")
                rows.append({h: clean(c) for h, c in zip(header, cells)})
                i += 1
            sec = section or title
            if SKIP_SECTION.search(sec):
                continue
            tables.append({"section": sec, "columns": header, "rows": rows})
            continue
        i += 1
    return {"source": str(path.relative_to(ROOT)).replace("\\", "/"), "title": title, "tables": tables}


def check(name: str, data: dict) -> list[str]:
    """Checks beyond the table shape. Returns a list of problems."""
    problems = []
    for t in data["tables"]:
        first = t["columns"][0]
        for n, row in enumerate(t["rows"], 1):
            if not row[first]:
                problems.append(f"{data['source']} [{t['section']}] row {n}: the first column ({first}) is empty.")
    if name == "TM-Dex.md":
        seen = {}
        for t in data["tables"]:
            for row in t["rows"]:
                key = row[t["columns"][0]].lower()
                if key in seen:
                    problems.append(f"{data['source']}: '{row[t['columns'][0]]}' is listed twice.")
                seen[key] = True
    return problems


def main() -> int:
    built, problems = {}, []
    for name in FILES:
        path = SRC / name
        if not path.exists():
            problems.append(f"Missing file: {path.relative_to(ROOT)}")
            continue
        try:
            data = parse_file(path)
        except TableError as e:
            problems.append(str(e))
            continue
        problems += check(name, data)
        built[name] = data
    if problems:
        print("Nothing was written. Fix these first:\n")
        for p in problems:
            print(" -", p)
        return 1

    OUT.parent.mkdir(exist_ok=True)
    built_on = date.today().isoformat()
    files, parts = [], []
    for name, data in built.items():
        kind, stem = FILES[name], Path(name).stem.lower()
        rows = sum(len(t["rows"]) for t in data["tables"])
        meta = {"file": stem, "kind": kind, "title": data["title"], "source": data["source"]}
        # split into parts by size, a table's rows at a time
        mine, cur, size = [], [], 0
        for t in data["tables"]:
            chunk = []
            for row in t["rows"]:
                n = len(json.dumps(row, ensure_ascii=False).encode("utf-8"))
                if size + n > PART_BYTES and (chunk or cur):
                    if chunk:
                        cur.append({**t, "rows": chunk})
                    mine.append(cur)
                    cur, chunk, size = [], [], 0
                chunk.append(row)
                size += n
            if chunk:
                cur.append({**t, "rows": chunk})
        if cur:
            mine.append(cur)
        for i, tables in enumerate(mine, 1):
            parts.append({"id": f"{stem}-{i}", **meta, "part": i, "parts": len(mine), "tables": tables})
        files.append({**meta, "rows": rows, "parts": len(mine)})
        print(f"  {stem:24} {rows:5} rows in {len(mine)} part{'s' if len(mine) > 1 else ''}  ({data['source']})")
    out = {"app": "tasmere-companion", "kind": "rules-data", "version": 1, "built": built_on,
           "files": files, "parts": parts}
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"\nBuilt {OUT.relative_to(ROOT)} on {built_on}: {len(files)} files in {len(parts)} parts.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
