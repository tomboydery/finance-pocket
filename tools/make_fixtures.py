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

    OUT.mkdir(parents=True, exist_ok=True)
    payload = {
        "keys": keys,
        "encrypted": encrypted,
        "generatedBy": "tools/make_fixtures.py from Finance-App finance_core/budget.py and utils/categorizer.py",
        "cases": cases,
        "bills": {"bills": bills, "cases": bill_cases},
        "autoTag": {"descriptions": descs, "bills": tag_bills, "expected": budget.auto_tag_bills(descs, tag_bills)},
        "csv": csv_cases,
    }
    (OUT / "parity.json").write_text(json.dumps(payload, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"Wrote {OUT / 'parity.json'}: {len(cases)} transaction sets, {len(csv_cases)} CSV files")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(Path(sys.argv[1]).resolve())
