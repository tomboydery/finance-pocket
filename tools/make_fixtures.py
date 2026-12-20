"""Generate parity fixtures from the Python originals in Finance-App.

Runs finance_core.budget and utils.categorizer on seeded synthetic data and
writes the inputs and results to tests/fixtures/, where tests/parity.test.mjs
checks that the JavaScript port gives the same answers.

    python tools/make_fixtures.py /path/to/Finance-App

Synthetic data only: nothing here reads real transactions.
"""
from __future__ import annotations

import io
import json
import math
import random
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
OUT = HERE / "tests" / "fixtures"

DESCRIPTIONS = [
    "Netto", "NETTO 1234 KBH", "Føtex Food", "Rema 1000", "Lidl", "Coop 365", "Irma",
    "Cafe Nord", "Pizza Roma", "Burger Bar", "Starbucks", "Restaurant Havn",
    "Internet provider", "Mobile subscription", "Electric company",
    "Uber", "DSB train", "Parking app", "Metro card",
    "Netflix", "Spotify", "Cinema", "Concert tickets",
    "Pharmacy", "Dentist", "Bookshop", "Hardware store", "Unknown shop",
    "Overførsel til opsparing", "Transfer to common", "Forbrug på MasterCard",
    "Salary Example Corp", "Refund", "Gift",
]
ACCOUNTS = ["Personal", "Common", "Offset"]
CATEGORIES = ["Groceries", "Dining", "Utilities", "Transport", "Entertainment",
              "Healthcare", "Salary", "Transfer", "Bills", "Shopping", ""]


def synthetic_transactions(seed: int, n: int) -> list[dict]:
    rng = random.Random(seed)
    rows = []
    for _ in range(n):
        month = rng.randint(1, 8)
        day = rng.randint(1, 28)
        desc = rng.choice(DESCRIPTIONS)
        account = rng.choice(ACCOUNTS)
        if desc.startswith("Salary"):
            amount = float(rng.choice([28000, 30000, 31500]))
        elif rng.random() < 0.12:
            amount = round(rng.uniform(10, 3000), 2)  # refunds, transfers in
        else:
            amount = -round(rng.uniform(5, 2500), 2)
        # Categories: mostly the keyword suggestion, sometimes a manual choice.
        category = rng.choice(CATEGORIES) if rng.random() < 0.35 else None
        rows.append({"date": f"2026-{month:02d}-{day:02d}", "description": desc,
                     "amount": amount, "account": account, "category": category})
    return rows


def synthetic_comps(seed: int, n: int) -> list[dict]:
    rng = random.Random(seed)
    comps = []
    for i in range(n):
        area = rng.choice([55, 68, 74, 81, 90, 96, 104, 120])
        price = round(area * rng.uniform(28000, 52000), -3)
        comps.append({
            "address": f"Eksempelvej {i + 1}",
            "saleDate": f"20{rng.randint(23, 26)}-{rng.randint(1, 12):02d}-{rng.randint(1, 28):02d}",
            "salePrice": price,
            "areaSqm": float(area),
            "distanceKm": round(rng.uniform(0.1, 6.0), 2) if rng.random() > 0.1 else None,
            "matchScore": round(rng.uniform(0.3, 1.0), 2) if rng.random() > 0.1 else None,
            "assessment": round(price / rng.uniform(0.8, 1.6), -3) if rng.random() > 0.4 else None,
            # Not drawn from rng, so the other fields stay as they were.
            "assessmentYear": (2024, 2024, None, 2020)[i % 4],
        })
    # Rows the valuation must skip: no date, no price, zero area.
    comps.append({"address": "Mangler dato", "saleDate": "", "salePrice": 3000000.0, "areaSqm": 80.0,
                  "distanceKm": 1.0, "matchScore": 0.8, "assessment": None})
    comps.append({"address": "Ingen pris", "saleDate": "2026-02-01", "salePrice": None, "areaSqm": 80.0,
                  "distanceKm": 1.0, "matchScore": 0.8, "assessment": 2500000.0})
    comps.append({"address": "Nul areal", "saleDate": "2026-02-01", "salePrice": 2000000.0, "areaSqm": 0.0,
                  "distanceKm": 1.0, "matchScore": 0.8, "assessment": None})
    return comps


