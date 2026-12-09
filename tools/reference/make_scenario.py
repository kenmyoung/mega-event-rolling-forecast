"""Build a synthetic scenario workbook from a reference workbook (v3 layout).

The baseline workbook has no supplier rates, recipes, mixes or quantities, so
it never exercises the rate-card path. This script writes those inputs into a
copy, using codes and line IDs that exist in the source, so the parity tests
cover every calculation path. The values are synthetic.

Usage:
    python3 -I tools/reference/make_scenario.py <source.xlsx> <out.xlsx> [--preview]

Then recalculate (tools/reference/recalc.py) and extract (extract.py).
"""
import sys
import warnings

import openpyxl

warnings.filterwarnings("ignore")


def first_codes(ws, pred, n):
    out = []
    for r in range(5, 1005):
        code = ws[f"A{r}"].value
        if code and pred(ws, r):
            out.append((r, code))
            if len(out) == n:
                break
    return out


def put(ws, row, values):
    for col, v in values.items():
        ws[f"{col}{row}"] = v


def main(src, dst, preview):
    wb = openpyxl.load_workbook(src)
    cat = wb["Item Catalog"]
    m2 = first_codes(cat, lambda w, r: w[f"D{r}"].value == "m²", 6)
    each = first_codes(cat, lambda w, r: w[f"D{r}"].value == "each" and w[f"B{r}"].value == "Print", 2)
    labor = first_codes(cat, lambda w, r: w[f"B{r}"].value == "Labor", 4)
    mday = first_codes(cat, lambda w, r: w[f"D{r}"].value == "machine-day", 2)
    eq_each = first_codes(cat, lambda w, r: w[f"B{r}"].value == "Machinery" and w[f"D{r}"].value == "each", 1)

    # Two cost-side components for a recipe, appended to the catalog.
    last = max(r for r in range(5, 1005) if cat[f"A{r}"].value)
    comp_rows = [last + 1, last + 2]
    for row, code, unit in ((comp_rows[0], "CMP-SUB-001", "m²"), (comp_rows[1], "CMP-INK-001", "m²")):
        put(cat, row, {"A": code, "B": "Print", "C": f"Synthetic component {code}", "D": unit, "E": "Cost"})
    # Minimum hire on one machine-day item.
    cat[f"F{mday[0][0]}"] = 5

    # Supplier rates: signed, quoted, a 60/40 split, an expired row, components.
    sup = wb["Supplier Rate Cards"]
    s_rows = [
        ("Supplier A", m2[0][1], "Signed", 41.5, 1.0),
        ("Supplier A", m2[1][1], "Signed", 50.0, 0.6),
        ("Supplier B", m2[1][1], "Quoted", 55.0, 0.4),
        ("Supplier C", m2[1][1], "Expired", 30.0, 0.5),
        ("Supplier B", m2[2][1], "Quoted", 61.25, 1.0),
        ("Crew Co", labor[0][1], "Signed", 610.0, 1.0),
        ("Crew Co", labor[1][1], "Quoted", 700.0, 1.0),
        ("Plant Hire", mday[0][1], "Signed", 380.0, 1.0),
        ("Supplier A", "CMP-SUB-001", "Signed", 22.0, 1.0),
        ("Supplier D", "CMP-INK-001", "Quoted", 6.4, 1.0),
    ]
    for i, (s, code, status, rate, share) in enumerate(s_rows):
        put(sup, 5 + i, {"A": s, "B": code, "C": status, "D": rate, "E": share})

    # Recipe for one sell item: substrate × 1.08 waste + ink × 1.0.
    rec = wb["Item Recipes"]
    put(rec, 5, {"A": 1, "B": m2[3][1], "C": "CMP-SUB-001", "D": 1.08})
    put(rec, 6, {"A": 2, "B": m2[3][1], "C": "CMP-INK-001", "D": 1.0})

    # Mix profile 50 / 30 / 20.
    mix = wb["Mix Profiles"]
    put(mix, 5, {"K": "MIX-STD", "L": "Standard print mix (synthetic)", "M": "m²"})
    for i, (code, share) in enumerate(((m2[0][1], 0.5), (m2[1][1], 0.3), (m2[4][1], 0.2))):
        put(mix, 5 + i, {"A": "MIX-STD", "B": code, "C": share})

    # Client rates: two items Agreed, one internal draft (Proposed), one with a Proposed new version.
    crc = wb["Client Rate Card"]
    for r in range(5, 1205):
        if crc[f"B{r}"].value == m2[0][1]:
            crc[f"E{r}"] = "Agreed"
        if crc[f"B{r}"].value == labor[0][1]:
            crc[f"E{r}"] = "Agreed"
        if crc[f"B{r}"].value == m2[4][1]:
            crc[f"E{r}"] = "Proposed"
    free = max(r for r in range(5, 1205) if crc[f"B{r}"].value) + 1
    put(crc, free, {"B": m2[1][1], "C": 2, "D": "Proposed", "E": "Submitted", "F": 99.5})

    # Quantities across tiers, including a mix row, a non-billable labor row and bad rows.
    pq = wb["Print Quantities"]
    p_rows = [
        ("L-001", m2[0][1], 1200, "Design estimate"),
        ("L-001", m2[1][1], 800, "Allowance"),
        ("L-001", m2[3][1], 450, "Approved"),
        ("L-002", "MIX-STD", 2500, "Allowance"),
        ("L-002", each[0][1], 40, "Actual"),
        ("L-004", m2[2][1], 600, "Design estimate"),
        ("L-004", "NOT-A-CODE", 10, "Allowance"),
        ("L-999", m2[0][1], 5, "Allowance"),
        ("L-007", m2[4][1], 300, ""),
    ]
    for i, (line, code, q, tier) in enumerate(p_rows):
        put(pq, 5 + i, {"A": i + 1, "B": line, "C": code, "F": q, "G": tier})

    lp = wb["Labor Plan"]
    l_rows = [
        ("L-003", "Install", labor[0][1], 6, 14, "Y", 0, "Design estimate"),
        ("L-003", "Install", labor[1][1], 2, 14, "Y", 0.25, "Allowance"),
        ("L-003", "Derig", labor[2][1], 4, 3, "N", 0, "Approved"),
        ("L-008", "Maintenance", labor[3][1], 1, 20, "Y", 0, "Actual"),
    ]
    for i, (line, phase, code, crew, days, bill, up, tier) in enumerate(l_rows):
        put(lp, 5 + i, {"A": i + 1, "B": line, "C": phase, "D": code, "F": crew, "G": days, "I": bill, "J": up, "K": tier})

    ep = wb["Equipment Plan"]
    e_rows = [
        ("L-003", mday[0][1], 2, 3, "Design estimate"),
        ("L-003", mday[1][1], 1, 10, "Allowance"),
        ("L-009", eq_each[0][1], 3, 0, "Approved"),
    ]
    for i, (line, code, units, days, tier) in enumerate(e_rows):
        put(ep, 5 + i, {"A": i + 1, "B": line, "C": code, "F": units, "G": days, "J": tier})

    # An open PO already invoiced above its amount.
    po = wb["POs & Actuals"]
    free = max(r for r in range(5, 501) if po[f"A{r}"].value) + 1
    put(po, free, {"A": "PO-9001", "B": "Supplier A", "C": "L-003", "E": "Open", "F": 20000, "G": 30000, "H": 23500})

    if preview:
        dn = wb.defined_names["AssumptionSet"]
        sheet, ref = next(iter(dn.destinations))
        wb[sheet][ref.replace("$", "")] = "Active + Proposed"

    wb.save(dst)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], "--preview" in sys.argv[3:])
