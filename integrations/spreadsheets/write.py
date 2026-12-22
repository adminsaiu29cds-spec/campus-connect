"""Writes a styled .xlsx from JSON on stdin: {title, columns, rows}. Bytes go to stdout."""
import io
import json
import sys

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

d = json.load(sys.stdin)
wb = Workbook()
ws = wb.active
ws.title = "".join(c for c in d["title"] if c not in r"[]:*?/\\")[:31] or "Report"
ws.append(d["columns"])
for c in ws[1]:
    c.font = Font(bold=True, color="FFFFFF")
    c.fill = PatternFill("solid", fgColor="6D28D9")
for r in d["rows"]:
    ws.append(r)
    for cell in ws[ws.max_row]:
        if isinstance(cell.value, str):
            cell.data_type = "s"  # text stays text: a name starting with "=" never runs as a formula
for i, name in enumerate(d["columns"], 1):
    width = max([len(str(name))] + [len(str(r[i - 1] or "")) for r in d["rows"][:300]])
    ws.column_dimensions[get_column_letter(i)].width = min(max(width + 2, 10), 48)
ws.freeze_panes = "A2"
ws.auto_filter.ref = ws.dimensions
out = io.BytesIO()
wb.save(out)
sys.stdout.buffer.write(out.getvalue())
