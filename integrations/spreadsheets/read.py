"""Reads .xlsx, .xls or .csv and prints JSON: every sheet, its columns and its rows as text.

Finds the header row by itself, because college spreadsheets often start with a title.
Everything is read as text so PRNs keep their leading zeros.
"""
import json
import sys

import pandas as pd

MAX_ROWS = 20000
HINTS = ("prn", "roll", "regist", "regno", "reg no", "enrol", "name", "email", "mail", "section", "marks", "student")


def clean(v):
    if v is None or (isinstance(v, float) and pd.isna(v)):
        return ""
    s = str(v).strip()
    if s in ("nan", "NaT", "<NA>"):
        return ""
    return s[:-2] if s.endswith(".0") and s[:-2].lstrip("-").isdigit() else s


def is_data(cells):
    """A row with an email address or a long number is a person, never the headings."""
    return any("@" in c or (len(c) >= 6 and c.replace("/", "").replace("-", "").isdigit()) for c in cells)


def header_row(rows):
    best, score = 0, -1
    for i, r in enumerate(rows[:15]):
        filled = [c for c in r if c]
        if is_data(filled):
            continue
        hits = sum(any(h in c.lower() for h in HINTS) for c in filled)
        s = hits * 10 + (len(filled) if hits else 0)
        if s > score:
            best, score = i, s
    return best


def sheet(name, df):
    rows = [[clean(c) for c in r] for r in df.itertuples(index=False, name=None)]
    if not any(any(r) for r in rows):
        return None
    h = header_row(rows)
    head, cols = rows[h], []
    for i, c in enumerate(head):
        label = " ".join(c.split()) or f"Column {i + 1}"
        n = 2
        base = label
        while label in cols:
            label = f"{base} ({n})"
            n += 1
        cols.append(label)
    body = [r for r in rows[h + 1:] if any(r)]
    keep = [i for i in range(len(cols)) if head[i] or any(r[i] for r in body)]
    return {"name": name, "columns": [cols[i] for i in keep], "rows": [[r[i] for i in keep] for r in body[:MAX_ROWS]],
            "firstRow": h + 2, "truncated": len(body) > MAX_ROWS}


def main():
    path, ext = sys.argv[1], sys.argv[2]
    opts = {"header": None, "dtype": str, "keep_default_na": False}
    if ext == "csv":
        for enc in ("utf-8-sig", "cp1252"):
            try:
                frames = {"CSV": pd.read_csv(path, encoding=enc, skip_blank_lines=False, engine="python", sep=None, on_bad_lines="error", **opts)}
                break
            except UnicodeDecodeError:
                continue
        else:
            raise ValueError("unknown text encoding")
    else:
        frames = pd.read_excel(path, sheet_name=None, engine="xlrd" if ext == "xls" else "openpyxl", **opts)
    print(json.dumps({"sheets": [s for s in (sheet(str(n), d) for n, d in frames.items()) if s]}, ensure_ascii=False))


try:
    main()
except Exception as e:  # the reason goes to the person who uploaded the file
    print(json.dumps({"error": f"{type(e).__name__}: {e}"[:300]}))
    sys.exit(2)
