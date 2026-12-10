// Importing parsed bank rows into the ledger (pure, testable).
import { suggestCategory, suggestTransactionType } from "./core.js";

const baseKey = (row, account) => [account, row.date, row.description.trim().toLowerCase(), row.amount.toFixed(2)].join("|");

/**
 * Keys that identify a transaction. Identical rows on the same day (two coffees)
 * are told apart by their order, so re-importing an overlapping export adds
 * only the rows not already stored.
 */
function withOccurrenceKeys(rows, accountOf) {
  const seen = new Map();
  return rows.map((row) => {
    const base = baseKey(row, accountOf(row));
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return [`${base}#${n}`, row];
  });
}

/** Copies of the rows, each with its key (stored keys are kept, missing ones computed). */
export function keyTransactions(rows) {
  const computed = withOccurrenceKeys(rows, (r) => r.account);
  return computed.map(([key, row]) => (row.key ? { ...row } : { ...row, key }));
}

/**
 * New ledger rows from a parsed export for one account. Each gets a suggested
 * category and type and is marked unreviewed; rows already stored are skipped.
 */
export function prepareImport(parsedRows, account, existingRows = [], now = Date.now()) {
  const existingKeys = new Set(keyTransactions(existingRows.filter((r) => r.account === account)).map((r) => r.key));
  const updatedAt = new Date(now).toISOString();
  const added = [];
  let skipped = 0;
  for (const [key, row] of withOccurrenceKeys(parsedRows, () => account)) {
    if (existingKeys.has(key)) {
      skipped++;
      continue;
    }
    const category = suggestCategory(row.description);
    added.push({
      id: `${now.toString(36)}-${added.length.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      key,
      date: row.date,
      description: row.description,
      amount: row.amount,
      balance: row.balance ?? null,
      currency: row.currency || "DKK",
      account,
      category,
      type: suggestTransactionType(category, account, row.amount),
      reviewed: false,
      updatedAt,
    });
  }
  return { added, skipped };
}

/** Apply a category to a row and re-derive its type, as the review table does. */
export function withCategory(row, category, updatedAt = new Date().toISOString()) {
  return { ...row, category, type: suggestTransactionType(category, row.account, row.amount), reviewed: true, updatedAt };
}

const BACKUP_FORMAT = "finance-pocket-backup";

/** A backup or sync file. Comparable sales travel at the top level, as the desktop app reads them. */
export function makeBackup(transactions, settings, exportedAt = new Date().toISOString(), comps = null) {
  const backup = { format: BACKUP_FORMAT, version: 1, exportedAt, settings, transactions };
  if (comps) backup.comps = comps;
  return backup;
}

/** Validate a backup before it replaces anything; throws with a readable message. */
export function readBackup(data) {
  if (!data || data.format !== BACKUP_FORMAT) throw new Error("This is not a Finance Pocket backup file.");
  if (data.version !== 1) throw new Error(`Unsupported backup version ${data.version}.`);
  if (!Array.isArray(data.transactions)) throw new Error("The backup has no transaction list.");
  for (const t of data.transactions) {
    if (typeof t.id !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(t.date) || typeof t.amount !== "number") {
      throw new Error("The backup contains a malformed transaction.");
    }
  }
  // Older files have no comps; malformed ones are skipped when merged.
  const comps = Array.isArray(data.comps) ? data.comps.filter((c) => c && typeof c === "object") : [];
  return { transactions: data.transactions, settings: data.settings || {}, comps };
}

/** Bills from a Finance-App personal_settings.json, or from a plain list. */
export function billsFromSettingsFile(data) {
  const list = Array.isArray(data) ? data : data && data.fixed_bills;
  if (!Array.isArray(list)) throw new Error("No fixed_bills list found in this file.");
  return list
    .filter((b) => b && String(b.name || "").trim())
    .map((b) => ({
      name: String(b.name).trim(),
      amount: Number(b.amount) || 0,
      frequency: ["monthly", "quarterly", "annual"].includes(String(b.frequency).toLowerCase())
        ? String(b.frequency).toLowerCase()
        : "monthly",
      account: String(b.account || ""),
      first_due: String(b.first_due || ""),
    }));
}