def mortgage_cases(pd) -> dict:
    """Loan projection, valuation and Boliga paste results from finance_core.mortgage."""
    from finance_core import mortgage, sync

    def num(x):
        return None if x is None or (isinstance(x, float) and math.isnan(x)) or x is pd.NA else float(x)

    projections = []
    for cfg in [
        dict(tkBalance=2500000.0, tkRatePct=3.0, tkYears=30, bpBalance=500000.0, bpRatePct=4.5, bpYears=30.0,
             bpInterestOnlyUntil="2035-01-01", offsetBalance=60000.0, months=360, today="2026-12-10"),
        dict(tkBalance=120000.0, tkRatePct=0.0, tkYears=10, bpBalance=100000.0, bpRatePct=6.0, bpYears=10.0,
             bpInterestOnlyUntil="2026-03-01", offsetBalance=20000.0, months=60, today="2026-01-15"),
        dict(tkBalance=1800000.0, tkRatePct=4.25, tkYears=20, bpBalance=300000.0, bpRatePct=5.0, bpYears=15.5,
             bpInterestOnlyUntil="", offsetBalance=400000.0, months=240, today="2027-05-31"),
        dict(tkBalance=2200000.0, tkRatePct=2.5, tkYears=27.75, bpBalance=400000.0, bpRatePct=5.25, bpYears=28.5,
             bpInterestOnlyUntil="2034-06-30", offsetBalance=90000.0, months=300, today="2026-12-10",
             tkBidragPct=0.85, bpFeePct=0.5),
        dict(tkBalance=2000000.0, tkRatePct=2.5, tkYears=30, bpBalance=400000.0, bpRatePct=5.25, bpYears=28.5,
             bpInterestOnlyUntil="2034-06-30", offsetBalance=90000.0, months=372, today="2026-04-01",
             tkBidragPct=0.85, bpFeePct=0.5, tkPaymentsPerYear=4, tkFirstPayment="2026-06-30"),
        dict(tkBalance=900000.0, tkRatePct=0.0, tkYears=10, bpBalance=0.0, bpRatePct=0.0, bpYears=10.0,
             bpInterestOnlyUntil="", offsetBalance=0.0, months=30, today="2027-02-10",
             tkPaymentsPerYear=2, tkFirstPayment="2026-12-31"),
    ]:
        df = mortgage.build_mortgage_projection(
            cfg["tkBalance"], cfg["tkRatePct"], cfg["tkYears"], cfg["bpBalance"], cfg["bpRatePct"], cfg["bpYears"],
            cfg["bpInterestOnlyUntil"], cfg["offsetBalance"], cfg["months"], today=cfg["today"],
            totalkredit_bidrag_pct=cfg.get("tkBidragPct", 0.0), boligprioritet_fee_pct=cfg.get("bpFeePct", 0.0),
            totalkredit_payments_per_year=cfg.get("tkPaymentsPerYear", 12),
            totalkredit_first_payment=cfg.get("tkFirstPayment"))
        projections.append({"input": cfg, "rows": [
            {"month": r["Month"], "tkBalance": r["Totalkredit Balance"], "tkPayment": r["Totalkredit Payment"],
             "tkInterest": r["Totalkredit Interest"], "tkBidrag": r["Totalkredit Bidrag"],
             "bpBalance": r["BoligPrioritet Balance"],
             "bpEffective": r["BoligPrioritet Effective Balance"], "bpPayment": r["BoligPrioritet Payment"],
             "bpInterest": r["BoligPrioritet Interest"], "bpFee": r["BoligPrioritet Fee"],
             "totalInterest": r["Total Interest Cost"], "totalBalance": r["Total Mortgage Balance"]}
            for _, r in df.iterrows()]})

    schedules = []
    for args in [(100000.0, 4.0, 30, 4, "2026-03-31", "2026-09-30"), (2000000.0, 2.75, 30, 4, "2025-09-30", "2027-02-14"),
                 (1200.0, 0.0, 1, 12, "2026-01-31", "2026-03-30"), (500000.0, 3.1, 20, 12, "2024-01-15", "2026-12-10"),
                 (300000.0, 5.0, 10, 2, "2026-06-30", "2026-06-29")]:
        balance, made = mortgage.scheduled_balance(*args[:5], today=args[5])
        schedules.append({"input": list(args), "balance": balance, "made": made})

    from finance_core import credit_interest
    credit_rows = [
        {"date": "2026-08-14", "description": "Start", "amount": -2000.0, "balance": None, "account": "Offset"},
        {"date": "2026-08-20", "description": "Card", "amount": -1500.0, "balance": -481500.0, "account": "Offset"},
        {"date": "2026-09-03", "description": "Card", "amount": -2500.0, "balance": -459000.0, "account": "Offset"},
        {"date": "2026-09-03", "description": "Salary in", "amount": 25000.0, "balance": -456500.0, "account": "Offset"},
        {"date": "2026-09-30", "description": "Interest", "amount": -2051.37, "balance": -461051.37, "account": "Offset"},
        {"date": "2026-10-17", "description": "No balance", "amount": 8000.0, "balance": None, "account": "Offset"},
        {"date": "2026-11-02", "description": "Paid in", "amount": 480000.0, "balance": 18948.63, "account": " offset "},
        {"date": "2026-11-20", "description": "Card", "amount": -30000.0, "balance": -11051.37, "account": "Offset"},
        {"date": "2026-10-05", "description": "Netto", "amount": -300.0, "balance": 9000.0, "account": "Personal"},
    ]
    credit_df = pd.DataFrame({"Date": [f"{r['date'][8:10]}-{r['date'][5:7]}-{r['date'][0:4]}" for r in credit_rows],
                              "Amount": [r["amount"] for r in credit_rows],
                              "Balance": [r["balance"] for r in credit_rows],
                              "Account": [r["account"] for r in credit_rows]})
    closes = credit_interest.daily_closing_balances(credit_df)
    credit = {"rows": credit_rows,
              "closes": [{"date": d.strftime("%Y-%m-%d"), "net": n, "close": c}
                         for d, n, c in zip(closes["Date"], closes["Net"], closes["Close"])],
              "cases": []}
    for limit, rate, fee, basis, today in [(500000.0, 5.4, 0.5, 365, "2026-12-10"), (500000.0, 4.9, 0.0, 360, "2026-11-30"),
                                           (750000.0, 6.0, 0.75, 365, "2026-09-15")]:
        table = credit_interest.monthly_interest(credit_df, limit, rate, fee, day_basis=basis, today=today)
        credit["cases"].append({"limit": limit, "rate": rate, "fee": fee, "basis": basis, "today": today, "months": [
            {"month": r["Month"], "days": int(r["Days"]), "averageOwed": r["Average owed"], "interest": r["Interest"],
             "fee": r["Provision fee"], "total": r["Total"],
             "estimate": None if pd.isna(r["Full month estimate"]) else r["Full month estimate"], "status": r["Status"]}
            for _, r in table.iterrows()]})

    overpayments = []
    for principal, rate, years, extra in [(2500000.0, 3.0, 30, 2000.0), (500000.0, 4.5, 20, 0.0), (1000.0, 12.0, 1, 1000.0)]:
        out = mortgage.mortgage_overpayment_scenario(principal, rate, years, extra)
        overpayments.append({"input": [principal, rate, years, extra], "monthsSaved": out["months_saved"],
                             "interestSaved": out["interest_saved"], "newPayoffMonths": out["new_payoff_months"]})

    valuations = []
    for seed, n, size, total, stated, today, assessment, year in [
            (11, 6, 90.0, 3000000.0, 3800000.0, "2026-12-10", 0.0, None),
            (12, 14, 104.0, 2500000.0, 0.0, "2026-06-01", 3100000.0, None),
            (13, 3, 68.0, 2600000.0, 2900000.0, "2027-01-31", 2200000.0, 2024),
            (14, 16, 90.0, 3000000.0, 3800000.0, "2026-12-10", 2800000.0, 2024)]:
        comps = synthetic_comps(seed, n)
        df = pd.DataFrame({
            "Address": [c["address"] for c in comps],
            "Sale Date": [c["saleDate"] for c in comps],
            "Sale Price": [c["salePrice"] for c in comps],
            "Living Area m2": [c["areaSqm"] for c in comps],
            "Distance km": [c["distanceKm"] for c in comps],
            "Match Score": [c["matchScore"] for c in comps],
            "Offentlig vurdering (latest)": [c["assessment"] for c in comps],
            "Vurderingsår": [c.get("assessmentYear") for c in comps],
        })
        scored = mortgage.calculate_assessment_adjusted_scoring(df)
        v = mortgage.estimate_value_from_comparable_sales(df, size, total, stated, today=today,
                                                          subject_assessment=assessment, subject_assessment_year=year)
        valuations.append({
            "comps": comps, "size": size, "totalMortgage": total, "stated": stated, "today": today,
            "assessment": assessment, "assessmentYear": year,
            "scoring": [{"premiumRatio": num(r["Premium Ratio"]), "matchAdjusted": num(r["Match Score (Adjusted)"])}
                        for _, r in scored.iterrows()],
            "expected": {"compCount": v["comp_count"], "estimatedPpm2": v["estimated_ppm2"], "estimatedValue": v["estimated_value"],
                         "lowValue": v["low_value"], "highValue": v["high_value"], "calibratedValue": v["calibrated_value"],
                         "ltvOnCalibrated": v["ltv_on_calibrated"], "valueNeededFor80": v["value_needed_for_80_ltv"],
                         "probabilityLtv80": v["probability_ltv_80_or_less"], "stdValue": v["std_value"],
                         "ppm2Value": v["ppm2_value"], "ppm2Std": v["ppm2_std"], "assessmentUsed": v["assessment_used"],
                         "assessmentCount": v["assessment_count"], "assessmentRatio": v["assessment_ratio"],
                         "assessmentValue": v["assessment_value"], "assessmentStd": v["assessment_std"],
                         "assessmentShare": v["assessment_share"]},
            "keys": [sync.comp_key(c["address"], c["saleDate"], c["salePrice"]) for c in comps],
        })

    boliga_text = (
        "Solgte boliger\n"
        "Eksempelvej 3, 2. tv, 2100 København Ø\nSalgsdato 05-09-2026 Købesum 3.450.000 kr\n"
        "Prøvegade 10, st. th, 2100 København Ø\nSalgsdato 20-06-2026\nKøbesum 2.995.000 kr\n"
        "Testallé 7, 1. mf, 2100 København Ø Salgsdato 01-11-2026 Kobesum 3.800.000kr\n"
        "Eksempelvej 3, 2. tv, 2100 København Ø\nSalgsdato 05-09-2026 Købesum 3.450.000 kr\n"
        "Ugyldig dato 9, 2100 København Ø\nSalgsdato 31-02-2026 Købesum 1.000.000 kr\n"
    )
    boliga = []
    for url, default_area in [("https://www.boliga.dk/salg/resultater?zipcodeFrom=2100&sizeMin=80&sizeMax=100", 75.0),
                              ("https://www.boliga.dk/salg/resultater?zipcodeFrom=2100&sizeMax=70", 75.0),
                              ("", 82.0)]:
        out = mortgage.parse_boliga_results_text(boliga_text, url, 0.8, default_area)
        boliga.append({"url": url, "defaultArea": default_area, "comps": [
            {"address": r["Address"], "saleDate": r["Sale Date"], "salePrice": r["Sale Price"],
             "areaSqm": r["Living Area m2"], "distanceKm": r["Distance km"], "matchScore": r["Match Score"]}
            for _, r in out["rows"].iterrows()]})

    offset_rows = [
        {"date": "2026-03-01", "description": "Transfer", "amount": 5000.0, "balance": 45000.0, "account": "Offset"},
        {"date": "2026-04-01", "description": "Transfer", "amount": 5000.0, "balance": 52000.0, "account": " offset "},
        {"date": "2026-02-01", "description": "Transfer", "amount": -3000.0, "balance": 40000.0, "account": "Offset"},
        {"date": "2026-04-03", "description": "Netto", "amount": -300.0, "balance": 9000.0, "account": "Personal"},
    ]
    no_balance = [{**r, "balance": None} for r in offset_rows]
    offsets = []
    for rows in (offset_rows, no_balance):
        df = pd.DataFrame({"Date": [f"{r['date'][8:10]}-{r['date'][5:7]}-{r['date'][0:4]}" for r in rows],
                           "Amount": [r["amount"] for r in rows], "Balance": [r["balance"] for r in rows],
                           "Account": [r["account"] for r in rows]})
        out = mortgage.estimate_offset_balance_from_transactions(df)
        offsets.append({"rows": rows, "suggestedBalance": out["suggested_balance"], "source": out["source"]})

    vurdering_addresses = [
        "Eksempelvej 3, 2. tv, 2100 København Ø", "EKSEMPELVEJ 3, 2.TV.", "Søgade 12 st, 8000 Aarhus C",
        "Prøvegade 10 2100 København Ø", "Testallé 7, 1. mf", "Strandvejen 1234", "Åvej 1A, 1., 9000 Aalborg",
        "Mølle Allé 22, st. th.,  5000 Odense C", "  Østergade 5-7, 4. 1, 1100 København K ", "Ny Østergade 3, kl.",
        "Vej 1, 1234", "", "Gade 2, 3000 Helsingør, Danmark"]
    vurdering_text = "\n".join([
        "Adresse;Offentlig vurdering;År", "Eksempelvej 3, 2. tv; 2.400.000 kr; 2024", "Prøvegade 10\t1.950.000",
        "Testallé 7, 1. mf | 3.100.000 kr. | vurdering 2022", "Åvej 1A, 1.; 1.234.567,50; 2024",
        "Mølle Allé 22, st. th.; 999; 2024", "Mølle Allé 22, st. th.; DKK 2.050.000; år 2020",
        "Østergade 5-7, 4. 1;  3.300.000  ;", "Ingen tal;1.000.000;2024", "12;1.000.000;2024", ";;", "Ny Østergade 3, kl.;850.000;1899",
    ])
    vurdering_parsed = mortgage.parse_vurdering_lines(vurdering_text)
    vurdering_sales = pd.DataFrame({"Address": vurdering_addresses, "Sale Price": [1_000_000.0] * len(vurdering_addresses)})
    vurdering_applied = mortgage.apply_vurderinger(vurdering_sales, vurdering_parsed["rows"])
    vurdering = {
        "addresses": vurdering_addresses,
        "keys": [mortgage.address_key(a) for a in vurdering_addresses],
        "text": vurdering_text,
        "parsed": vurdering_parsed,
        "applied": {
            "assessments": [num(v) for v in vurdering_applied["rows"]["Offentlig vurdering (latest)"]],
            "years": [None if v is None or pd.isna(v) else int(v) for v in vurdering_applied["rows"]["Vurderingsår"]],
            "updated": vurdering_applied["updated"], "unmatched": vurdering_applied["unmatched"],
        },
    }

    return {"projections": projections, "overpayments": overpayments, "valuations": valuations,
            "boliga": {"text": boliga_text, "cases": boliga}, "offsets": offsets,
            "schedules": schedules, "credit": credit, "vurdering": vurdering}


