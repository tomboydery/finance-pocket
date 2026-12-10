// Mirrors tests/test_budget.py in Finance-App: same synthetic data, same
// hand-checked expected values.
import test from "node:test";
import assert from "node:assert/strict";
import {
  suggestCategory,
  suggestTransactionType,
  monthlyCashflowSummary,
  cashflowSankeyData,
  analyzeCategoryTrends,
  monthlyBudgetComparison,
  calculateExpectedBillsByMonth,
  autoTagBills,
  expensesByCategory,
  budgetCategories,
  validRows,
} from "../js/core.js";

const tx = (date, description, amount, category, type, account) => ({ date, description, amount, category, type, account });

function makeTransactions() {
  return [
    // September 2026
    tx("2026-09-01", "Salary Example Corp", 30000, "Salary", "Income", "Personal"),
    tx("2026-09-02", "Transfer to common", -10000, "Transfer", "Transfer", "Personal"),
    tx("2026-09-05", "Netto", -2000, "Groceries", "Expense", "Common"),
    tx("2026-09-06", "Cafe Nord", -500, "Dining", "Expense", "Personal"),
    tx("2026-09-10", "Transfer to offset", 4000, "Transfer", "Savings", "Offset"),
    // October 2026
    tx("2026-10-01", "Salary Example Corp", 30000, "Salary", "Income", "Personal"),
    tx("2026-10-05", "Netto", -3000, "Groceries", "Expense", "Common"),
    tx("2026-10-06", "Cafe Nord", -400, "Dining", "Expense", "Personal"),
    tx("2026-10-07", "Unknown shop", -100, "", "Expense", "Personal"),
  ];
}

const flowsOf = (data) => Object.fromEntries(data.targets.map((t, i) => [data.labels[t], data.values[i]]));

test("suggestCategory", () => {
  const cases = [
    ["NETTO 1234 KBH", "Groceries"],
    ["Føtex Food", "Groceries"],
    ["Overførsel til opsparing", "Transfer"],
    ["Spotify Premium", "Entertainment"],
    ["Cafe Nord", "Dining"],
    ["Unknown shop", ""],
    ["", ""],
    [null, ""],
  ];
  for (const [description, expected] of cases) assert.equal(suggestCategory(description), expected, String(description));
});

test("suggestTransactionType", () => {
  const cases = [
    ["Salary", "Personal", 30000, "Income"],
    ["Transfer", "Personal", -500, "Transfer"],
    ["Groceries", "Offset", -100, "Savings"],
    ["Groceries", "Common", -100, "Expense"],
    ["Refund", "Personal", 100, "Income"],
    ["Groceries", "Common", NaN, "Expense"],
  ];
  for (const [category, account, amount, expected] of cases) {
    assert.equal(suggestTransactionType(category, account, amount), expected, `${category}/${account}/${amount}`);
  }
});

test("validRows drops bad dates and non-numeric amounts", () => {
  const rows = [tx("2026-10-01", "a", 12.5), tx("not a date", "b", 3), tx("2026-10-02", "c", NaN)];
  assert.deepEqual(validRows(rows).map((r) => r.description), ["a"]);
});

test("monthlyCashflowSummary", () => {
  const out = Object.fromEntries(monthlyCashflowSummary(makeTransactions()).map((r) => [r.month, r]));
  // September: income is the salary only (the 4000 transfer into the offset
  // account is excluded); expenses 2000 + 500 (transfers are excluded).
  assert.equal(out["2026-09"].income, 30000);
  assert.equal(out["2026-09"].expenses, 2500);
  assert.equal(out["2026-09"].net, 27500);
  assert.ok(Math.abs(out["2026-09"].savingsRate - (27500 / 30000) * 100) < 1e-9);
  // October: expenses include the uncategorized 100.
  assert.equal(out["2026-10"].income, 30000);
  assert.equal(out["2026-10"].expenses, 3500);
  assert.equal(out["2026-10"].net, 26500);
});

test("cashflowSankeyData labels uncategorized and balances", () => {
  const data = cashflowSankeyData(makeTransactions());
  assert.equal(data.labels[0], "Income");
  assert.deepEqual(flowsOf(data), {
    Groceries: 5000,
    Dining: 900,
    Uncategorized: 100,
    // 60000 salary income (transfers excluded) - 6000 expenses
    "Savings / Investments": 54000,
  });
  assert.ok(data.sources.every((s) => s === 0));
});

test("cashflowSankeyData groups small categories as other", () => {
  assert.deepEqual(flowsOf(cashflowSankeyData(makeTransactions(), 1)), {
    Groceries: 5000,
    "Other spending": 1000,
    "Savings / Investments": 54000,
  });
});

