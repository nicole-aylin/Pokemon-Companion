"""Convert the campaign's Markdown rules tables into the rules data file the web app imports.

    python app/tools/build_data.py          (from the PokemonTTRPG folder, or anywhere)

Reads every table in Rules/Data/*.md, plus the RPG Sage roll tables in RPG-Sage-Macros/Encounters.md
and Item-Tables.md (the encounter and loot generators), and writes App-Import/rules-data.json. Rules files are the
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

from mdtable import split_row, is_divider  # noqa: F401  (also used by the tests through this module)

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

# RPG Sage roll tables (the encounter generator and loot, features 7 and 19). Each list macro,
# such as  dice="[1-5 A local common pokemon\n6-7 ...]", becomes one table with the columns
# Result, Roll and Table, so the lookup screen finds a result by its name. Macros that are a
# formula rather than a list (encounterCheck, swarm, PokemonGeneration...) are left out: the app
# does those itself.
SAGE = ROOT / "RPG-Sage-Macros"
SAGE_FILES = ["Encounters.md", "Item-Tables.md"]
SAGE_STEM, SAGE_KIND = "sage-tables", "table"

# The rule chapters (Rules/01-....md to Rules/14-....md), so the app's Rules panel can show a
# section and the screens can link to it instead of repeating the rule. Each ## and ### heading
# becomes one row: Rule (the heading) and Text (the Markdown under it, up to the next heading).
CHAPTERS = ROOT / "Rules"
RULES_STEM, RULES_KIND = "rules-chapters", "rule"
HEADING = re.compile(r"^(#{1,3})\s+(.*?)\s*$")


def parse_chapters(paths: list[Path]) -> dict:
    tables = []
    for path in paths:
        title, rows, cur, body = path.stem, [], None, []

        def close():
            text = "\n".join(body).strip()
            if cur and text and not SKIP_SECTION.search(cur):
                rows.append({"Rule": cur, "Text": text})

        in_code = False
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.lstrip().startswith("```"):
                in_code = not in_code
            m = None if in_code else HEADING.match(line)
            if m and len(m.group(1)) == 1:
                title = clean(m.group(2))
                continue
            if m:
                close()
                cur, body = clean(m.group(2)).replace("🏠", "").strip(), []
                continue
            body.append(line)
        close()
        if rows:
            tables.append({"section": title, "columns": ["Rule", "Text"], "rows": rows})
    return {"title": "Rules", "source": "Rules/01 to Rules/14", "tables": tables}


class TableError(Exception):
    pass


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


MACRO = re.compile(r'sage! macro set name="([^"]+)"[^\n]*?dice="\[(.*?)\]"\s*-y', re.S)
SAGE_ROW = re.compile(r"^(\d+)(?:-(\d+))?\s+(.+)$")


def parse_sage(paths: list[Path]) -> dict:
    """Reads the list macros of RPG Sage files into tables. Raises TableError on a broken table:
    a line that isn't "N text" or "N-M text", or numbers that skip or overlap."""
    tables, sources, names = [], [], {}
    for path in paths:
        rel = str(path.relative_to(ROOT)).replace("\\", "/")
        sources.append(rel)
        text = path.read_text(encoding="utf-8")
        for m in MACRO.finditer(text):
            name, body = m.group(1), m.group(2)
            lines = [ln.strip() for ln in body.split("\n") if ln.strip()]
            # a formula macro: "[xl 1d100 ...]", "[1d4 = 4]", several bracket groups, or `labels`
            if not lines or "][" in body or "`" in body or not SAGE_ROW.match(lines[0]):
                continue
            line_no = text[: m.start()].count("\n") + 1
            if name.lower() in names:
                raise TableError(f"{rel} line {line_no}: the table {name} is also in {names[name.lower()]}.")
            names[name.lower()] = rel
            rows, expect = [], 1
            for ln in lines:
                r = SAGE_ROW.match(ln)
                if not r:
                    raise TableError(f"{rel}, table {name} (line {line_no}): \"{ln[:80]}\" isn't \"N result\" or \"N-M result\".")
                lo, hi = int(r.group(1)), int(r.group(2) or r.group(1))
                if lo != expect or hi < lo:
                    raise TableError(f"{rel}, table {name} (line {line_no}): \"{ln[:80]}\" should start at {expect}.")
                expect = hi + 1
                rows.append({"Result": r.group(3).strip(), "Roll": f"{lo}" if lo == hi else f"{lo}-{hi}", "Table": name})
            tables.append({"section": name, "columns": ["Result", "Roll", "Table"], "rows": rows})
    # every "roll X" must name a table that exists
    for t in tables:
        for row in t["rows"]:
            ref = re.search(r"roll (\w+)\s*$", row["Result"])
            if ref and ref.group(1).lower() not in names:
                raise TableError(f"Table {t['section']}: \"{row['Result']}\" names a table that isn't in {', '.join(sources)}.")
    return {"source": ", ".join(sources), "title": "Roll tables (RPG Sage)", "tables": tables}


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
    missing = [f for f in SAGE_FILES if not (SAGE / f).exists()]
    if missing:
        problems += [f"Missing file: RPG-Sage-Macros/{f}" for f in missing]
    else:
        try:
            built[SAGE_STEM] = parse_sage([SAGE / f for f in SAGE_FILES])
        except TableError as e:
            problems.append(str(e))
    chapters = sorted(p for p in CHAPTERS.glob("[0-9][0-9]-*.md"))
    if chapters:
        built[RULES_STEM] = parse_chapters(chapters)
    else:
        problems.append("No rule chapters found in Rules/")
    if problems:
        print("Nothing was written. Fix these first:\n")
        for p in problems:
            print(" -", p)
        return 1

    OUT.parent.mkdir(exist_ok=True)
    built_on = date.today().isoformat()
    files, parts = [], []
    for name, data in built.items():
        kind, stem = ((SAGE_KIND, SAGE_STEM) if name == SAGE_STEM else (RULES_KIND, RULES_STEM) if name == RULES_STEM
                      else (FILES[name], Path(name).stem.lower()))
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
