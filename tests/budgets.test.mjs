// Per-account budgets (hand-checked values).
import test from "node:test";
import assert from "node:assert/strict";
import { budgetsForScope, hasAccountBudgets, monthlyBudgetComparison } from "../js/core.js";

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