test("incoming transfers are not income", () => {
  const rows = [
    tx("2026-10-01", "Transfer from personal account", 14000, "Transfer", "Transfer", "Common"),
    tx("2026-10-02", "Refund", 500, "", "Income", "Common"),
    tx("2026-10-03", "Netto", -1000, "Groceries", "Expense", "Common"),
    // Category left blank but the type marks it as a transfer.
    tx("2026-10-04", "Move to savings", 2000, "", "Transfer", "Offset"),
  ];
  const [october] = monthlyCashflowSummary(rows);
  assert.equal(october.income, 500);
  assert.equal(october.net, -500);
  // Expenses exceed real income, so there is no savings flow.
  assert.deepEqual(flowsOf(cashflowSankeyData(rows)), { Groceries: 1000 });
});

test("cashflowSankeyData without income is null", () => {
  assert.equal(cashflowSankeyData(makeTransactions().filter((r) => r.amount < 0)), null);
  assert.equal(cashflowSankeyData([]), null);
});

test("analyzeCategoryTrends", () => {
  const out = Object.fromEntries(analyzeCategoryTrends(makeTransactions()).map((r) => [r.category, r]));
  assert.deepEqual(Object.keys(out).sort(), ["Dining", "Groceries"]);
  assert.ok(Math.abs(out.Groceries.pctChange - 50) < 1e-9);
  assert.equal(out.Groceries.trend, "Up");
  assert.ok(Math.abs(out.Dining.pctChange - -20) < 1e-9);
  assert.equal(out.Dining.trend, "Down");
});

test("calculateExpectedBillsByMonth respects frequency and first due", () => {
  const bills = [
    { name: "Internet", amount: 300, frequency: "monthly" },
    { name: "Insurance", amount: 900, frequency: "quarterly", first_due: "2026-02-01" },
    { name: "Streaming", amount: 1200, frequency: "annual", first_due: "2026-03-01" },
  ];
  const out = Object.fromEntries(calculateExpectedBillsByMonth(bills, "2026-01", 6).map((r) => [r.month, r.expected]));
  assert.deepEqual(out, {
    "2026-01": 300,
    "2026-02": 1200, // internet + insurance
    "2026-03": 1500, // internet + streaming
    "2026-04": 300,
    "2026-05": 1200, // internet + insurance
    "2026-06": 300,
  });
});

test("autoTagBills matches on any name word", () => {
  const bills = [{ name: "Home Insurance", amount: 100, frequency: "annual" }];
  assert.deepEqual(autoTagBills(["HOME INSURANCE 2026", "Insurance payment", "Netto"], bills), {
    "HOME INSURANCE 2026": "Bills",
    "Insurance payment": "Bills",
  });
  assert.deepEqual(autoTagBills(["anything"], []), {});
});

test("monthlyBudgetComparison", () => {
  const rows = [...makeTransactions(), tx("2026-10-20", "Netto refund", 200, "Groceries", "Expense", "Common")];
  const { comparison, byAccount } = monthlyBudgetComparison(rows, { Groceries: 2500, Dining: 450 });
  const got = Object.fromEntries(comparison.map((r) => [`${r.month}|${r.category}`, [r.actual, r.budget, r.overUnder]]));
  assert.deepEqual(got["2026-09|Groceries"], [2000, 2500, 500]);
  assert.deepEqual(got["2026-09|Dining"], [500, 450, -50]);
  // October groceries: 3000 spent, 200 refunded.
  assert.deepEqual(got["2026-10|Groceries"], [2800, 2500, -300]);
  // Categories without a budget compare against 0.
  assert.deepEqual(got["2026-10|"], [100, 0, -100]);
  assert.deepEqual(Object.fromEntries(byAccount.map((r) => [`${r.month}|${r.account}`, r.actual])), {
    "2026-09|Common": 2000,
    "2026-09|Personal": 500,
    "2026-10|Common": 2800,
    "2026-10|Personal": 500,
  });
  const commonOnly = monthlyBudgetComparison(rows, {}, "Common").comparison;
  assert.deepEqual([...new Set(commonOnly.map((r) => r.category))], ["Groceries"]);
});

test("expensesByCategory (used by the overview)", () => {
  const october = makeTransactions().filter((r) => r.date.startsWith("2026-10"));
  assert.deepEqual(expensesByCategory(october), [
    { category: "Groceries", amount: 3000 },
    { category: "Dining", amount: 400 },
    { category: "Uncategorized", amount: 100 },
  ]);
});

test("budgetCategories excludes transfers and salary", () => {
  assert.deepEqual(budgetCategories(makeTransactions(), { Pets: 200 }), ["Dining", "Groceries", "Pets"]);
});
