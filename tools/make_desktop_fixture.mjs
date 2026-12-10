// Writes the phone-encrypted test file used by Finance-App tests/test_sync.py:
//   node tools/make_desktop_fixture.mjs /path/to/Finance-App/tests/fixtures/pocket_sync_encrypted.json
// Synthetic data only.
import { encryptBackup } from "../js/sync.js";
import { makeBackup } from "../js/ledger.js";
import { writeFileSync } from "node:fs";
const backup = makeBackup([
  { id: "p1", key: "Personal|2026-10-01|cafe nord|-45.00#1", date: "2026-10-01", description: "Cafe Nord", amount: -45, balance: null, currency: "DKK", account: "Personal", category: "Dining", type: "Expense", reviewed: true, updatedAt: "2026-10-02T09:00:00.000Z" },
  { id: "p2", key: "Personal|2026-10-01|cafe nord|-45.00#2", date: "2026-10-01", description: "Cafe Nord", amount: -45, balance: null, currency: "DKK", account: "Personal", category: "Dining", type: "Expense", reviewed: true, updatedAt: "2026-10-02T09:00:00.000Z" },
  { id: "p3", key: "Common|2026-10-03|føtex|-312.50#1", date: "2026-10-03", description: "Føtex", amount: -312.5, balance: 1000, currency: "DKK", account: "Common", category: "Groceries", type: "Expense", reviewed: false, updatedAt: "2026-10-03T09:00:00.000Z" },
], { budgets: { Groceries: 2500 } }, "2026-10-04T00:00:00.000Z");
const file = await encryptBackup(backup, "synthetic-pass-1", 100000);
const out = process.argv[2];
if (!out) throw new Error("Usage: node tools/make_desktop_fixture.mjs OUTPUT.json");
writeFileSync(out, JSON.stringify({ password: "synthetic-pass-1", backup, file }, null, 1) + "\n");