def main(finance_app: Path) -> None:
    sys.path.insert(0, str(finance_app))
    import pandas as pd
    from finance_core import budget
    from utils import categorizer
    from finance_core import sync

    def frame(rows):
        return pd.DataFrame({
            "Date": [f"{r['date'][8:10]}-{r['date'][5:7]}-{r['date'][0:4]}" for r in rows],
            "Description": [r["description"] for r in rows],
            "Amount": [r["amount"] for r in rows],
            "Category": [r["category"] for r in rows],
            "Type": [r["type"] for r in rows],
            "Account": [r["account"] for r in rows],
        })

    def num(x):
        return None if x is None or (isinstance(x, float) and math.isnan(x)) else float(x)

    cases = []
    for seed, n in [(1, 40), (2, 120), (3, 300), (4, 8)]:
        rows = synthetic_transactions(seed, n)
        for r in rows:
            if r["category"] is None:
                r["category"] = budget.suggest_category(r["description"])
            r["type"] = budget.suggest_transaction_type(r["category"], r["account"], r["amount"])
        df = frame(rows)
        budgets = {"Groceries": 3000.0, "Dining": 600.0, "Transport": 400.0, "Shopping": 0.0, "Pets": 250.0}

        summary = budget.build_monthly_cashflow_summary(df)
        sankey = budget.cashflow_sankey_data(df, top_n=4)
        trends = budget.analyze_category_trends(df)
        comparison, by_account = budget.monthly_budget_comparison(df, budgets)
        common, _ = budget.monthly_budget_comparison(df, budgets, "Common")

        cases.append({
            "seed": seed,
            "rows": rows,
            "budgets": budgets,
            "suggestions": [{"description": d, "category": budget.suggest_category(d)} for d in DESCRIPTIONS],
            "summary": [
                {"month": r["YearMonth"], "income": num(r["Income"]), "expenses": num(r["Expenses"]),
                 "net": num(r["Net"]), "savingsRate": num(r["Savings Rate %"])}
                for _, r in summary.iterrows()
            ],
            "sankey": sankey,
            "trends": [
                {"category": r["Category"], "latest": num(r["Latest Month"]), "previous": num(r["Previous Month"]),
                 "pctChange": num(r["% Change"]), "trend": r["Trend"].split(" ", 1)[1]}
                for _, r in trends.iterrows()
            ],
            "comparison": [
                {"month": r["YearMonth"], "category": r["Category"], "actual": num(r["Actual Spending"]),
                 "budget": num(r["Budget"]), "overUnder": num(r["Over/Under"])}
                for _, r in comparison.iterrows()
            ],
            "byAccount": [
                {"month": r["YearMonth"], "account": r["Account"], "actual": num(r["Actual Spending"])}
                for _, r in by_account.iterrows()
            ],
            "comparisonCommon": [
                {"month": r["YearMonth"], "category": r["Category"], "actual": num(r["Actual Spending"])}
                for _, r in common.iterrows()
            ],
        })

    bills = [
        {"name": "Internet", "amount": 299.0, "frequency": "monthly"},
        {"name": "Insurance", "amount": 1500.0, "frequency": "annual", "first_due": "2026-03-01"},
        {"name": "Water", "amount": 650.0, "frequency": "quarterly", "first_due": "2025-11-01"},
        {"name": "Car tax", "amount": 900.0, "frequency": "quarterly"},
        {"name": "Odd", "amount": 50.0, "frequency": "weekly"},
    ]
    bill_cases = []
    for start, months in [("2026-01-01", 14), ("2025-10-01", 6), ("2027-02-01", 3)]:
        out = budget.calculate_expected_bills_by_month(bills, start, months)
        bill_cases.append({"start": start[:7], "months": months,
                           "expected": [{"month": r["Month"], "expected": num(r["Expected Bills"])} for _, r in out.iterrows()]})
    descs = ["HOME INSURANCE 2026", "Insurance payment", "Netto", "internet bill", "Water works"]
    tag_bills = [{"name": "Home Insurance"}, {"name": "Internet"}]

    # Each file uses one date format throughout, as bank exports do (pandas
    # infers the format from the first row and drops rows that differ).
    # Bank exports in the formats the Python loader accepts (Danish numbers only:
    # the JavaScript parser reads "12.50" as 12.5 where Python reads 1250).
    class Upload:
        def __init__(self, text):
            self._b = text.encode("utf-8")

        def getvalue(self):
            return self._b

    csvs = {
        "semicolon_danish": "Dato;Tekst;Beløb;Saldo;Valuta\n"
                            "01-10-2026;Netto;-1.234,50;10.000,00;DKK\n"
                            "02-10-2026;Løn;30.000,00;40.000,00;DKK\n"
                            "03-10-2026;Cafe;-45,00;39.955,00;DKK\n"
                            "bad date;Ignored;-1,00;0,00;DKK\n",
        "aliases_semicolon": "﻿Date;Description;Belob;Balance;Currency\n"
                             "05/10/2026;\"Rema 1000; Nørrebro\";-89,95;1.000,00;DKK\n"
                             "06/10/2026;Spotify;-119,00;881,00;DKK\n",
        "comma_quoted": "Date,Transaction Name,Amount,Account Balance,Currency\n"
                        "07-10-2026,Lidl,\"-312,40\",\"5.000,00\",DKK\n"
                        "08-10-2026,\"Pizza, Roma\",\"-150,00\",\"4.850,00\",DKK\n",
        "comma_drift": "Date,Transaction Name,Amount,Account Balance,Currency\n"
                       "09-10-2026,Netto,-4.000,00,-440.530,00,DKK\n"
                       "10-10-2026,Salary,32.000,00,-408.530,00,DKK\n",
        "dotted_dates": "Date;Text;Amount;Balance;Currency\n"
                        "12.10.2026;Kvickly;-1.050,75;2.000,00;DKK\n"
                        "13.10.2026;Refund;250,00;2.250,00;DKK\n",
        "tab": "Date\tText\tAmount\tRunning Balance\tValuta\n"
               "11-10-2026\tUber\t-98,00\t700,00\tDKK\n",
    }
    csv_cases = []
    for name, text in csvs.items():
        df = categorizer.load_bank_export(Upload(text))
        csv_cases.append({
            "name": name,
            "text": text,
            "rows": [
                {"date": r["Date"].strftime("%Y-%m-%d"), "description": r["Transaction Name"],
                 "amount": num(r["Amount"]), "balance": num(r["Account Balance"]), "currency": r["Currency"]}
                for _, r in df.iterrows()
            ],
        })

    # Keys (identical same-day rows are numbered) and an encrypted sync file.
    key_rows = cases[0]["rows"][:12] + [dict(cases[0]["rows"][0]), dict(cases[0]["rows"][0]),
                                        {**cases[0]["rows"][1], "description": "  " + cases[0]["rows"][1]["description"].upper() + " "}]
    key_df = pd.DataFrame({"Account": [r["account"] for r in key_rows],
                           "Date": [f"{r['date'][8:10]}-{r['date'][5:7]}-{r['date'][0:4]}" for r in key_rows],
                           "Description": [r["description"] for r in key_rows],
                           "Amount": [r["amount"] for r in key_rows]})
    keys = {"rows": key_rows, "keys": sync.transaction_keys(key_df).tolist()}
    sync_password = "synthetic-pass-1"
    plain_backup = sync.make_backup(sync.history_to_pocket(frame(cases[3]["rows"])))
    encrypted = {"password": sync_password, "backup": plain_backup,
                 "file": sync.encrypt_backup(plain_backup, sync_password, iterations=100_000)}

    mortgage_fixture = mortgage_cases(pd)

    OUT.mkdir(parents=True, exist_ok=True)
    payload = {
        "keys": keys,
        "encrypted": encrypted,
        "generatedBy": "tools/make_fixtures.py from Finance-App finance_core/budget.py and utils/categorizer.py",
        "cases": cases,
        "bills": {"bills": bills, "cases": bill_cases},
        "autoTag": {"descriptions": descs, "bills": tag_bills, "expected": budget.auto_tag_bills(descs, tag_bills)},
        "csv": csv_cases,
        "mortgage": mortgage_fixture,
    }
    (OUT / "parity.json").write_text(json.dumps(payload, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"Wrote {OUT / 'parity.json'}: {len(cases)} transaction sets, {len(csv_cases)} CSV files")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(Path(sys.argv[1]).resolve())
