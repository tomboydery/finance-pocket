// Periods for the Overview, Transactions and Budget tabs: an ISO week, a month or a year.
// Keys: "2026-W51" (ISO week, Monday to Sunday), "2026-12" (month), "2026" (year).
// Budgets are monthly; for a week or a year they are scaled (see budgetFactor).

import { validRows, monthlyCashflowSummary, cashflowTransactions, budgetTransactions, expensesByCategory } from "./core.js";
import { dailyCloses } from "./mortgage.js";

export const KINDS = ["week", "month", "year"];

const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const utc = (text) => {
  const [y, m, d] = text.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const addDays = (d, n) => new Date(d.getTime() + n * 86400000);

/** ISO week of a date (YYYY-MM-DD): { year, week }. The week's Thursday decides the year. */
export function isoWeek(dateText) {
  const d = utc(dateText);
  const thursday = addDays(d, 3 - ((d.getUTCDay() + 6) % 7));
  const year = thursday.getUTCFullYear();
  const week = 1 + Math.floor((thursday - Date.UTC(year, 0, 1)) / (7 * 86400000));
  return { year, week };
}

export function kindOf(key) {
  if (/^\d{4}-W\d{2}$/.test(key)) return "week";
  if (/^\d{4}-\d{2}$/.test(key)) return "month";
  if (/^\d{4}$/.test(key)) return "year";
  return null;
}

/** The key of the period of `kind` that a date falls in. */
export function periodOf(dateText, kind) {
  if (kind === "year") return dateText.slice(0, 4);
  if (kind === "week") {
    const { year, week } = isoWeek(dateText);
    return `${year}-W${pad(week)}`;
  }
  return dateText.slice(0, 7);
}

/** First and last day of a period, as YYYY-MM-DD. */
export function periodRange(key) {
  const kind = kindOf(key);
  if (kind === "year") return { start: `${key}-01-01`, end: `${key}-12-31` };
  if (kind === "month") {
    const [y, m] = key.split("-").map(Number);
    return { start: `${key}-01`, end: iso(new Date(Date.UTC(y, m, 0))) };
  }
  const [y, w] = key.split("-W").map(Number);
  // Week 1 holds 4 January; weeks start on Monday.
  const jan4 = new Date(Date.UTC(y, 0, 4));
  const monday = addDays(jan4, -((jan4.getUTCDay() + 6) % 7) + (w - 1) * 7);
  return { start: iso(monday), end: iso(addDays(monday, 6)) };
}

/** The period just before (shift -1) or after (+1). */
export function shiftPeriod(key, shift) {
  const kind = kindOf(key);
  if (kind === "year") return String(Number(key) + shift);
  if (kind === "month") {
    const [y, m] = key.split("-").map(Number);
    const t = y * 12 + (m - 1) + shift;
    return `${Math.floor(t / 12)}-${pad((t % 12) + 1)}`;
  }
  return periodOf(iso(addDays(utc(periodRange(key).start), 7 * shift)), "week");
}

/** Periods with transactions, newest first. */
export function periodsWithData(rows, kind) {
  return [...new Set(rows.map((r) => periodOf(r.date, kind)))].sort().reverse();
}

export const inPeriod = (rows, key) => {
  const { start, end } = periodRange(key);
  return rows.filter((r) => r.date >= start && r.date <= end);
};

/** Rows of the period up to `until` (YYYY-MM-DD) — for "so far" comparisons. */
const inRange = (rows, start, end) => rows.filter((r) => r.date >= start && r.date <= end);

const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTHS_SHORT = MONTHS_LONG.map((m) => m.slice(0, 3));
const dayMonth = (text) => {
  const [, m, d] = text.split("-").map(Number);
  return `${d} ${MONTHS_SHORT[m - 1]}`;
};

/**
 * A label for a period. style "long": "December 2026", "Week 51, 2026 (14–20 Dec)", "2026";
 * "short": "Dec", "W51", "2026"; "picker": "Dec 2026", "W51 · 14 Dec" (its Monday), "2026" (+ " so far" for the current year).
 */
export function periodLabel(key, style = "long", today = new Date()) {
  const kind = kindOf(key);
  const thisYear = String(today.getFullYear());
  if (kind === "year") return style === "short" ? key : key === thisYear && style !== "plain" ? `${key} so far` : key;
  if (kind === "month") {
    const [y, m] = key.split("-").map(Number);
    if (style === "short") return MONTHS_SHORT[m - 1];
    if (style === "picker") return `${MONTHS_SHORT[m - 1]} ${y}`;
    return `${MONTHS_LONG[m - 1]} ${y}`;
  }
  const [y, w] = key.split("-W");
  const { start, end } = periodRange(key);
  const span = start.slice(5, 7) === end.slice(5, 7) ? `${Number(start.slice(8))}–${dayMonth(end)}` : `${dayMonth(start)}–${dayMonth(end)}`;
  if (style === "short") return `W${Number(w)}`;
  if (style === "picker") return `W${Number(w)} · ${dayMonth(start)}`;
  return `Week ${Number(w)}, ${y} (${span})`;
}

/** Income, spending, net and savings rate for a period (the months' figures added up). */
export function periodSummary(rows, key) {
  const months = monthlyCashflowSummary(inPeriod(rows, key));
  const income = months.reduce((s, m) => s + m.income, 0);
  const expenses = months.reduce((s, m) => s + m.expenses, 0);
  const net = income - expenses;
  return { period: key, income, expenses, net, savingsRate: income > 0 ? (net / income) * 100 : 0 };
}

/** The income and spending transactions behind periodSummary, newest first. */
export function periodCashflowTransactions(rows, key) {
  const within = inPeriod(rows, key);
  const months = [...new Set(within.map((r) => r.date.slice(0, 7)))];
  const out = { income: [], spending: [] };
  for (const m of months) {
    const t = cashflowTransactions(within, m);
    out.income.push(...t.income);
    out.spending.push(...t.spending);
  }
  const newestFirst = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : Math.abs(b.amount) - Math.abs(a.amount));
  out.income.sort(newestFirst);
  out.spending.sort(newestFirst);
  return out;
}

