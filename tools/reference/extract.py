"""Extract a reference case from a forecast workbook in the v3 layout.

Usage:
    python3 -I tools/reference/extract.py <workbook.xlsx> <out-dir>

Writes two files to <out-dir>:
    input.json     the workbook's inputs, in the engine's ProgramInput shape
    expected.json  the workbook's calculated values (as last saved/recalculated)

The engine's parity tests run the engine on input.json and compare the result
with expected.json. The workbook must have been recalculated before extraction
(Excel saves cached values; for generated scenarios use recalc.sh first).
"""
import json
import sys
import warnings
from datetime import date, datetime

import openpyxl

warnings.filterwarnings("ignore")


def iso(v):
    if isinstance(v, (datetime, date)):
        return v.strftime("%Y-%m-%d")
    return v


def month(v):
    if isinstance(v, (datetime, date)):
        return v.strftime("%Y-%m")
    return None


def num(v):
    if v is None or v == "":
        return 0
    if isinstance(v, bool):
        return int(v)
    if isinstance(v, (int, float)):
        return v
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0


def text(v):
    if v is None:
        return ""
    return str(v)


def rows(ws, first, last, key_col):
    for r in range(first, last + 1):
        if ws[f"{key_col}{r}"].value not in (None, ""):
            yield r


def band_table(ws, first, last):
    out = {}
    for r in range(first, last + 1):
        name = ws[f"C{r}"].value
        if name:
            out[name] = {"low": num(ws[f"E{r}"].value), "high": num(ws[f"F{r}"].value)}
    return out



# The app's names for three workbook terms (docs/CALCULATIONS.md, "Tier names").
# The workbook keeps its own; the cases are written in the app's.
CLIENT_NAMES = {"Proposed": "Draft"}
SUPPLIER_NAMES = {"Fallback": "Estimated"}
LUMP_NAMES = {"Target margin": "Margin assumption"}
QUANTITY_NAMES = {"Design estimate": "Estimate"}
# The app has a quantity tier the workbook does not: Submitted, between
# Estimate and Approved. No workbook row uses it, so it only adds a band to
# the input and a row of zeros to the certainty grids.
SUBMITTED_BAND = {"low": -0.1, "high": 0.1}


def with_submitted(d, value):
    out = {}
    for k, v in d.items():
        if k == "Approved" and "Submitted" not in d:
            out["Submitted"] = value
        out[k] = v
    return out


def app_names(program, expected):
    def keys(d, names):
        return {names.get(k, k): v for k, v in d.items()}

    bands = program["bands"]
    bands["quantity"] = with_submitted(keys(bands["quantity"], QUANTITY_NAMES), dict(SUBMITTED_BAND))
    for rows in ("printRows", "laborRows", "equipmentRows"):
        for r in program.get(rows, []):
            r["tier"] = QUANTITY_NAMES.get(r.get("tier"), r.get("tier"))
    bands["clientRate"] = keys(bands["clientRate"], CLIENT_NAMES)
    bands["supplierRate"] = keys(bands["supplierRate"], SUPPLIER_NAMES)
    bands["lumpSum"] = keys(bands["lumpSum"], LUMP_NAMES)
    for r in program["clientRates"]:
        r["agreement"] = CLIENT_NAMES.get(r.get("agreement"), r.get("agreement"))

    def walk(x):
        if isinstance(x, dict):
            for k, v in x.items():
                if k in ("clientStatus", "clientAgreement"):
                    x[k] = CLIENT_NAMES.get(v, v)
                elif k in ("supplierBasis", "costBasis"):
                    x[k] = SUPPLIER_NAMES.get(v, v)
                elif k == "marginSource":
                    x[k] = LUMP_NAMES.get(v, v)
                elif k == "tier" and isinstance(v, str):
                    x[k] = QUANTITY_NAMES.get(v, v)
                else:
                    walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)

    walk(expected)
    grids = expected["dashboard"]
    for grid, names in (("revenueGrid", CLIENT_NAMES), ("costGrid", SUPPLIER_NAMES)):
        if grid in grids:
            renamed = {QUANTITY_NAMES.get(q, q): keys(row, names) for q, row in grids[grid].items()}
            zero = {k: 0 for k in next(iter(renamed.values()))}
            grids[grid] = with_submitted(renamed, zero)

