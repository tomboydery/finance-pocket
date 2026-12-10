// Netted categories (hand-checked values). "Work" stands in for a category such as
// one employer's expenses and reimbursements.
import test from "node:test";
import assert from "node:assert/strict";
import { applyNetting, monthlyCashflowSummary, expensesByCategory, monthlyBudgetComparison } from "../js/core.js";

const rules = [{ category: "Work", reportAs: "Entertainment" }];
const rows = [
  { id: "1", date: "2026-11-02", account: "Personal", category: "Salary", type: "Income", amount: 30000 },
  { id: "2", date: "2026-11-05", account: "Personal", category: "Work", type: "Expense", amount: -2400 },
  { id: "3", date: "2026-11-12", account: "Personal", category: "Work", type: "Expense", amount: -1100.5 },
  { id: "4", date: "2026-11-20", account: "Personal", category: "Work", type: "Income", amount: 3000 },
  { id: "5", date: "2026-11-21", account: "Personal", category: "Entertainment", type: "Expense", amount: -300 },
  { id: "6", date: "2026-12-03", account: "Personal", category: "Work", type: "Expense", amount: -500 },
  { id: "7", date: "2026-12-15", account: "Personal", category: "Work", type: "Income", amount: 800 },
  { id: "8", date: "2026-12-16", account: "Common", category: "Work", type: "Expense", amount: -200 },
  { id: "9", date: "2026-12-17", account: "Common", category: "Work", type: "Income", amount: 200 },
];

test("money in and out of a netted category become one row per account and month", () => {
  const out = applyNetting(rows, rules);
  const net = out.filter((r) => r.netOf);
  // November, Personal: -2400 - 1100.50 + 3000 = -500.50, a cost on you
  // December, Personal: -500 + 800 = +300, a gain; December, Common: -200 + 200 = 0, nothing
  assert.deepEqual(
    net.map((r) => [r.account, r.date, r.amount, r.category, r.type, r.netOf.length]),
    [
      ["Personal", "2026-11-20", -500.5, "Entertainment", "Expense", 3],
      ["Personal", "2026-12-15", 300, "Entertainment", "Income", 2],
    ],
  );
  assert.ok(!out.some((r) => r.category === "Work"));
  assert.equal(out.filter((r) => !r.netOf).length, 2); // salary and the ordinary Entertainment row
});

test("the Overview and Budget figures use the net", () => {
  const netted = applyNetting(rows, rules);
  const nov = monthlyCashflowSummary(netted).find((m) => m.month === "2026-11");
  // Income is only the salary (the 3000 reimbursement is netted away); spending 500.50 + 300 = 800.50
  assert.equal(nov.income, 30000);
  assert.equal(nov.expenses, 800.5);
  assert.deepEqual(expensesByCategory(netted.filter((r) => r.date.startsWith("2026-11"))), [{ category: "Entertainment", amount: 800.5 }]);
  const dec = monthlyCashflowSummary(netted).find((m) => m.month === "2026-12");
  assert.equal(dec.income, 300); // the net gain counts as income
  assert.equal(dec.expenses, 0);
  const budget = monthlyBudgetComparison(netted, { Entertainment: 1000 }, "Personal").comparison.find((r) => r.month === "2026-11");
  assert.deepEqual(budget, { month: "2026-11", category: "Entertainment", actual: 800.5, budget: 1000, overUnder: 199.5 });
});

test("without rules nothing changes", () => {
  assert.equal(applyNetting(rows, []), rows);
  assert.equal(applyNetting(rows, [{ category: "Work", reportAs: "" }]), rows);
});
