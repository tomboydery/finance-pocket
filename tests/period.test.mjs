import test from "node:test";
import assert from "node:assert/strict";
import * as p from "../js/period.js";
import { monthlyBudgetComparison } from "../js/core.js";

const row = (date, amount, category, extra = {}) => ({
  id: `${date}|${amount}|${category}`,
  date,
  amount,
  category,
  account: "Personal",
  description: category,
  type: amount < 0 ? "Expense" : "Income",
  ...extra,
});

test("ISO weeks: Monday start, the week's Thursday decides the year", () => {
  assert.equal(p.periodOf("2026-12-14", "week"), "2026-W51"); // Monday
  assert.equal(p.periodOf("2026-12-20", "week"), "2026-W51"); // Sunday
  assert.equal(p.periodOf("2026-12-31", "week"), "2026-W53"); // 2026 starts on a Thursday: 53 weeks
  assert.equal(p.periodOf("2027-01-03", "week"), "2026-W53");
  assert.equal(p.periodOf("2027-01-04", "week"), "2027-W01");
  assert.equal(p.periodOf("2024-12-30", "week"), "2025-W01");
  assert.equal(p.periodOf("2026-01-01", "week"), "2026-W01");
});

test("period ranges, shifts and labels", () => {
  assert.deepEqual(p.periodRange("2026-W51"), { start: "2026-12-14", end: "2026-12-20" });
  assert.deepEqual(p.periodRange("2026-W01"), { start: "2025-12-29", end: "2026-01-04" });
  assert.deepEqual(p.periodRange("2026-02"), { start: "2026-02-01", end: "2026-02-28" });
  assert.deepEqual(p.periodRange("2026"), { start: "2026-01-01", end: "2026-12-31" });
  assert.equal(p.shiftPeriod("2026-W01", -1), "2025-W52");
  assert.equal(p.shiftPeriod("2026-W53", 1), "2027-W01");
  assert.equal(p.shiftPeriod("2026-01", -1), "2025-12");
  assert.equal(p.shiftPeriod("2026", -1), "2025");
  const today = new Date(2026, 11, 18);
  assert.equal(p.periodLabel("2026-W51", "picker", today), "W51 · 14 Dec");
  assert.equal(p.periodLabel("2026-W51", "long", today), "Week 51, 2026 (14–20 Dec)");
  assert.equal(p.periodLabel("2026-W01", "long", today), "Week 1, 2026 (29 Dec–4 Jan)");
  assert.equal(p.periodLabel("2026", "picker", today), "2026 so far");
  assert.equal(p.periodLabel("2025", "picker", today), "2025");
  assert.equal(p.periodLabel("2026-12", "picker", today), "Dec 2026");
});

const rows = [
  row("2026-01-05", 30000, "Salary", { type: "Income" }),
  row("2026-01-06", -1000, "Groceries"),
  row("2026-02-10", -500, "Groceries"),
  row("2026-02-11", 200, "Groceries", { type: "Expense" }), // refund
  row("2026-12-15", -300, "Dining"),
  row("2026-12-16", -3000, "Transfer", { type: "Transfer" }),
  row("2025-01-20", -800, "Groceries"),
  row("2025-12-28", -999, "Groceries"), // after 18 Dec: not in "so far" last year
];

test("year summary adds the months up; transfers left out", () => {
  const s = p.periodSummary(rows, "2026");
  assert.equal(s.income, 30200); // salary + refund
  assert.equal(s.expenses, 1800); // 1000 + 500 + 300
  assert.equal(s.net, 28400);
  const t = p.periodCashflowTransactions(rows, "2026");
  assert.equal(t.spending.length, 3);
  assert.equal(t.spending[0].date, "2026-12-15");
});

test("budgets: a year is 12 monthly budgets, a week 12/52; refunds reduce spending", () => {
  const year = p.periodBudgetComparison(rows, { Groceries: 400, Dining: 1000 }, "2026", "All", new Date(2026, 11, 18));
  const groceries = year.comparison.find((c) => c.category === "Groceries");
  assert.deepEqual(groceries, { category: "Groceries", actual: 1300, budget: 4800, overUnder: 3500 });
  // The current year counts the months so far: in June 2026, 6 budgets.
  assert.equal(p.periodBudgetComparison(rows, { Groceries: 400 }, "2026", "All", new Date(2026, 5, 1)).comparison[0].budget, 2400);
  assert.equal(p.budgetFactorNote("2026", new Date(2026, 5, 1)), "Monthly budgets × 6 (January to June).");
  assert.equal(p.periodBudgetComparison(rows, { Groceries: 400 }, "2025", "All", new Date(2026, 5, 1)).comparison[0].budget, 4800);
  const week = p.periodBudgetComparison(rows, { Dining: 1040 }, "2026-W51");
  assert.deepEqual(week.comparison, [{ category: "Dining", actual: 300, budget: 240, overUnder: -60 }]);
  assert.equal(p.periodBudgetTransactions(rows, "2026", "Groceries").length, 3);
});

