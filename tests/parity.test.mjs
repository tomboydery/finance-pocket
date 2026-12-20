// The JavaScript port must give the same answers as the Python originals.
// Expected values come from tools/make_fixtures.py (synthetic data).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as core from "../js/core.js";
import { parseBankExport } from "../js/csv.js";
import * as mortgage from "../js/mortgage.js";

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

// ---------- loans, valuation and LTV (finance_core/mortgage.py) ----------

const m = fixtures.mortgage;

test("parity: mortgage projections", () => {
  for (const p of m.projections) {
    close(mortgage.buildMortgageProjection(p.input), p.rows, `projection ${p.input.today}`);
  }
});

test("parity: overpayment scenarios", () => {
  for (const o of m.overpayments) {
    const out = mortgage.overpaymentScenario(...o.input);
    close(out.monthsSaved, o.monthsSaved, "monthsSaved");
    close(out.interestSaved, o.interestSaved, "interestSaved");
    if (o.newPayoffMonths !== undefined) close(out.newPayoffMonths, o.newPayoffMonths, "newPayoffMonths");
  }
});

test("parity: comps scoring, valuation, P(LTV<=80%) and keys", () => {
  for (const v of m.valuations) {
    const scored = mortgage.assessmentAdjustedScoring(v.comps);
    close(scored.map((s) => ({ premiumRatio: s.premiumRatio, matchAdjusted: s.matchAdjusted })), v.scoring, `scoring ${v.today}`);
    close(mortgage.estimateValueFromComps(v.comps, v.size, v.totalMortgage, v.stated, v.today, v.assessment, v.assessmentYear), v.expected, `valuation ${v.today}`);
    assert.deepEqual(v.comps.map((c) => mortgage.compKey(c.address, c.saleDate, c.salePrice)), v.keys);
  }
});

test("parity: offentlig vurdering paste (address keys, lines, matching)", () => {
  const v = m.vurdering;
  assert.deepEqual(v.addresses.map(mortgage.addressKey), v.keys);
  assert.deepEqual(mortgage.parseVurderingLines(v.text), v.parsed);
  const out = mortgage.applyVurderinger(v.addresses.map((address) => ({ address, salePrice: 1000000, assessment: null })), v.parsed.rows);
  assert.deepEqual(out.comps.map((c) => c.assessment), v.applied.assessments);
  assert.deepEqual(out.comps.map((c) => c.assessmentYear ?? null), v.applied.years);
  assert.equal(out.updated, v.applied.updated);
  assert.deepEqual(out.unmatched, v.applied.unmatched);
});

test("parity: Boliga paste", () => {
  for (const c of m.boliga.cases) {
    const out = mortgage.parseBoligaText(m.boliga.text, c.url, 0.8, c.defaultArea);
    assert.ok(out.ok, out.error);
    close(out.comps, c.comps, `boliga ${c.url}`);
  }
});

test("parity: offset balance from transactions", () => {
  for (const o of m.offsets) {
    const out = mortgage.estimateOffsetBalance(o.rows);
    close(out.suggestedBalance, o.suggestedBalance, "suggestedBalance");
    assert.equal(out.source, o.source);
  }
});

test("parity: scheduled annuity balances", () => {
  for (const c of m.schedules) {
    const [principal, rate, years, perYear, first, today] = c.input;
    const out = mortgage.scheduledBalance(principal, rate, years, perYear, first, today);
    close(out.balance, c.balance, `schedule ${first} ${today}`);
    assert.equal(out.made, c.made, `payments made ${first} ${today}`);
  }
});

test("parity: BoligPrioritet interest from daily Offset balances", () => {
  close(mortgage.dailyCloses(m.credit.rows), m.credit.closes, "closes");
  for (const c of m.credit.cases) {
    close(mortgage.monthlyCreditInterest(m.credit.rows, c.limit, c.rate, c.fee, c.basis, c.today), c.months, `credit ${c.today}`);
  }
});
