// Per-account budgets (hand-checked values).
import test from "node:test";
import assert from "node:assert/strict";
import { budgetsForScope, budgetTransactions, hasAccountBudgets, monthlyBudgetComparison } from "../js/core.js";

test("without account budgets, every scope falls back sensibly", () => {
  const settings = { budgets: { Groceries: 3000 } };
  assert.equal(hasAccountBudgets(settings), false);
  assert.deepEqual(budgetsForScope(settings, "All"), { Groceries: 3000 });
  assert.deepEqual(budgetsForScope(settings, "Common"), {});
});

test("each account has its own budgets and All is their sum", () => {
  const settings = {
    budgets: { Groceries: 3000 }, // the old single set is no longer used once accounts have budgets
    accountBudgets: {
      Personal: { Groceries: 1500, Dining: 800 },
      Common: { Groceries: 4000.5, Bills: 2500 },
      Offset: {},
    },
  };
  assert.equal(hasAccountBudgets(settings), true);
  assert.deepEqual(budgetsForScope(settings, "Personal"), { Groceries: 1500, Dining: 800 });
  assert.deepEqual(budgetsForScope(settings, "Common"), { Groceries: 4000.5, Bills: 2500 });
  // 1500 + 4000.5 = 5500.5
  assert.deepEqual(budgetsForScope(settings, "All"), { Groceries: 5500.5, Dining: 800, Bills: 2500 });
  assert.deepEqual(budgetsForScope(settings, "Offset"), {});
});

test("an account's spending is compared with that account's budgets", () => {
  const rows = [
    { date: "2026-11-03", account: "Personal", category: "Groceries", type: "Expense", amount: -400 },
    { date: "2026-11-05", account: "Common", category: "Groceries", type: "Expense", amount: -1200 },
    { date: "2026-11-09", account: "Common", category: "Groceries", type: "Expense", amount: -300 },
  ];
  const settings = { accountBudgets: { Personal: { Groceries: 1500 }, Common: { Groceries: 4000 } } };
  const common = monthlyBudgetComparison(rows, budgetsForScope(settings, "Common"), "Common").comparison;
  assert.deepEqual(common, [{ month: "2026-11", category: "Groceries", actual: 1500, budget: 4000, overUnder: 2500 }]);
  const all = monthlyBudgetComparison(rows, budgetsForScope(settings, "All"), "All").comparison;
  assert.deepEqual(all, [{ month: "2026-11", category: "Groceries", actual: 1900, budget: 5500, overUnder: 3600 }]);
});

test("a budget row's transactions add up to its total", () => {
  const rows = [
    { date: "2026-11-03", account: "Personal", category: "Clothing", type: "Expense", amount: -1200 },
    { date: "2026-11-20", account: "Personal", category: "Clothing", type: "Expense", amount: -548 },
    { date: "2026-11-22", account: "Personal", category: "Clothing", type: "Expense", amount: 200 }, // refund
    { date: "2026-11-21", account: "Common", category: "Clothing", type: "Expense", amount: -999 }, // other account
    { date: "2026-10-30", account: "Personal", category: "Clothing", type: "Expense", amount: -50 }, // other month
    { date: "2026-11-25", account: "Personal", category: "Clothing", type: "Transfer", amount: -75 }, // not an expense
  ];
  const txs = budgetTransactions(rows, "2026-11", "Clothing", "Personal");
  assert.deepEqual(txs.map((t) => t.date), ["2026-11-22", "2026-11-20", "2026-11-03"]);
  // -1200 - 548 + 200 = -1548, the 1,548 kr. shown for the category
  const total = Math.abs(txs.reduce((s, t) => s + t.amount, 0));
  assert.equal(total, 1548);
  const row = monthlyBudgetComparison(rows, {}, "Personal").comparison.find((r) => r.month === "2026-11");
  assert.equal(row.actual, total);
  assert.equal(budgetTransactions(rows, "2026-11", "Clothing", "All").length, 4);
});