test("a month matches monthlyBudgetComparison", () => {
  const month = p.periodBudgetComparison(rows, { Groceries: 400 }, "2026-02");
  const core = monthlyBudgetComparison(rows, { Groceries: 400 }).comparison.filter((c) => c.month === "2026-02");
  assert.deepEqual(month.comparison, core.map(({ month: _m, ...rest }) => rest));
});

test("the current year is compared with the same dates last year", () => {
  const changes = p.periodCategoryChanges(rows, "2026", new Date(2026, 11, 18));
  // Overview spending counts money out only (the refund is income there): Groceries 1000 + 500 = 1500
  // so far, against 800 by 18 Dec 2025 (the 28 Dec one is later): +87.5%.
  assert.deepEqual(changes, [{ category: "Groceries", latest: 1500, previous: 800, pctChange: 87.5, trend: "Up" }]);
  assert.equal(p.comparedWithLabel("2026", new Date(2026, 11, 18)), "the same dates in 2025");
});

test("periods with data, newest first", () => {
  assert.deepEqual(p.periodsWithData(rows, "year"), ["2026", "2025"]);
  assert.equal(p.periodsWithData(rows, "week")[0], "2026-W51");
});

// ---------- balance change (same cases as Finance-App tests/test_period.py) ----------
import { periodBalanceChange } from "../js/period.js";

const offsetRows = [
  { account: "Offset", date: "2026-10-30", amount: -500, balance: -10500 },
  // Two on one day, listed out of order: the day closes at -8600.
  { account: "Offset", date: "2026-11-03", amount: -100, balance: -8600 },
  { account: "Offset", date: "2026-11-03", amount: 2000, balance: -8500 },
  { account: "Offset", date: "2026-11-20", amount: 1000, balance: -7600 },
  { account: "Offset", date: "2026-12-02", amount: 500, balance: -7100 },
  { account: "Personal", date: "2026-11-05", amount: -300, balance: 1000 },
];

test("an account's balance change over a period", () => {
  // November: -10500 at the end of October to -7600 after 20 Nov: +2900 (= 2000 - 100 + 1000).
  assert.deepEqual(periodBalanceChange(offsetRows, "2026-11"), { opening: -10500, openingDate: "2026-10-30", closing: -7600, closingDate: "2026-11-20", change: 2900, fromLimit: false });
  // December so far: -7600 to -7100.
  assert.equal(periodBalanceChange(offsetRows, "2026-12").change, 500);
  // October has no earlier balance: from -10000, the balance before its first transaction.
  assert.deepEqual(periodBalanceChange(offsetRows, "2026-10"), { opening: -10000, openingDate: "", closing: -10500, closingDate: "2026-10-30", change: -500, fromLimit: false });
  // Week 45 (2-8 Nov): -10500 to the 3 Nov close of -8600.
  assert.equal(periodBalanceChange(offsetRows, "2026-W45").change, 1900);
  // The year: -10000 to -7100.
  assert.equal(periodBalanceChange(offsetRows, "2026").change, 2900);
  // A later month without transactions: unchanged.
  assert.equal(periodBalanceChange(offsetRows, "2027-01").change, 0);
  // Before any history, or another account.
  assert.equal(periodBalanceChange(offsetRows, "2026-09"), null);
  assert.equal(periodBalanceChange(offsetRows, "2026-11", "Common"), null);
});

test("a credit line opened in the history counts from fully drawn", () => {
  const opened = [
    // Opened at 0, 600,000 drawn for the purchase, then paid into.
    { account: "Offset", date: "2026-07-01", amount: -600000, balance: -600000 },
    { account: "Offset", date: "2026-08-15", amount: 20000, balance: -580000 },
    { account: "Offset", date: "2026-12-10", amount: 30000, balance: -550000 },
  ];
  // Limit 650,000: 2026 so far is -550,000 - (-650,000) = +100,000.
  assert.deepEqual(periodBalanceChange(opened, "2026", "Offset", 650000), { opening: -650000, openingDate: "", closing: -550000, closingDate: "2026-12-10", change: 100000, fromLimit: true });
  // July, the month it opened: -600,000 - (-650,000) = +50,000.
  assert.equal(periodBalanceChange(opened, "2026-07", "Offset", 650000).change, 50000);
  // Later months are the plain balance change.
  assert.equal(periodBalanceChange(opened, "2026-08", "Offset", 650000).change, 20000);
  // Without the limit, the draw-down counts: 0 to -550,000.
  assert.equal(periodBalanceChange(opened, "2026").change, -550000);
  // History that starts mid-life (not at 0) keeps its own opening balance.
  assert.equal(periodBalanceChange(offsetRows, "2026-10", "Offset", 650000).change, -500);
});
