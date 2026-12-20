import test from "node:test";
import assert from "node:assert/strict";
import { prepareImport, withCategory, makeBackup, readBackup, billsFromSettingsFile } from "../js/ledger.js";

const parsed = [
  { date: "2026-10-01", description: "Netto", amount: -100, balance: null, currency: "DKK" },
  { date: "2026-10-01", description: "Cafe Nord", amount: -45, balance: null, currency: "DKK" },
  { date: "2026-10-01", description: "Cafe Nord", amount: -45, balance: null, currency: "DKK" },
  { date: "2026-10-02", description: "Salary Example Corp", amount: 30000, balance: null, currency: "DKK" },
];

test("prepareImport suggests categories and types", () => {
  const { added, skipped } = prepareImport(parsed, "Personal");
  assert.equal(skipped, 0);
  assert.deepEqual(added.map((r) => [r.category, r.type, r.reviewed]), [
    ["Groceries", "Expense", false],
    ["Dining", "Expense", false],
    ["Dining", "Expense", false],
    ["Salary", "Income", false],
  ]);
  assert.equal(new Set(added.map((r) => r.id)).size, 4);
});

test("re-importing an overlapping export adds only new rows, keeping same-day duplicates", () => {
  const first = prepareImport(parsed.slice(0, 2), "Personal").added;
  const { added, skipped } = prepareImport(parsed, "Personal", first);
  assert.equal(skipped, 2);
  // The second identical coffee is new; the first was already stored.
  assert.deepEqual(added.map((r) => r.description), ["Cafe Nord", "Salary Example Corp"]);
  // The same rows in another account are not duplicates.
  assert.equal(prepareImport(parsed, "Common", first).added.length, 4);
});

test("withCategory re-derives the type and marks reviewed", () => {
  const [row] = prepareImport(parsed, "Offset").added;
  assert.equal(row.type, "Savings");
  const moved = withCategory(row, "Transfer");
  assert.equal(moved.type, "Transfer");
  assert.equal(moved.reviewed, true);
});

test("backups round-trip and malformed files are refused", () => {
  const { added } = prepareImport(parsed, "Personal");
  const backup = JSON.parse(JSON.stringify(makeBackup(added, { budgets: { Groceries: 100 } }, "2026-10-03T00:00:00Z")));
  const restored = readBackup(backup);
  assert.deepEqual(restored.transactions, added);
  assert.deepEqual(restored.settings, { budgets: { Groceries: 100 } });
  assert.throws(() => readBackup({ hello: 1 }), /not a Finance Pocket backup/);
  assert.throws(() => readBackup({ ...backup, transactions: [{ id: "x", date: "1-1-2026", amount: 1 }] }), /malformed/);
});

test("billsFromSettingsFile reads only the bills", () => {
  const file = {
    property: { address: "Eksempelvej 1" },
    fixed_bills: [
      { name: "Internet", amount: "299", frequency: "monthly", account: "Common", first_due: "" },
      { name: "Insurance", amount: 1500, frequency: "Annual", first_due: "2026-03-01" },
      { name: "", amount: 5 },
    ],
  };
  assert.deepEqual(billsFromSettingsFile(file), [
    { name: "Internet", amount: 299, frequency: "monthly", account: "Common", first_due: "" },
    { name: "Insurance", amount: 1500, frequency: "annual", account: "", first_due: "2026-03-01" },
  ]);
  assert.throws(() => billsFromSettingsFile({}), /No fixed_bills/);
});

test("the sync file carries the Datafordeler key block only when there is one", () => {
  const mb = makeBackup;
  assert.equal("datafordeler" in mb([], {}, "2026-12-01T00:00:00.000Z"), false);
  assert.deepEqual(mb([], {}, "2026-12-01T00:00:00.000Z", null, null, null, { key: "key-a", updatedAt: "" }).datafordeler, { key: "key-a", updatedAt: "" });
});