/**
 * How many monthly budgets a period gets: a month 1; a week 12 ÷ 52 (its share of a
 * year of monthly budgets); a past year 12; the current year the months so far,
 * counting this month (so its spending so far is compared with its budgets so far).
 */
export function budgetFactor(key, today = new Date()) {
  const kind = kindOf(key);
  if (kind === "week") return 12 / 52;
  if (kind === "year") return Number(key) === today.getFullYear() ? today.getMonth() + 1 : 12;
  return 1;
}

/** In words, how the monthly budgets were turned into budgets for the period (empty for a month). */
export function budgetFactorNote(key, today = new Date()) {
  const kind = kindOf(key);
  if (kind === "week") return "A week's share of the monthly budgets (× 12 ÷ 52).";
  if (kind !== "year") return "";
  const n = budgetFactor(key, today);
  return n === 12 ? "Monthly budgets × 12." : `Monthly budgets × ${n} (January to ${MONTHS_LONG[n - 1]}).`;
}

/**
 * Budget against actual per category for a period. budgets are monthly and are
 * multiplied by budgetFactor. Returns { comparison: [{category, actual, budget, overUnder}], byAccount: [{account, actual}] }.
 */
export function periodBudgetComparison(rows, budgets, key, scope = "All", today = new Date()) {
  const factor = budgetFactor(key, today);
  // As monthlyBudgetComparison, over the whole period: "Expense"-type rows, the absolute value
  // of each category's net amount (refunds reduce it). For a month the result is the same.
  const expense = validRows(inPeriod(rows, key)).filter((r) => String(r.type ?? "") === "Expense" && (scope === "All" || String(r.account ?? "") === scope));
  const net = (keyFn) => {
    const totals = new Map();
    for (const r of expense) totals.set(keyFn(r), (totals.get(keyFn(r)) || 0) + r.amount);
    return totals;
  };
  const round = (x) => Math.round(x * 100) / 100;
  return {
    comparison: [...net((r) => String(r.category ?? "")).entries()].map(([category, amount]) => {
      const actual = round(Math.abs(amount));
      const budget = round((Number((budgets || {})[category]) || 0) * factor);
      return { category, actual, budget, overUnder: round(budget - actual) };
    }),
    byAccount: [...net((r) => String(r.account ?? "")).entries()]
      .map(([account, amount]) => ({ account, actual: round(Math.abs(amount)) }))
      .sort((a, b) => (a.account < b.account ? -1 : a.account > b.account ? 1 : 0)),
  };
}

