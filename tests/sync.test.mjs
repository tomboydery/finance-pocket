// Sync files and merging. The merge cases match tests/test_sync.py in Finance-App.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { encryptBackup, decryptBackup, isEncrypted, mergeTransactions } from "../js/sync.js";
import { keyTransactions, makeBackup } from "../js/ledger.js";

const fixtures = JSON.parse(readFileSync(new URL("./fixtures/parity.json", import.meta.url), "utf8"));

test("keys match the Python app's, numbering identical same-day rows", () => {
  assert.deepEqual(keyTransactions(fixtures.keys.rows).map((r) => r.key), fixtures.keys.keys);
});

test("a file encrypted by the Python app decrypts here", async () => {
  const { password, backup, file } = fixtures.encrypted;
  assert.ok(isEncrypted(file));
  assert.deepEqual(await decryptBackup(file, password), backup);
  await assert.rejects(decryptBackup(file, "not-the-password"), /Wrong password/);
});

test("encrypt and decrypt round trip; tampering is detected", async () => {
  const backup = makeBackup([{ id: "a", date: "2026-10-01", amount: -1, description: "Netto æøå" }], { budgets: {} }, "2026-10-02T00:00:00.000Z");
  const file = await encryptBackup(backup, "correct horse", 100000);
  assert.equal(file.kdf.iterations, 100000);
  assert.ok(!JSON.stringify(file).includes("Netto"));
  assert.deepEqual(await decryptBackup(JSON.parse(JSON.stringify(file)), "correct horse"), backup);
  const tampered = { ...file, data: (file.data[0] === "A" ? "B" : "A") + file.data.slice(1) };
  await assert.rejects(decryptBackup(tampered, "correct horse"), /Wrong password|changed/);
  await assert.rejects(encryptBackup(backup, "short"), /at least 8/);
});

const row = (over) => ({
  id: over.key, date: "2026-10-01", description: "Cafe Nord", amount: -45, account: "Personal",
  category: "", type: "Expense", reviewed: false, updatedAt: "", ...over,
});

test("merge adds new rows and keeps both identical same-day rows", () => {
  const local = [row({ key: "Personal|2026-10-01|cafe nord|-45.00#1", category: "Dining", reviewed: true, updatedAt: "2026-10-02T10:00:00.000Z" })];
  const incoming = [
    row({ key: "Personal|2026-10-01|cafe nord|-45.00#1", category: "Dining", reviewed: true, updatedAt: "2026-10-02T09:00:00.000Z" }),
    row({ key: "Personal|2026-10-01|cafe nord|-45.00#2", category: "Dining", reviewed: true, updatedAt: "2026-10-02T09:00:00.000Z" }),
  ];
  const result = mergeTransactions(local, incoming);
  assert.deepEqual([result.added, result.updated, result.unchanged], [1, 0, 1]);
  assert.equal(result.changed[0].key, "Personal|2026-10-01|cafe nord|-45.00#2");
});

test("merge: the most recent reviewed edit wins; unreviewed never beats reviewed", () => {
  const key = "Common|2026-10-03|netto|-200.00#1";
  const reviewedOld = row({ key, category: "Groceries", reviewed: true, updatedAt: "2026-10-03T08:00:00.000Z" });
  const reviewedNew = row({ key, category: "Household", reviewed: true, updatedAt: "2026-10-04T08:00:00.000Z" });
  const unreviewedNewest = row({ key, category: "Dining", reviewed: false, updatedAt: "2026-10-05T08:00:00.000Z" });

  let r = mergeTransactions([reviewedOld], [reviewedNew]);
  assert.deepEqual([r.updated, r.changed[0].category, r.changed[0].updatedAt], [1, "Household", "2026-10-04T08:00:00.000Z"]);
  r = mergeTransactions([reviewedNew], [reviewedOld]);
  assert.deepEqual([r.updated, r.unchanged], [0, 1]);
  r = mergeTransactions([reviewedOld], [unreviewedNewest]);
  assert.deepEqual([r.updated, r.unchanged], [0, 1]);
  // A reviewed category replaces an unreviewed suggestion, whatever the times.
  r = mergeTransactions([unreviewedNewest], [reviewedOld]);
  assert.deepEqual([r.updated, r.changed[0].category, r.changed[0].reviewed], [1, "Groceries", true]);
});

test("merge computes keys for rows stored without one", () => {
  const local = [{ id: "x", date: "2026-10-01", description: "Netto", amount: -10, account: "Common", category: "Groceries", type: "Expense", reviewed: true }];
  const incoming = [row({ key: "Common|2026-10-01|netto|-10.00#1", description: "Netto", amount: -10, account: "Common", category: "Groceries", reviewed: true })];
  const r = mergeTransactions(local, incoming);
  assert.deepEqual([r.added, r.unchanged], [0, 1]);
});
