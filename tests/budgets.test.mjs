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

// ---------- budgets in the sync file (same cases as Finance-App tests/test_budget_store.py) ----------
import { budgetsBlock, readBudgetsBlock, incomingBudgetsWin, makeBackup, readBackup, billsBlock, cleanBills, incomingBillsWin } from "../js/ledger.js";

test("the budgets block is cleaned and travels in the sync file", () => {
  const block = budgetsBlock({
    budgets: { Groceries: 3000, " Dining ": "800.456", Empty: 0, Bad: "x", Minus: -5 },
    accountBudgets: { Common: { Groceries: 4000 }, Offset: { Dining: 0 } },
    savingsGoal: 6000,
    budgetsUpdatedAt: "2026-12-01T10:00:00.000Z",
    theme: "dark",
  });
  assert.deepEqual(block, {
    updatedAt: "2026-12-01T10:00:00.000Z",
    categories: { Groceries: 3000, Dining: 800.46 },
    accounts: { Common: { Groceries: 4000 } },
    savingsGoal: 6000,
  });
  const backup = JSON.parse(JSON.stringify(makeBackup([], {}, "2026-12-18T00:00:00Z", null, block)));
  assert.deepEqual(readBackup(backup).budgets, block);
  assert.equal(readBackup(makeBackup([], {})).budgets, null);
  assert.equal(readBudgetsBlock({ budgets: [1, 2] }), null);
  assert.equal(budgetsBlock({ budgetsUpdatedAt: "not a time" }).updatedAt, "");
  // No goal received from the desktop yet: left out, so the desktop keeps its own.
  assert.equal("savingsGoal" in budgetsBlock({ budgets: { Groceries: 1 } }), false);
  assert.equal(readBudgetsBlock({ budgets: { categories: {} } }).savingsGoal, undefined);
});

test("the budgets changed last win", () => {
  const at = (updatedAt, categories = { Groceries: 3000 }) => ({ updatedAt, categories, accounts: {}, savingsGoal: 0 });
  const none = at("", {});
  assert.equal(incomingBudgetsWin(at("2026-12-01T10:00:00.000Z"), at("2026-12-02T09:00:00.000Z")), true);
  assert.equal(incomingBudgetsWin(at("2026-12-02T09:00:00.000Z"), at("2026-12-01T10:00:00.000Z")), false);
  assert.equal(incomingBudgetsWin(at("2026-12-01T10:00:00.000Z"), at("2026-12-01T10:00:00.000Z")), false);
  // Mixed formats: 10:00:00Z is later than 09:59:59.999Z.
  assert.equal(incomingBudgetsWin(at("2026-12-01T09:59:59.999Z"), at("2026-12-01T10:00:00Z")), true);
  // Never changed since syncing began: no time.
  assert.equal(incomingBudgetsWin(at(""), at("2026-12-01T10:00:00.000Z")), true);
  assert.equal(incomingBudgetsWin(at("2026-12-01T10:00:00.000Z"), at("")), false);
  assert.equal(incomingBudgetsWin(at(""), at("")), false);
  assert.equal(incomingBudgetsWin(none, at("")), true);
  assert.equal(incomingBudgetsWin(none, none), false);
  assert.equal(incomingBudgetsWin(at(""), null), false);
  // Budgets cleared on purpose (with a time) are not refilled by older ones.
  assert.equal(incomingBudgetsWin(at("2026-12-03T00:00:00.000Z", {}), at("2026-12-01T10:00:00.000Z")), false);
});

// ---------- fixed bills in the sync file (same cases as Finance-App tests/test_bill_store.py) ----------

test("bills are cleaned and travel in the sync file", () => {
  assert.deepEqual(
    cleanBills([
      { name: " Internet ", amount: "299.456", frequency: "Monthly", account: "Common", first_due: "" },
      { name: "Insurance", amount: 1500, frequency: "annual", account: "", first_due: "2026-03-01" },
      { name: "Free trial", amount: 0, frequency: "weekly" },
      { name: "", amount: 10 },
      { name: "Bad", amount: "x" },
      { name: "Refund", amount: -5 },
      { name: "Blank", amount: "" },
      null,
    ]),
    [
      { name: "Internet", amount: 299.46, frequency: "monthly", account: "Common", first_due: "" },
      { name: "Insurance", amount: 1500, frequency: "annual", account: "", first_due: "2026-03-01" },
      { name: "Free trial", amount: 0, frequency: "monthly", account: "", first_due: "" },
    ],
  );
  const block = billsBlock({ bills: [{ name: "Internet", amount: 299 }], billsUpdatedAt: "2026-12-01T10:00:00.000Z" });
  assert.deepEqual(block, { updatedAt: "2026-12-01T10:00:00.000Z", items: [{ name: "Internet", amount: 299, frequency: "monthly", account: "", first_due: "" }] });
  const backup = JSON.parse(JSON.stringify(makeBackup([], {}, "2026-12-18T00:00:00Z", null, null, block)));
  assert.deepEqual(readBackup(backup).bills, block);
  assert.equal(readBackup(makeBackup([], {})).bills, null);
});

test("the bill list changed last wins", () => {
  const at = (updatedAt, items = [{ name: "Internet", amount: 299, frequency: "monthly", account: "", first_due: "" }]) => ({ updatedAt, items });
  assert.equal(incomingBillsWin(at("2026-12-01T10:00:00.000Z"), at("2026-12-02T09:00:00.000Z")), true);
  assert.equal(incomingBillsWin(at("2026-12-02T09:00:00.000Z"), at("2026-12-01T10:00:00.000Z")), false);
  assert.equal(incomingBillsWin(at(""), at("2026-12-01T10:00:00.000Z")), true);
  assert.equal(incomingBillsWin(at("2026-12-01T10:00:00.000Z"), at("")), false);
  assert.equal(incomingBillsWin(at(""), at("")), false);
  assert.equal(incomingBillsWin(at("", []), at("")), true);
  assert.equal(incomingBillsWin(at("", []), at("", [])), false);
  assert.equal(incomingBillsWin(at(""), null), false);
  // All bills removed on purpose (with a time) are not refilled by an older list.
  assert.equal(incomingBillsWin(at("2026-12-03T00:00:00.000Z", []), at("2026-12-01T10:00:00.000Z")), false);
});