/** The transactions behind one category of periodBudgetComparison, newest first. */
export function periodBudgetTransactions(rows, key, category, scope = "All") {
  const within = inPeriod(rows, key);
  const months = [...new Set(within.map((r) => r.date.slice(0, 7)))];
  return months.flatMap((m) => budgetTransactions(within, m, category, scope)).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.amount - b.amount));
}

/**
 * Spending per category in a period against the period before. For the current year
 * the comparison is with the same dates last year (1 January to the same day), so
 * "so far" is compared with "so far". Returns rows with category, latest, previous,
 * pctChange (null without a previous amount) and trend ("Up" / "Down" / "Flat").
 */
export function periodCategoryChanges(rows, key, today = new Date()) {
  const { start, end } = periodRange(key);
  const todayText = iso(new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())));
  let current;
  let previous;
  if (kindOf(key) === "year" && todayText >= start && todayText <= end) {
    current = inRange(rows, start, todayText);
    const lastYear = String(Number(key) - 1);
    previous = inRange(rows, `${lastYear}-01-01`, `${lastYear}${todayText.slice(4)}`);
  } else {
    current = inPeriod(rows, key);
    previous = inPeriod(rows, shiftPeriod(key, -1));
  }
  const now = new Map(expensesByCategory(current).map((c) => [c.category, c.amount]));
  const before = new Map(expensesByCategory(previous).map((c) => [c.category, c.amount]));
  return [...now.entries()]
    .filter(([category]) => before.has(category))
    .map(([category, latest]) => {
      const prev = before.get(category);
      const pctChange = prev > 0 ? ((latest - prev) / prev) * 100 : null;
      const trend = Math.abs(latest - prev) < 0.5 ? "Flat" : latest > prev ? "Up" : "Down";
      return { category, latest, previous: prev, pctChange, trend };
    })
    .sort((a, b) => (b.pctChange ?? 0) - (a.pctChange ?? 0));
}

/** A label for what a period is compared with in periodCategoryChanges. */
export function comparedWithLabel(key, today = new Date()) {
  const kind = kindOf(key);
  if (kind === "year") return String(today.getFullYear()) === key ? `the same dates in ${Number(key) - 1}` : String(Number(key) - 1);
  if (kind === "week") return "the week before";
  return "the month before";
}

/**
 * How much an account's balance changed over a period: the balance after its
 * latest transaction up to the period's end, minus the balance at the end of
 * the period before (for the current period, a rolling figure to date). Days
 * with several transactions use the day's closing balance, whatever their order.
 * With no history before the period, it starts from the balance before the
 * first transaction. Returns { opening, openingDate, closing, closingDate,
 * change, fromLimit } or null when the account has no balances up to the
 * period's end. openingDate is the day of the opening balance ("" when it is
 * the balance before the first transaction).
 *
 * A credit line opened within the history starts at 0 and is then drawn; with
 * its creditLimit given, it counts from fully drawn (-creditLimit) instead, so
 * the draw-down is not counted as negative saving (fromLimit true).
 */
export function periodBalanceChange(rows, key, account = "Offset", creditLimit = 0) {
  const closes = dailyCloses(rows, account);
  const { start, end } = periodRange(key);
  const upToEnd = closes.filter((c) => c.date <= end);
  if (!upToEnd.length) return null;
  const last = upToEnd[upToEnd.length - 1];
  const before = upToEnd.filter((c) => c.date < start);
  const round2 = (n) => Math.round(n * 100) / 100;
  let opening;
  let openingDate;
  if (before.length) {
    opening = before[before.length - 1].close;
    openingDate = before[before.length - 1].date;
  } else {
    const first = upToEnd[0];
    opening = round2(first.close - first.net);
    openingDate = "";
  }
  const limit = Number(creditLimit) || 0;
  const fromLimit = !openingDate && limit > 0 && Math.abs(opening) < 0.005;
  if (fromLimit) opening = -limit;
  return { opening, openingDate, closing: last.close, closingDate: last.date, change: round2(last.close - opening), fromLimit };
}
