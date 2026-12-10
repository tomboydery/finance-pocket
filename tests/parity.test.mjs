// The JavaScript port must give the same answers as the Python originals.
// Expected values come from tools/make_fixtures.py (synthetic data).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as core from "../js/core.js";
import { parseBankExport } from "../js/csv.js";

const fixtures = JSON.parse(readFileSync(new URL("./fixtures/parity.json", import.meta.url), "utf8"));
const CENT = 1e-6;

function close(actual, expected, path) {
  if (typeof expected === "number") {
    assert.ok(Math.abs(actual - expected) <= CENT * Math.max(1, Math.abs(expected)), `${path}: ${actual} != ${expected}`);
  } else if (Array.isArray(expected)) {
    assert.equal(actual.length, expected.length, `${path}: length`);
    expected.forEach((e, i) => close(actual[i], e, `${path}[${i}]`));
  } else if (expected && typeof expected === "object") {
    for (const key of Object.keys(expected)) close(actual[key], expected[key], `${path}.${key}`);
  } else {
    assert.equal(actual, expected, path);
  }
}

for (const c of fixtures.cases) {
  test(`parity: transaction set ${c.seed} (${c.rows.length} rows)`, () => {
    for (const s of c.suggestions) assert.equal(core.suggestCategory(s.description), s.category, s.description);
    for (const r of c.rows) assert.equal(core.suggestTransactionType(r.category, r.account, r.amount), r.type, r.description);

    close(core.monthlyCashflowSummary(c.rows), c.summary, "summary");
    close(core.cashflowSankeyData(c.rows, 4), c.sankey, "sankey");
    close(core.analyzeCategoryTrends(c.rows), c.trends, "trends");

    const { comparison, byAccount } = core.monthlyBudgetComparison(c.rows, c.budgets);
    close(comparison, c.comparison, "comparison");
    close(byAccount, c.byAccount, "byAccount");
    close(core.monthlyBudgetComparison(c.rows, c.budgets, "Common").comparison, c.comparisonCommon, "comparisonCommon");
  });
}

test("parity: expected bills by month", () => {
  for (const c of fixtures.bills.cases) {
    close(core.calculateExpectedBillsByMonth(fixtures.bills.bills, c.start, c.months), c.expected, `bills ${c.start}`);
  }
});

test("parity: auto-tag bills", () => {
  assert.deepEqual(core.autoTagBills(fixtures.autoTag.descriptions, fixtures.autoTag.bills), fixtures.autoTag.expected);
});

for (const c of fixtures.csv) {
  test(`parity: CSV ${c.name}`, () => {
    close(parseBankExport(c.text), c.rows, c.name);
  });
}