def main(path, out_dir):
    wf = openpyxl.load_workbook(path)  # formulas / raw inputs
    wv = openpyxl.load_workbook(path, data_only=True)  # cached values

    def name_value(n):
        dn = wf.defined_names[n]
        sheet, ref = next(iter(dn.destinations))
        return wv[sheet][ref.replace("$", "")].value

    ctl = wv["Control"]
    settings = {
        "name": text(name_value("ProgName")),
        "client": text(name_value("ClientName")),
        "currency": text(name_value("Currency")),
        "asOfDate": iso(name_value("AsOfDate")),
        "assumptionSet": "preview" if name_value("AssumptionSet") == "Active + Proposed" else "active",
        "contingencyBudget": num(name_value("ContBudget")),
        "managementReservePct": num(name_value("MRPct")),
        "phasingStart": month(name_value("PhaseStart")),
        "phasingMonths": 22,
    }
    bands = {
        "quantity": band_table(ctl, 16, 19),
        "clientRate": band_table(ctl, 23, 25),
        "supplierRate": band_table(ctl, 29, 31),
        "lumpSum": band_table(ctl, 35, 40),
    }

    ws = wf["Assumptions"]
    assumptions = [
        {
            "id": text(ws[f"B{r}"].value),
            "version": num(ws[f"C{r}"].value),
            "description": text(ws[f"D{r}"].value),
            "driverType": text(ws[f"E{r}"].value),
            "status": text(ws[f"F{r}"].value),
            "value": num(ws[f"G{r}"].value),
            "unit": text(ws[f"H{r}"].value),
            "confidence": text(ws[f"I{r}"].value),
            "owner": text(ws[f"K{r}"].value),
        }
        for r in rows(ws, 5, 500, "B")
    ]

    ws = wf["Item Catalog"]
    catalog = [
        {
            "code": text(ws[f"A{r}"].value),
            "discipline": text(ws[f"B{r}"].value),
            "description": text(ws[f"C{r}"].value),
            "unit": text(ws[f"D{r}"].value),
            "side": text(ws[f"E{r}"].value),
            "minHireDays": num(ws[f"F{r}"].value),
            "fallbackMarginId": text(ws[f"G{r}"].value),
            "variant": text(ws[f"Z{r}"].value),
            "parentCode": text(ws[f"AA{r}"].value),
        }
        for r in rows(ws, 5, 1004, "A")
    ]

    ws = wf["Client Rate Card"]
    client_rates = [
        {
            "itemCode": text(ws[f"B{r}"].value),
            "version": num(ws[f"C{r}"].value),
            "lifecycle": text(ws[f"D{r}"].value),
            "agreement": text(ws[f"E{r}"].value),
            "rate": num(ws[f"F{r}"].value),
        }
        for r in rows(ws, 5, 1204, "B")
    ]

    ws = wf["Supplier Rate Cards"]
    supplier_rates = [
        {
            "supplier": text(ws[f"A{r}"].value),
            "itemCode": text(ws[f"B{r}"].value),
            "status": text(ws[f"C{r}"].value),
            "rate": num(ws[f"D{r}"].value),
            "share": num(ws[f"E{r}"].value),
        }
        for r in rows(ws, 5, 804, "B")
    ]

    ws = wf["Item Recipes"]
    recipes = [
        {"clientItem": text(ws[f"B{r}"].value), "component": text(ws[f"C{r}"].value), "factor": num(ws[f"D{r}"].value)}
        for r in rows(ws, 5, 604, "B")
    ]

    ws = wf["Mix Profiles"]
    mixes = [
        {"code": text(ws[f"K{r}"].value), "description": text(ws[f"L{r}"].value), "unit": text(ws[f"M{r}"].value)}
        for r in rows(ws, 5, 54, "K")
    ]
    mix_components = [
        {"mixCode": text(ws[f"A{r}"].value), "itemCode": text(ws[f"B{r}"].value), "share": num(ws[f"C{r}"].value)}
        for r in rows(ws, 5, 304, "A")
    ]

    ws = wf["Print Quantities"]
    print_rows = [
        {"lineId": text(ws[f"B{r}"].value), "code": text(ws[f"C{r}"].value), "quantity": num(ws[f"F{r}"].value), "tier": text(ws[f"G{r}"].value)}
        for r in rows(ws, 5, 1004, "B")
    ]

    ws = wf["Labor Plan"]
    labor_rows = [
        {
            "lineId": text(ws[f"B{r}"].value),
            "phase": text(ws[f"C{r}"].value),
            "roleCode": text(ws[f"D{r}"].value),
            "crew": num(ws[f"F{r}"].value),
            "days": num(ws[f"G{r}"].value),
            "billable": text(ws[f"I{r}"].value) != "N",
            "uplift": num(ws[f"J{r}"].value),
            "tier": text(ws[f"K{r}"].value),
        }
        for r in rows(ws, 5, 504, "B")
    ]

    ws = wf["Equipment Plan"]
    equipment_rows = [
        {"lineId": text(ws[f"B{r}"].value), "code": text(ws[f"C{r}"].value), "units": num(ws[f"F{r}"].value), "days": num(ws[f"G{r}"].value), "tier": text(ws[f"J{r}"].value)}
        for r in rows(ws, 5, 304, "B")
    ]

    ws = wf["Forecast"]
    line_rows = list(rows(ws, 5, 124, "A"))
    lines = [
        {
            "id": text(ws[f"A{r}"].value),
            "venue": text(ws[f"B{r}"].value),
            "workstream": text(ws[f"C{r}"].value),
            "category": text(ws[f"D{r}"].value),
            "subcategory": text(ws[f"E{r}"].value),
            "owner": text(ws[f"F{r}"].value),
            "startMonth": month(ws[f"G{r}"].value),
            "endMonth": month(ws[f"H{r}"].value),
            "model": text(ws[f"I{r}"].value),
            "revenueAssumptionId": text(ws[f"J{r}"].value),
            "marginAssumptionId": text(ws[f"K{r}"].value),
        }
        for r in line_rows
    ]

    ws = wf["Client Commitments"]
    commitments = [
        {"id": text(ws[f"A{r}"].value), "lineId": text(ws[f"B{r}"].value), "type": text(ws[f"D{r}"].value), "amount": num(ws[f"F{r}"].value)}
        for r in rows(ws, 5, 500, "B")
    ]

    ws = wf["POs & Actuals"]
    purchase_orders = [
        {
            "poNumber": text(ws[f"A{r}"].value),
            "supplier": text(ws[f"B{r}"].value),
            "lineId": text(ws[f"C{r}"].value),
            "status": text(ws[f"E{r}"].value),
            "amount": num(ws[f"F{r}"].value),
            "sellValueCovered": num(ws[f"G{r}"].value),
            "supplierInvoiced": num(ws[f"H{r}"].value),
        }
        for r in rows(ws, 5, 500, "A")
    ]

    ws = wf["Risk & Contingency"]
    risks = [
        {
            "id": text(ws[f"A{r}"].value),
            "status": text(ws[f"F{r}"].value),
            "probability": num(ws[f"G{r}"].value),
            "min": num(ws[f"H{r}"].value),
            "mostLikely": num(ws[f"I{r}"].value),
            "max": num(ws[f"J{r}"].value),
        }
        for r in rows(ws, 5, 104, "A")
    ]
    drawdowns = [
        {"riskId": text(ws[f"R{r}"].value), "lineId": text(ws[f"S{r}"].value), "amount": num(ws[f"T{r}"].value)}
        for r in rows(ws, 5, 104, "R")
    ]

    ws = wv["Snapshots"]
    prior = [
        {"lineId": text(ws[f"M{r}"].value), "workstream": text(ws[f"O{r}"].value), "revenueEac": num(ws[f"P{r}"].value), "costEac": num(ws[f"Q{r}"].value)}
        for r in rows(ws, 5, 124, "M")
    ]

    program = {
        "settings": settings,
        "bands": bands,
        "assumptions": assumptions,
        "catalog": catalog,
        "clientRates": client_rates,
        "supplierRates": supplier_rates,
        "recipes": recipes,
        "mixes": mixes,
        "mixComponents": mix_components,
        "printRows": print_rows,
        "laborRows": labor_rows,
        "equipmentRows": equipment_rows,
        "lines": lines,
        "commitments": commitments,
        "purchaseOrders": purchase_orders,
        "risks": risks,
        "drawdowns": drawdowns,
        "priorSnapshot": {"lines": prior},
    }

    # ---------- expected values ----------
    fv = wv["Forecast"]
    line_cols = {
        "assumedRevenue": "L", "assumedMargin": "M", "rcRevenue": "N", "rcCost": "O",
        "rcDownsideRevenue": "P", "rcDownsideCost": "Q", "rcUpsideRevenue": "R", "rcUpsideCost": "S",
        "rcRevenueAgreed": "T", "rcCostSigned": "U", "rcCostQuoted": "V",
        "budgetApproved": "W", "fixedContract": "X", "invoiced": "Y", "pendingCOs": "Z",
        "revenueEac": "AA", "revenueBasis": "AB", "marginUncommitted": "AC", "marginSource": "AD",
        "committedCost": "AE", "supplierInvoiced": "AF", "sellValueCovered": "AG", "uncommittedRevenue": "AH",
        "etc": "AI", "costEac": "AJ", "grossProfit": "AK", "gpPct": "AL",
        "revInvoiced": "AM", "revFixedContract": "AN", "revRateCardAgreed": "AO", "revRateCardNotAgreed": "AP",
        "revBudgetApproved": "AQ", "revAssumption": "AR",
        "costActual": "AS", "costOpenPO": "AT", "costSigned": "AU", "costQuoted": "AV", "costFallback": "AW",
        "downsideRevenue": "AX", "downsideCost": "AY", "upsideRevenue": "AZ", "upsideCost": "BA",
        "monthsPhased": "BB", "check": "BC",
    }
    exp_lines = []
    for r in line_rows:
        d = {"id": text(fv[f"A{r}"].value)}
        for k, c in line_cols.items():
            v = fv[f"{c}{r}"].value
            d[k] = v if isinstance(v, str) else num(v)
        exp_lines.append(d)

    cv = wv["Item Catalog"]
    item_cols = {
        "clientRate": "I", "clientAgreement": "J", "clientRank": "K", "supplierRate": "L", "supplierShare": "M",
        "supplierRank": "N", "recipeRows": "O", "recipeCost": "P", "costRank": "Q", "fallbackMargin": "R",
        "cost": "S", "costBasis": "T", "impliedMargin": "U", "check": "V",
    }
    exp_items = []
    for r in rows(wf["Item Catalog"], 5, 1004, "A"):
        d = {"code": text(cv[f"A{r}"].value)}
        for k, c in item_cols.items():
            v = cv[f"{c}{r}"].value
            d[k] = v if isinstance(v, str) else (None if v is None else num(v))
        exp_items.append(d)

    dv = wv["Dashboard"]
    g = lambda ref: num(dv[ref].value)
    dashboard = {
        "kpis": {
            "revenueEac": g("B5"), "costEac": g("C5"), "grossProfit": g("D5"), "gpPct": g("E5"),
            "riskAdjustedGpPct": g("F5"), "downsideGpPct": g("G5"), "pctRevenueRateCard": g("H5"), "pctCostCommitted": g("I5"),
        },
        "atCompletion": {
            sc: {
                "revenue": g(f"{col}9"), "cost": -g(f"{col}10"), "grossProfit": g(f"{col}11"), "gpPct": g(f"{col}12"),
                "openRisk": -g(f"{col}13"), "managementReserve": -g(f"{col}14"), "riskAdjustedGp": g(f"{col}15"), "riskAdjustedGpPct": g(f"{col}16"),
            }
            for sc, col in (("expected", "C"), ("downside", "D"), ("upside", "E"))
        },
        "contingency": {
            "budget": g("I9"), "drawn": -g("I10"), "remaining": g("I11"), "requiredForOpenRisks": -g("I12"),
            "surplus": g("I13"), "openRisks": g("I14"),
        },
        "revenueLadder": {k: g(f"C{r}") for k, r in (("invoiced", 21), ("fixedContract", 22), ("rateCardAgreed", 23), ("rateCardNotAgreed", 24), ("budgetApproved", 25), ("assumption", 26))},
        "costLadder": {k: g(f"I{r}") for k, r in (("actual", 21), ("openPO", 22), ("signed", 23), ("quoted", 24), ("fallback", 25))},
        "revenueGrid": {
            q: {"Agreed": g(f"C{r}"), "Submitted": g(f"D{r}"), "Proposed": g(f"E{r}")}
            for q, r in (("Allowance", 38), ("Design estimate", 39), ("Approved", 40), ("Actual", 41))
        },
        "costGrid": {
            q: {"Signed": g(f"H{r}"), "Quoted": g(f"I{r}"), "Fallback": g(f"J{r}")}
            for q, r in (("Allowance", 38), ("Design estimate", 39), ("Approved", 40), ("Actual", 41))
        },
        "byVenue": {
            text(dv[f"B{r}"].value): {"revenueEac": g(f"C{r}"), "costEac": g(f"D{r}"), "grossProfit": g(f"E{r}")}
            for r in range(47, 54)
        },
        "byWorkstream": {
            text(dv[f"B{r}"].value): {"revenueEac": g(f"C{r}"), "costEac": g(f"D{r}"), "grossProfit": g(f"E{r}")}
            for r in range(59, 64)
        },
        "bridge": {
            "priorGrossProfit": g("E69"),
            "steps": {text(dv[f"B{r}"].value): {"revenue": g(f"C{r}"), "cost": g(f"D{r}"), "gp": g(f"E{r}")} for r in range(70, 75)},
            "currentGrossProfit": g("E75"),
        },
        "health": {
            "proposedChanges": g("C80"), "itemsOnFallback": g("C81"), "pendingCOs": g("C84"),
            "linesFlagged": g("C85"), "unphasedEac": g("C89"),
        },
    }

    pv = wv["Phasing"]
    phasing = {
        "months": [month(pv.cell(row=4, column=c).value) for c in range(5, 27)],
        "revenue": [num(pv.cell(row=126, column=c).value) for c in range(5, 27)],
        "cost": [num(pv.cell(row=250, column=c).value) for c in range(5, 27)],
    }

    expected = {"items": exp_items, "lines": exp_lines, "dashboard": dashboard, "phasing": phasing}
    app_names(program, expected)

    with open(f"{out_dir}/input.json", "w") as f:
        json.dump(program, f, indent=1, ensure_ascii=False)
    with open(f"{out_dir}/expected.json", "w") as f:
        json.dump(expected, f, indent=1, ensure_ascii=False)
    print(f"lines={len(lines)} items={len(catalog)} print={len(print_rows)} labor={len(labor_rows)} equipment={len(equipment_rows)}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
