// The transactions behind the Overview tiles (hand-checked values).
import test from "node:test";
import assert from "node:assert/strict";
import { cashflowTransactions, monthlyCashflowSummary } from "../js/core.js";

const rows = [
  { date: "2026-11-01", account: "Personal", category: "Salary", type: "Income", amount: 32000 },
  { date: "2026-11-02", account: "Personal", category: "Transfer", type: "Transfer", amount: 5000 }, // own money moved: not income
  { date: "2026-11-02", account: "Common", category: "Transfer", type: "Transfer", amount: -5000 }, // not spending
  { date: "2026-11-05", account: "Personal", category: "Groceries", type: "Expense", amount: -650.5 },
  { date: "2026-11-09", account: "Personal", category: "Groceries", type: "Expense", amount: 49.5 }, // refund: income, as in the summary
  { date: "2026-11-12", account: "Common", category: "", type: "Expense", amount: -1200 }, // uncategorized still counts
  { date: "2026-11-15", account: "Personal", category: "Salary", type: "Income", amount: -100 }, // salary correction: not spending
  { date: "2026-10-30", account: "Personal", category: "Groceries", type: "Expense", amount: -999 }, // other month
];

test("the tiles' transactions add up to the month's income and spending", () => {
  const { income, spending } = cashflowTransactions(rows, "2026-11");
  // income: 32000 + 49.5 = 32049.5; spending: 650.5 + 1200 = 1850.5
  assert.deepEqual(income.map((r) => r.amount), [49.5, 32000]);
  assert.deepEqual(spending.map((r) => r.amount), [-1200, -650.5]);
  const sum = (xs) => xs.reduce((s, r) => s + r.amount, 0);
  const nov = monthlyCashflowSummary(rows).find((m) => m.month === "2026-11");
  assert.equal(sum(income), nov.income);
  assert.equal(Math.abs(sum(spending)), nov.expenses);
  assert.equal(nov.net, 32049.5 - 1850.5);
});
