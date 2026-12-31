"""Markdown table and text helpers shared by the build tools, so they all read tables alike."""
import re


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


def cells(line: str) -> list[str]:
    """A table row's cells (split_row, so escaped and code pipes stay in their cell)."""
    return split_row(line)


def plain(s: str) -> str:
    """Strips Markdown bold, italics and code marks, and trims."""
    s = re.sub(r'\*\*(.+?)\*\*', r'\1', s)
    s = re.sub(r'(?<!\*)\*(?!\s)(.+?)\*', r'\1', s)
    return s.replace('`', '').strip()


def slug(s: str) -> str:
    """A place's key, from its name (the region import and the map both use it)."""
    s = re.sub(r'[*_`]', '', s).lower().replace('’', "'")
    return re.sub(r'[^a-z0-9]+', '-', s).strip('-')


def table_at(lines: list[str], start: int) -> tuple[list[str], list[list[str]]]:
    """The header and rows (as cell lists) of the first Markdown table at or after line index start."""
    i = start
    while i < len(lines) and not lines[i].startswith('|'):
        i += 1
    header = cells(lines[i])
    rows = []
    i += 2
    while i < len(lines) and lines[i].startswith('|'):
        rows.append(cells(lines[i]))
        i += 1
    return header, rows
