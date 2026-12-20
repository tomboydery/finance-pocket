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
export function makeBackup(transactions, settings, exportedAt = new Date().toISOString(), comps = null, budgets = null, bills = null, datafordeler = null) {
  const backup = { format: BACKUP_FORMAT, version: 1, exportedAt, settings, transactions };
  if (comps) backup.comps = comps;
  if (budgets) backup.budgets = budgets;
  if (bills) backup.bills = bills;
  if (datafordeler) backup.datafordeler = datafordeler; // vurlookup.keySyncBlock; the file is encrypted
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
  // Older files have no budgets or bills block (null).
  return { transactions: data.transactions, settings: data.settings || {}, comps, budgets: readBudgetsBlock(data), bills: readBillsBlock(data) };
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

// ---------- budgets in the sync file ----------
// Kept in step with finance_core/budget_store.py in Finance-App.

const budgetAmount = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
};

function cleanBudgets(budgets) {
  const out = {};
  if (!budgets || typeof budgets !== "object" || Array.isArray(budgets)) return out;
  for (const [category, value] of Object.entries(budgets)) {
    const amount = budgetAmount(value);
    if (category.trim() && amount) out[category.trim()] = amount;
  }
  return out;
}

const stampTime = (stamp) => {
  const t = typeof stamp === "string" && stamp ? Date.parse(stamp) : NaN;
  return Number.isFinite(t) ? t : null;
};

/**
 * The budgets part of a sync file: the all-accounts set, each account's own set,
 * the monthly savings goal and when any of them last changed. The goal is set on
 * the desktop, so it is left out until this device has received one.
 */
export function budgetsBlock(settings) {
  const s = settings || {};
  const accounts = {};
  for (const [account, budgets] of Object.entries(s.accountBudgets || {})) {
    const clean = cleanBudgets(budgets);
    if (account.trim() && Object.keys(clean).length) accounts[account.trim()] = clean;
  }
  const block = {
    updatedAt: stampTime(s.budgetsUpdatedAt) === null ? "" : s.budgetsUpdatedAt,
    categories: cleanBudgets(s.budgets),
    accounts,
  };
  if (s.savingsGoal !== undefined && s.savingsGoal !== null) block.savingsGoal = budgetAmount(s.savingsGoal);
  return block;
}

/** The budgets in a decrypted sync file, cleaned; null when the file has none. */
export function readBudgetsBlock(data) {
  const b = data && data.budgets;
  if (!b || typeof b !== "object" || Array.isArray(b)) return null;
  return budgetsBlock({ budgetsUpdatedAt: b.updatedAt, budgets: b.categories, accountBudgets: b.accounts, savingsGoal: b.savingsGoal });
}

const hasBudgets = (block) => Object.keys(block.categories).length > 0 || Object.keys(block.accounts).length > 0 || (block.savingsGoal || 0) > 0;

/**
 * Whether an incoming set replaces this device's. The one changed last wins; a
 * set never changed since syncing began carries no time, so it gives way to a
 * timed one, and to any entries at all when this device has none.
 */
function incomingWins(local, incoming, hasAny) {
  if (!incoming) return false;
  const localTime = stampTime(local.updatedAt);
  const incomingTime = stampTime(incoming.updatedAt);
  if (incomingTime !== null && localTime !== null) return incomingTime > localTime;
  if (incomingTime !== null) return true;
  if (localTime !== null) return false;
  return !hasAny(local) && hasAny(incoming);
}

/** Whether incoming budgets replace this device's (see incomingWins). */
export const incomingBudgetsWin = (local, incoming) => incomingWins(local, incoming, hasBudgets);

// ---------- fixed bills in the sync file ----------
// Kept in step with finance_core/bill_store.py in Finance-App.

const BILL_FREQUENCIES = ["monthly", "quarterly", "annual"];

/** Bills with a name and an amount of 0 or more; other fields as text. */
export function cleanBills(bills) {
  if (!Array.isArray(bills)) return [];
  return bills
    .filter((b) => b && typeof b === "object" && String(b.name ?? "").trim() && Number.isFinite(Number(b.amount)) && Number(b.amount) >= 0 && b.amount !== "" && b.amount !== null)
    .map((b) => {
      const frequency = String(b.frequency ?? "").trim().toLowerCase();
      return {
        name: String(b.name).trim(),
        amount: Math.round(Number(b.amount) * 100) / 100,
        frequency: BILL_FREQUENCIES.includes(frequency) ? frequency : "monthly",
        account: String(b.account ?? "").trim(),
        first_due: String(b.first_due ?? "").trim(),
      };
    });
}

/** The fixed bills part of a sync file: the whole list and when it last changed. */
export function billsBlock(settings) {
  const s = settings || {};
  return { updatedAt: stampTime(s.billsUpdatedAt) === null ? "" : s.billsUpdatedAt, items: cleanBills(s.bills) };
}

/** The fixed bills in a decrypted sync file, cleaned; null when the file has none. */
export function readBillsBlock(data) {
  const b = data && data.bills;
  if (!b || typeof b !== "object" || Array.isArray(b)) return null;
  return billsBlock({ billsUpdatedAt: b.updatedAt, bills: b.items });
}

/** Whether incoming bills replace this device's (the list changed last wins). */
export const incomingBillsWin = (local, incoming) => incomingWins(local, incoming, (block) => block.items.length > 0);
