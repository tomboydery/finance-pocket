import {
  CATEGORY_KEYWORDS,
  TRANSACTION_TYPES,
  monthlyCashflowSummary,
  applyNetting,
  expensesByCategory,
  cashflowSankeyData,
  analyzeCategoryTrends,
  calculateExpectedBillsByMonth,
  budgetCategories,
  budgetsForScope,
  hasAccountBudgets,
  suggestTransactionType,
} from "./core.js";
import { parseBankExport } from "./csv.js";
import { prepareImport, withCategory, makeBackup, readBackup, billsFromSettingsFile, budgetsBlock, incomingBudgetsWin, billsBlock, incomingBillsWin } from "./ledger.js";
import { encryptBackup, decryptBackup, isEncrypted, mergeTransactions, MIN_PASSWORD_LENGTH } from "./sync.js";
import * as store from "./store.js";
import * as mortgage from "./mortgage.js";
import * as drive from "./drive.js";
import { demoExports, DEMO_BUDGETS } from "./demo.js";
import * as lock from "./lock.js";
import * as period from "./period.js";
import * as vurlookup from "./vurlookup.js";

const VERSION = "0.21.0";

const state = {
  transactions: [],
  comps: [],
  settings: { ...store.DEFAULT_SETTINGS },
  view: "overview",
  // The period shown on Overview, Transactions and Budget: a week ("2026-W51"), month ("2026-12") or year ("2026").
  periodKind: "month",
  period: "",
  txQuery: "",
  txFilter: "all",
  budgetScope: "All",
  persisted: false,
  // The sync password, kept in memory only until the app is closed.
  syncPassword: null,
  driveBusy: false,
  // Budget rows opened to show their transactions ("scope|month|category").
  openBudgetRows: new Set(),
};

// ---------- helpers ----------

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const kr0 = new Intl.NumberFormat("da-DK", { style: "currency", currency: "DKK", maximumFractionDigits: 0 });
const kr2 = new Intl.NumberFormat("da-DK", { style: "currency", currency: "DKK", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct0 = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
const money = (n) => kr0.format(Math.round(n));
const money2 = (n) => kr2.format(n);

const monthLabel = (ym, style = "long") => {
  if (!ym) return "";
  const [y, m] = ym.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-GB", { month: style, year: "numeric" });
};
const shortMonth = (ym) => {
  const [y, m] = ym.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-GB", { month: "short" });
};
const dayLabel = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
};
const todayText = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
};
/** Periods of the chosen length that have transactions, newest first. */
const periodsList = () => period.periodsWithData(state.transactions, state.periodKind);
const newestPeriod = () => periodsList()[0] || period.periodOf(todayText(), state.periodKind);
const pLabel = (key, style = "long") => period.periodLabel(key, style);
const toReview = () => state.transactions.filter((r) => !r.reviewed);
/** Transactions for the Overview and Budget figures, with netted categories combined (Settings). */
const reportRows = () => applyNetting(state.transactions, state.settings.netCategories || []);

/** The account chosen with the chips on Overview and Budget ("All" or an account name). */
function accountScope() {
  if (state.budgetScope !== "All" && !budgetAccounts().includes(state.budgetScope)) state.budgetScope = "All";
  return state.budgetScope;
}

/** The Overview's rows: every account, or the chosen one. */
const overviewRows = () => {
  const scope = accountScope();
  return scope === "All" ? reportRows() : reportRows().filter((r) => r.account === scope);
};

/** Account chips shared by Overview and Budget. */
const accountChips = (onBand = false) => `
    <div class="chips${onBand ? " on-band" : ""}" role="group" aria-label="Account" data-style="margin-bottom:12px">
      ${["All", ...budgetAccounts()].map((a) => `<button class="chip" data-scope="${esc(a)}" aria-pressed="${state.budgetScope === a}">${esc(a === "All" ? "All accounts" : a)}</button>`).join("")}
    </div>`;

function allCategories() {
  const set = new Set(Object.keys(CATEGORY_KEYWORDS));
  set.add("Bills");
  for (const r of state.transactions) if (r.category) set.add(r.category);
  for (const c of Object.keys(state.settings.budgets || {})) set.add(c);
  for (const b of Object.values(state.settings.accountBudgets || {})) for (const c of Object.keys(b || {})) set.add(c);
  return [...set].sort((a, b) => a.localeCompare(b));
}

let toastTimer;
function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 3500);
}

const sheet = () => $("#sheet");
function openSheet(html, onReady) {
  const dlg = sheet();
  dlg.innerHTML = `<div class="sheet-body"><div class="sheet-grip"></div>${html}</div>`;
  if (!dlg.open) dlg.showModal();
  onReady?.(dlg);
}
function closeSheet() {
  if (sheet().open) sheet().close();
}

function pickFile(input) {
  return new Promise((resolve) => {
    input.value = "";
    input.onchange = () => resolve(input.files[0] || null);
    input.click();
  });
}

async function saveSettings(patch) {
  state.settings = { ...state.settings, ...patch };
  await store.saveSettings(state.settings);
}

/** Save budgets the user changed, noting when, so the newest budgets win when syncing. */
const saveBudgets = (patch) => saveSettings({ ...patch, budgetsUpdatedAt: new Date().toISOString() });

/** Save the fixed bills the user changed, noting when, so the newest list wins when syncing. */
const saveBills = (bills) => saveSettings({ bills, billsUpdatedAt: new Date().toISOString() });

function applyTheme() {
  const theme = state.settings.theme;
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}

// ---------- navigation ----------

const TITLES = { overview: "Overview", transactions: "Transactions", budget: "Budget", home: "Home", settings: "Settings" };

function show(view) {
  state.view = view;
  document.body.dataset.view = view;
  for (const btn of document.querySelectorAll(".tabbar button")) {
    if (btn.dataset.view === view) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  }
  for (const section of document.querySelectorAll(".view")) section.hidden = section.id !== `view-${view}`;
  $("#view-title").textContent = TITLES[view];
  render();
  window.scrollTo(0, 0);
}

function renderMonthPicker() {
  const list = periodsList();
  if (!list.length) list.push(newestPeriod());
  if (!list.includes(state.period)) state.period = list[0];
  const select = $("#month-picker");
  select.innerHTML = list.map((k) => `<option value="${k}"${k === state.period ? " selected" : ""}>${esc(pLabel(k, "picker"))}</option>`).join("");
  for (const btn of document.querySelectorAll("[data-period-kind]")) btn.setAttribute("aria-pressed", String(btn.dataset.periodKind === state.periodKind));
  const hidden = state.view === "settings" || state.view === "home" || !state.transactions.length;
  $("#month-picker-wrap").hidden = hidden;
  document.body.classList.toggle("has-period-bar", !hidden);
}

/** Switch between week, month and year, staying at about the same point in time. */
function switchPeriodKind(kind) {
  if (!period.KINDS.includes(kind) || kind === state.periodKind) return;
  const { start, end } = period.periodRange(state.period || newestPeriod());
  const inside = state.transactions.map((r) => r.date).filter((d) => d >= start && d <= end).sort();
  state.periodKind = kind;
  state.period = period.periodOf(inside.at(-1) || end, kind);
  if (!periodsList().includes(state.period)) state.period = newestPeriod();
  render();
}

/** The page's security policy blocks style attributes in markup; set them through the DOM instead. */
function applyStyles(root = document) {
  for (const el of root.querySelectorAll("[data-style]")) {
    el.style.cssText = el.dataset.style;
    el.removeAttribute("data-style");
  }
}

function render() {
  renderMonthPicker();
  const n = toReview().length;
  const badge = $("#review-badge");
  badge.hidden = n === 0;
  badge.textContent = n > 99 ? "99+" : String(n);
  ({ overview: renderOverview, transactions: renderTransactions, budget: renderBudget, home: renderHome, settings: renderSettings })[state.view]();
}

// ---------- empty state ----------

function emptyState() {
  return `
    <div class="card empty">
      <h2>No transactions yet</h2>
      <p>Import a CSV export from your bank. It is read and stored only on this device.</p>
      <div class="btn-row">
        <button class="btn primary" data-action="import">Import bank CSV</button>
        <button class="btn" data-action="demo">Try example data</button>
      </div>
    </div>
    <div class="notice small">Your data never leaves this phone: there is no server, account or tracking. Export a backup from Settings now and then — if you clear the browser's data, it is gone.</div>`;
}

// ---------- overview ----------

const SERIES = ["--s1", "--s2", "--s3", "--s4", "--s5", "--s6", "--s7", "--s8"];

function renderOverview() {
  const root = $("#view-overview");
  if (!state.transactions.length) {
    root.innerHTML = emptyState();
    return;
  }
  const key = state.period;
  const kind = period.kindOf(key);
  const scope = accountScope();
  const rows = overviewRows();
  const row = period.periodSummary(rows, key);
  // Week and month compare with the one before; a year has no "vs" line.
  const prevKey = period.shiftPeriod(key, -1);
  const prevSummary = period.periodSummary(rows, prevKey);
  const prev = kind !== "year" && (prevSummary.income || prevSummary.expenses) ? prevSummary : null;
  const periodRows = period.inPeriod(rows, key);
  const label = pLabel(key);
  const prevShort = pLabel(prevKey, "short");

  const delta = (now, before, goodWhenUp) => {
    if (!before) return "";
    const diff = now - before;
    if (Math.abs(diff) < 1) return `<div class="delta">Same as ${esc(prevShort)}</div>`;
    const good = goodWhenUp ? diff > 0 : diff < 0;
    return `<div class="delta"><span class="${good ? "pos" : "neg"}">${diff > 0 ? "▲" : "▼"} ${money(Math.abs(diff))}</span> vs ${esc(prevShort)}</div>`;
  };
  const yearNote = kind === "year" ? `<div class="delta">${esc(pLabel(key, "picker"))}</div>` : "";

  // The Offset account's money moves are transfers, so its saving is how much its balance changed.
  const savedTile = scope === "Offset" ? offsetSavingsTile(key) : "";
  const kpis = `
    <div class="kpis">
      ${savedTile}
      <button class="kpi kpi-btn" data-kpi="income" aria-label="Income: see what it is made of"><div class="label">Income <span class="chev" aria-hidden="true">›</span></div><div class="value">${money(row.income)}</div>${delta(row.income, prev?.income, true) || yearNote}</button>
      <button class="kpi kpi-btn" data-kpi="spending" aria-label="Spending: see what it is made of"><div class="label">Spending <span class="chev" aria-hidden="true">›</span></div><div class="value">${money(row.expenses)}</div>${delta(row.expenses, prev?.expenses, false) || yearNote}</button>
      <button class="kpi kpi-btn" data-kpi="net" aria-label="Net: see how it is calculated"><div class="label">Net <span class="chev" aria-hidden="true">›</span></div><div class="value ${row.net < 0 ? "neg" : ""}">${money(row.net)}</div>${delta(row.net, prev?.net, true) || yearNote}</button>
      <button class="kpi kpi-btn" data-kpi="rate" aria-label="Savings rate: see how it is calculated"><div class="label">Savings rate <span class="chev" aria-hidden="true">›</span></div><div class="value">${row.income > 0 ? pct0.format(row.savingsRate) + "%" : "–"}</div><div class="delta">Net ÷ income</div></button>
    </div>`;

  // Income vs spending: the last 6 months or weeks, or each month of the year.
  const monthly = monthlyCashflowSummary(rows);
  let bars;
  let historyTitle;
  if (kind === "year") {
    historyTitle = `Income and spending by month, ${key}`;
    bars = Array.from({ length: 12 }, (_, i) => {
      const m = `${key}-${String(i + 1).padStart(2, "0")}`;
      const h = monthly.find((x) => x.month === m) || { income: 0, expenses: 0 };
      return { key: m, short: shortMonth(m), long: monthLabel(m), income: h.income, expenses: h.expenses, pressed: false };
    });
  } else {
    historyTitle = `Income and spending, last 6 ${kind === "week" ? "weeks" : "months"}`;
    bars = Array.from({ length: 6 }, (_, i) => {
      const k = period.shiftPeriod(key, i - 5);
      const h = period.periodSummary(rows, k);
      return { key: k, short: pLabel(k, "short"), long: pLabel(k), income: h.income, expenses: h.expenses, pressed: k === key };
    });
  }
  const top = Math.max(1, ...bars.map((h) => Math.max(h.income, h.expenses)));
  const history = `
    <div class="card">
      <h2>${esc(historyTitle)}</h2>
      <div class="history" role="group" aria-label="${esc(historyTitle)}">
        ${bars
          .map(
            (h) => `
          <button class="col" data-period="${h.key}" aria-pressed="${h.pressed}" title="${esc(h.long)}: income ${money(h.income)}, spending ${money(h.expenses)}">
            <span class="bars"><span class="inc" data-style="height:${(h.income / top) * 100}%"></span><span class="exp" data-style="height:${(h.expenses / top) * 100}%"></span></span>
            <span class="m">${esc(kind === "year" ? h.short.slice(0, 1) : h.short)}</span>
          </button>`,
          )
          .join("")}
      </div>
      <div class="key"><span><i data-style="background:var(--s3)"></i>Income</span><span><i data-style="background:var(--s2)"></i>Spending</span>${kind === "year" ? `<span>Tap a month to open it</span>` : ""}</div>
      <details><summary>Show as table</summary>
        <table class="data"><thead><tr><th>${kind === "week" ? "Week" : "Month"}</th><th>Income</th><th>Spending</th><th>Net</th></tr></thead><tbody>
        ${bars.map((h) => `<tr><td>${esc(h.short)}</td><td class="num">${money(h.income)}</td><td class="num">${money(h.expenses)}</td><td class="num">${money(h.income - h.expenses)}</td></tr>`).join("")}
        </tbody></table>
      </details>
    </div>`;

  // Where the income went in the period (same flows as the desktop Sankey).
  const flows = cashflowSankeyData(periodRows, 5);
  let where = "";
  if (flows) {
    const total = flows.values.reduce((a, b) => a + b, 0);
    const items = flows.values.map((value, i) => {
      const itemLabel = flows.labels[flows.targets[i]];
      const color = itemLabel === "Savings / Investments" ? "var(--s-save)" : itemLabel === "Other spending" ? "var(--s-other)" : `var(${SERIES[i % SERIES.length]})`;
      return { label: itemLabel, value, color };
    });
    where = `
      <div class="card">
        <h2>Where the income went</h2>
        <p class="sub">${money(row.income)} income in ${esc(label)}, transfers excluded</p>
        <div class="stack" role="img" aria-label="${esc(items.map((it) => `${it.label} ${money(it.value)}`).join(", "))}">
          ${items.map((it) => `<span data-style="flex:${it.value} 0 0;background:${it.color}" title="${esc(it.label)}: ${money(it.value)}"></span>`).join("")}
        </div>
        <ul class="legend">
          ${items.map((it) => `<li><span class="swatch" data-style="background:${it.color}"></span><span>${esc(it.label)}</span><span class="num">${money(it.value)}</span><span class="pct num">${pct0.format((it.value / total) * 100)}%</span></li>`).join("")}
        </ul>
      </div>`;
  }

  // Spending by category with the budget (scaled to the period) as a marker.
  const cats = expensesByCategory(periodRows);
  const factor = period.budgetFactor(key);
  const factorNote = period.budgetFactorNote(key);
  // An account's own budgets; with one set for all accounts, budgets show only under All accounts.
  const monthlyBudgets = budgetsForScope(state.settings, scope);
  const budgetOf = (category) => (monthlyBudgets[category] || 0) * factor;
  const maxCat = Math.max(1, ...cats.map((c) => Math.max(c.amount, budgetOf(c.category))));
  // The same transactions as the Spending tile, so each row lists exactly what makes up its total.
  const spendingRows = period.periodCashflowTransactions(rows, key).spending;
  const totalSpent = cats.reduce((sum, c) => sum + c.amount, 0);
  const byCategory = cats.length
    ? `
    <div class="card">
      <h2>Spending by category</h2>
      ${kind === "month" ? "" : `<p class="sub">${money(totalSpent)} in ${esc(label)}${Object.keys(monthlyBudgets).length && factorNote ? `. Budgets: ${esc(factorNote.charAt(0).toLowerCase() + factorNote.slice(1))}` : ""}</p>`}
      ${cats
        .map((c) => {
          const budget = budgetOf(c.category);
          const over = budget > 0 && c.amount > budget;
          const rowKey = `overview|${key}|${c.category}`;
          const txs = spendingRows.filter((r) => ((r.category || "").trim() || "Uncategorized") === c.category);
          return `
          <details class="cat-tx" data-budget-row="${esc(rowKey)}" ${state.openBudgetRows.has(rowKey) ? "open" : ""}>
          <summary>
          <div class="meter-row">
            <span class="name">${esc(c.category)} <span class="muted small">${txs.length}</span><span class="chev" aria-hidden="true">›</span></span><span class="amount num">${kind === "month" || !totalSpent ? "" : `<span class="muted small">${pct0.format((c.amount / totalSpent) * 100)}%</span> `}${money(c.amount)}</span>
            <div class="meter ${over ? "over" : ""}"><span data-style="width:${(c.amount / maxCat) * 100}%"></span>${budget ? `<i class="marker" data-style="left:calc(${(budget / maxCat) * 100}% - 1px)" title="Budget ${money(budget)}"></i>` : ""}</div>
            ${budget ? `<span class="note">${over ? `<span class="status-over">▲ ${money(c.amount - budget)} over</span>` : `${money(budget - c.amount)} left`} of ${money(budget)} budget</span>` : ""}
          </div>
          </summary>
          <div class="tx-list">${txs.map((t) => txButton(t, `${dayLabel(t.date)} · ${t.account}`)).join("")}</div>
          </details>`;
        })
        .join("")}
    </div>`
    : `<div class="card"><h2>Spending by category</h2><p class="muted">No spending recorded in ${esc(label)}.</p></div>`;

  // Changes per category: a month against the month before (as before), a week against the
  // week before, the current year against the same dates last year.
  const trends =
    kind === "month"
      ? analyzeCategoryTrends(rows.filter((r) => r.date.slice(0, 7) <= key)).filter((t) => t.latestMonth === key)
      : period.periodCategoryChanges(rows, key).filter((t) => t.pctChange !== null);
  const trendCard = trends.length
    ? `
    <div class="card">
      <h2>Compared with ${esc(period.comparedWithLabel(key))}</h2>
      <ul class="list-plain">
        ${trends
          .sort((a, b) => b.pctChange - a.pctChange)
          .map((t) => {
            const arrow = t.trend === "Up" ? "▲" : t.trend === "Down" ? "▼" : "→";
            const cls = t.trend === "Up" ? "neg" : t.trend === "Down" ? "pos" : "muted";
            return `<li><span>${esc(t.category)}</span><span class="num"><span class="${cls}">${arrow} ${pct0.format(Math.abs(t.pctChange))}%</span> <span class="muted small">${money(t.previous)} → ${money(t.latest)}</span></span></li>`;
          })
          .join("")}
      </ul>
    </div>`
    : "";

  const review = toReview().length;
  const reviewNote = review
    ? `<button class="notice btn block" data-action="go-review" data-style="justify-content:space-between">${review} transaction${review === 1 ? "" : "s"} to review <span aria-hidden="true">›</span></button>`
    : "";

  root.innerHTML = reviewNote + accountChips(true) + kpis + where + byCategory + trendCard + history;
}

/**
 * The Offset savings tile (full width, inside .kpis): how much the Offset balance changed
 * in the period; tap it for the two balances. With withGoal, also against the desktop's
 * monthly savings goal, scaled to the period like the budgets. "" without Offset balances.
 */
/** The BoligPrioritet credit limit the user set under Home (0 when not set: no example figure). */
const creditLimit = () => Number(state.settings.home?.bp?.balance) || 0;

function offsetSavingsTile(key, withGoal = false) {
  const saved = period.periodBalanceChange(state.transactions, key, "Offset", creditLimit());
  if (!saved) return "";
  const sign = (n) => `${n > 0 ? "+" : ""}${money(n)}`;
  const soFar = key === period.periodOf(todayText(), period.kindOf(key)) ? " so far" : "";
  const goal = withGoal ? (Number(state.settings.savingsGoal) || 0) * period.budgetFactor(key) : 0;
  const goalLine = goal > 0
    ? `<div class="delta"><span class="${saved.change >= goal ? "pos" : "neg"}">${saved.change >= goal ? "▲" : "▼"} ${money(Math.abs(saved.change - goal))}</span> ${saved.change >= goal ? "above" : "below"} the ${money(goal)} savings goal</div>`
    : "";
  return `<button class="kpi kpi-btn kpi-wide" data-kpi="saved" aria-label="${withGoal ? "Offset savings" : "Savings"}: see how it is worked out"><div class="label">${withGoal ? "Offset savings" : "Savings"} <span class="chev" aria-hidden="true">›</span></div><div class="value ${saved.change < 0 ? "neg" : "pos"}">${sign(saved.change)}</div><div class="delta">Balance ${money(saved.opening)} → ${money(saved.closing)}${soFar}</div>${goalLine}</button>`;
}

// ---------- transactions ----------

/** One transaction as a tappable row; meta is the small grey line under it. */
function txButton(r, meta) {
  if (r.netOf) {
    // A netted category: tap to see the transactions it combines.
    return `
      <details class="net-tx">
        <summary class="tx">
          <span class="desc">${esc(r.description)} <span class="chev" aria-hidden="true">›</span></span>
          <span class="amt num ${r.amount > 0 ? "pos" : ""}">${money2(r.amount)}</span>
          <span class="meta">${esc(meta)} · ${r.amount < 0 ? "net cost" : "net gain"}</span>
          <span class="tag"><span class="pill">${esc(r.category)}</span></span>
        </summary>
        <div class="net-members">${r.netOf.map((m) => txButton(m, `${dayLabel(m.date)} · ${m.account}`)).join("")}</div>
      </details>`;
  }
  return `
      <button class="tx ${r.reviewed ? "" : "unreviewed"}" data-tx="${esc(r.id)}">
        <span class="desc">${esc(r.description)}</span>
        <span class="amt num ${r.amount > 0 ? "pos" : ""}">${money2(r.amount)}</span>
        <span class="meta">${esc(meta)}${r.demo ? " · example" : ""}</span>
        <span class="tag">${r.category ? `<span class="pill">${esc(r.category)}</span>` : `<span class="muted">Uncategorized</span>`}</span>
      </button>`;
}

/** Transactions grouped by category, each group tappable to list its transactions. */
function groupedTransactions(rows) {
  const groups = new Map();
  for (const r of rows) {
    const cat = (r.category || "").trim() || "Uncategorized";
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(r);
  }
  return [...groups.entries()]
    .map(([category, txs]) => ({ category, txs, total: txs.reduce((s, r) => s + r.amount, 0) }))
    .sort((a, b) => Math.abs(b.total) - Math.abs(a.total))
    .map(
      (g) => `
      <details class="cat-tx">
        <summary><div class="cat-sum"><span>${esc(g.category)} <span class="muted small">${g.txs.length}</span><span class="chev" aria-hidden="true">›</span></span><span class="num">${money(Math.abs(g.total))}</span></div></summary>
        <div class="tx-list">${g.txs.map((t) => txButton(t, `${dayLabel(t.date)} · ${t.account}`)).join("")}</div>
      </details>`,
    )
    .join("");
}

/** What makes up one of the Overview tiles for the selected month. */
function showKpi(kind) {
  const key = state.period;
  const rows = overviewRows();
  const row = period.periodSummary(rows, key);
  const prevKey = period.shiftPeriod(key, -1);
  const prevSummary = period.periodSummary(rows, prevKey);
  const prev = period.kindOf(key) !== "year" && (prevSummary.income || prevSummary.expenses) ? prevSummary : null;
  const { income, spending } = period.periodCashflowTransactions(rows, key);
  const label = pLabel(key);
  const line = (text, value, cls = "") => `<li><span>${text}</span><span class="num ${cls}">${value}</span></li>`;
  const prevLine = (field, text) =>
    prev ? `<p class="small muted">${esc(pLabel(prevKey))}: ${text} ${field === "rate" ? (prev.income > 0 ? pct0.format(prev.savingsRate) + "%" : "–") : money(prev[field])}</p>` : "";
  let html;
  if (kind === "income") {
    html = `
      <h2>Income · ${esc(label)}</h2>
      <p class="kpi-total num">${money(row.income)}</p>
      <p class="muted small">Money in, in ${income.length} transaction${income.length === 1 ? "" : "s"}. Transfers between your own accounts are left out; refunds count here.</p>
      ${groupedTransactions(income) || `<p class="muted">No income in ${esc(label)}.</p>`}
      ${prevLine("income", "income")}`;
  } else if (kind === "spending") {
    html = `
      <h2>Spending · ${esc(label)}</h2>
      <p class="kpi-total num">${money(row.expenses)}</p>
      <p class="muted small">Money out, in ${spending.length} transaction${spending.length === 1 ? "" : "s"}. Transfers between your own accounts and the Salary category are left out.</p>
      ${groupedTransactions(spending) || `<p class="muted">No spending in ${esc(label)}.</p>`}
      ${prevLine("expenses", "spending")}`;
  } else if (kind === "net") {
    html = `
      <h2>Net · ${esc(label)}</h2>
      <p class="muted small">What was left after spending: income minus spending.</p>
      <ul class="list-plain calc">
        ${line(`<button class="link-btn" data-kpi="income">Income ›</button>`, money(row.income))}
        ${line(`<button class="link-btn" data-kpi="spending">Spending ›</button>`, `− ${money(row.expenses)}`)}
        ${line("<strong>Net</strong>", `<strong>${money(row.net)}</strong>`, row.net < 0 ? "neg" : "")}
      </ul>
      ${prevLine("net", "net")}`;
  } else if (kind === "saved") {
    const saved = period.periodBalanceChange(state.transactions, key, "Offset", creditLimit());
    if (!saved) return;
    const goal = (Number(state.settings.savingsGoal) || 0) * period.budgetFactor(key);
    const prevLabel = pLabel(prevKey);
    html = `
      <h2>Savings · ${esc(label)}</h2>
      <p class="kpi-total num ${saved.change < 0 ? "neg" : ""}">${saved.change > 0 ? "+" : ""}${money(saved.change)}</p>
      <p class="muted small">How much the Offset balance changed: the balance after the latest transaction, minus the balance at the end of ${esc(prevLabel)}. A day with several transactions counts its closing balance.</p>
      <ul class="list-plain calc">
        ${line(saved.fromLimit ? `Credit line drawn in full <span class="muted small">(the BoligPrioritet limit; the account opened at 0)</span>` : saved.openingDate ? `Balance at the end of ${esc(prevLabel)} <span class="muted small">(last change ${esc(dayLabel(saved.openingDate))})</span>` : "Balance before the first transaction", money(saved.opening))}
        ${line(`Balance after the latest transaction <span class="muted small">(${esc(dayLabel(saved.closingDate))})</span>`, money(saved.closing))}
        ${line("<strong>Savings (the change)</strong>", `<strong>${saved.change > 0 ? "+" : ""}${money(saved.change)}</strong>`, saved.change < 0 ? "neg" : "")}
        ${goal > 0 ? line(`Savings goal <span class="muted small">(${money(state.settings.savingsGoal)} a month)</span>`, money(goal)) : ""}
      </ul>
      <button class="btn block" type="button" id="saved-goal" data-style="margin-top:10px">${goal > 0 ? "Change" : "Set"} the savings goal</button>`;
  } else {
    html = `
      <h2>Savings rate · ${esc(label)}</h2>
      <p class="muted small">The share of income left after spending: net divided by income.</p>
      ${
        row.income > 0
          ? `<ul class="list-plain calc">
        ${line(`<button class="link-btn" data-kpi="net">Net ›</button>`, money(row.net), row.net < 0 ? "neg" : "")}
        ${line(`<button class="link-btn" data-kpi="income">÷ Income ›</button>`, money(row.income))}
        ${line("<strong>Savings rate</strong>", `<strong>${pct0.format(row.savingsRate)}%</strong>`, row.net < 0 ? "neg" : "")}
      </ul>
      ${row.net < 0 ? `<p class="small">Negative because spending (${money(row.expenses)}) was more than income in this period.</p>` : ""}`
          : `<p class="muted">No income in ${esc(label)}, so there is no savings rate.</p>`
      }
      ${prevLine("rate", "savings rate")}`;
  }
  openSheet(`${html}<button class="btn block" type="button" id="kpi-close" data-style="margin-top:14px">Close</button>`, (dlg) => {
    $("#kpi-close", dlg).addEventListener("click", closeSheet);
    $("#saved-goal", dlg)?.addEventListener("click", editSavingsGoal);
  });
}

function filteredTransactions() {
  const q = state.txQuery.trim().toLowerCase();
  let rows = state.txFilter === "review" ? toReview() : period.inPeriod(state.transactions, state.period);
  if (state.txFilter.startsWith("account:")) {
    const account = state.txFilter.slice(8);
    rows = rows.filter((r) => r.account === account);
  }
  if (q) rows = rows.filter((r) => `${r.description} ${r.category} ${r.account}`.toLowerCase().includes(q));
  return rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.description.localeCompare(b.description)));
}

function renderTransactions() {
  const root = $("#view-transactions");
  if (!state.transactions.length) {
    root.innerHTML = emptyState();
    return;
  }
  const review = toReview().length;
  const accounts = [...new Set(state.transactions.map((r) => r.account))].sort();
  const chips = [
    ["all", `All in ${pLabel(state.period, "short")}`],
    ...(review ? [["review", `To review (${review})`]] : []),
    ...accounts.map((a) => [`account:${a}`, a]),
  ];
  if (state.txFilter === "review" && !review) state.txFilter = "all";
  const rows = filteredTransactions();

  let list = "";
  let currentDay = "";
  let open = false;
  for (const r of rows) {
    if (r.date !== currentDay) {
      if (open) list += "</div>";
      list += `<div class="day">${esc(dayLabel(r.date))}</div><div class="tx-list">`;
      open = true;
      currentDay = r.date;
    }
    list += txButton(r, `${r.account} · ${r.type}`);
  }
  if (open) list += "</div>";

  root.innerHTML = `
    <div class="toolbar">
      <input class="search" type="search" placeholder="Search description, category or account" value="${esc(state.txQuery)}" aria-label="Search transactions" id="tx-search">
      <div class="chips" role="group" aria-label="Filter">
        ${chips.map(([key, label]) => `<button class="chip" data-filter="${esc(key)}" aria-pressed="${state.txFilter === key}">${esc(label)}</button>`).join("")}
      </div>
    </div>
    <div class="btn-row" data-style="margin-bottom:6px">
      <button class="btn" data-action="import">Import CSV</button>
      ${review ? `<button class="btn primary" data-action="accept-all">Accept ${review} suggestion${review === 1 ? "" : "s"}</button>` : ""}
    </div>
    ${rows.length ? list : `<p class="muted" data-style="text-align:center;padding:24px">No transactions match.</p>`}`;

  const search = $("#tx-search");
  search.addEventListener("input", () => {
    state.txQuery = search.value;
    const pos = search.selectionStart;
    renderTransactions();
    const again = $("#tx-search");
    again.focus();
    again.setSelectionRange(pos, pos);
  });
}

function editTransaction(id) {
  const row = state.transactions.find((r) => r.id === id);
  if (!row) return;
  const sameName = state.transactions.filter((r) => r.description === row.description && r.account === row.account && r.id !== row.id).length;
  openSheet(
    `
    <h2>${esc(row.description)}</h2>
    <p class="muted small">${esc(dayLabel(row.date))} · ${esc(row.account)} · <span class="num">${money2(row.amount)}</span></p>
    <div class="field"><span>Category</span></div>
    <div class="cat-grid">
      ${allCategories()
        .map((c) => `<button class="chip" data-cat="${esc(c)}" aria-pressed="${row.category === c}">${esc(c)}</button>`)
        .join("")}
      <button class="chip" data-cat="" aria-pressed="${!row.category}">Uncategorized</button>
      <button class="chip" data-newcat>+ New…</button>
    </div>
    <label class="field"><span>Type</span>
      <select id="tx-type">${TRANSACTION_TYPES.map((t) => `<option${t === row.type ? " selected" : ""}>${t}</option>`).join("")}</select>
    </label>
    ${sameName ? `<label class="field" data-style="grid-template-columns:auto 1fr;align-items:center"><input type="checkbox" id="tx-all" checked data-style="width:22px;min-height:22px"><span>Also apply to ${sameName} other “${esc(row.description)}” transaction${sameName === 1 ? "" : "s"} in ${esc(row.account)}</span></label>` : ""}
    <div class="btn-row">
      <button class="btn primary" id="tx-save">Save</button>
      <button class="btn" id="tx-cancel">Cancel</button>
    </div>
    <button class="btn danger block" id="tx-delete" data-style="margin-top:10px">Delete transaction</button>`,
    (dlg) => {
      let category = row.category;
      let typeTouched = false;
      const typeSelect = $("#tx-type", dlg);
      typeSelect.addEventListener("change", () => (typeTouched = true));
      const pick = (cat) => {
        category = cat;
        for (const chip of dlg.querySelectorAll("[data-cat]")) chip.setAttribute("aria-pressed", String(chip.dataset.cat === cat));
        if (!typeTouched) typeSelect.value = suggestTransactionType(cat, row.account, row.amount);
      };
      dlg.querySelectorAll("[data-cat]").forEach((chip) => chip.addEventListener("click", () => pick(chip.dataset.cat)));
      $("[data-newcat]", dlg).addEventListener("click", (e) => {
        const name = (prompt("New category name") || "").trim();
        if (!name) return;
        const chip = document.createElement("button");
        chip.className = "chip";
        chip.dataset.cat = name;
        chip.textContent = name;
        chip.addEventListener("click", () => pick(name));
        e.currentTarget.before(chip);
        pick(name);
      });
      $("#tx-cancel", dlg).addEventListener("click", closeSheet);
      $("#tx-save", dlg).addEventListener("click", async () => {
        const applyAll = $("#tx-all", dlg)?.checked;
        const targets = applyAll ? state.transactions.filter((r) => r.description === row.description && r.account === row.account) : [row];
        const editedAt = new Date().toISOString();
        const updated = targets.map((r) => {
          const next = withCategory(r, category, editedAt);
          // The chosen type applies to this row, and to the others if it was changed by hand.
          if (typeTouched || r.id === row.id) next.type = typeSelect.value;
          return next;
        });
        await commit(updated);
        closeSheet();
        toast(updated.length > 1 ? `Updated ${updated.length} transactions` : "Saved");
      });
      $("#tx-delete", dlg).addEventListener("click", async () => {
        if (!confirm("Delete this transaction from this device?")) return;
        await store.deleteTransactions([row.id]);
        state.transactions = state.transactions.filter((r) => r.id !== row.id);
        closeSheet();
        render();
        toast("Deleted");
      });
    },
  );
}

async function commit(updatedRows) {
  await store.putTransactions(updatedRows);
  const byId = new Map(updatedRows.map((r) => [r.id, r]));
  state.transactions = state.transactions.map((r) => byId.get(r.id) || r);
  render();
}

async function acceptAll() {
  const updatedAt = new Date().toISOString();
  const rows = toReview().map((r) => ({ ...r, reviewed: true, updatedAt }));
  await commit(rows);
  toast(`Accepted ${rows.length} suggestion${rows.length === 1 ? "" : "s"}`);
}

// ---------- import ----------

function importFlow() {
  const accounts = state.settings.accounts.length ? state.settings.accounts : ["Personal"];
  openSheet(
    `
    <h2>Import bank CSV</h2>
    <p class="muted small">The file is read on this device and never uploaded. Rows already imported are skipped.</p>
    <label class="field"><span>Which account is this export from?</span>
      <select id="imp-account">${accounts.map((a) => `<option>${esc(a)}</option>`).join("")}</select>
    </label>
    <p class="muted small">Expected columns: Date, Description/Text, Amount/Beløb, Balance/Saldo and Currency/Valuta. Semicolon, comma and tab separated files work, with Danish number formats.</p>
    <div class="btn-row">
      <button class="btn primary" id="imp-pick">Choose file</button>
      <button class="btn" id="imp-cancel">Cancel</button>
    </div>`,
    (dlg) => {
      $("#imp-cancel", dlg).addEventListener("click", closeSheet);
      $("#imp-pick", dlg).addEventListener("click", async () => {
        const account = $("#imp-account", dlg).value;
        const file = await pickFile($("#file-csv"));
        if (!file) return;
        try {
          const parsed = parseBankExport(await file.text());
          if (!parsed.length) throw new Error("No transactions with a valid date and amount were found.");
          const { added, skipped } = prepareImport(parsed, account, state.transactions);
          await store.putTransactions(added);
          state.transactions = state.transactions.concat(added);
          closeSheet();
          if (added.length) {
            state.period = period.periodOf(added.map((r) => r.date).sort().at(-1), state.periodKind);
            state.txFilter = "review";
          }
          show("transactions");
          toast(`Imported ${added.length} transaction${added.length === 1 ? "" : "s"}${skipped ? `, skipped ${skipped} already stored` : ""}`);
        } catch (err) {
          toast(`Could not import: ${err.message}`);
        }
      });
    },
  );
}

async function loadDemo() {
  const exports = demoExports();
  let rows = [];
  for (const [account, parsed] of Object.entries(exports)) {
    rows = rows.concat(prepareImport(parsed, account, state.transactions.concat(rows)).added.map((r) => ({ ...r, demo: true })));
  }
  await store.putTransactions(rows);
  state.transactions = state.transactions.concat(rows);
  if (!Object.keys(state.settings.budgets).length) await saveSettings({ budgets: { ...DEMO_BUDGETS } });
  state.period = newestPeriod();
  render();
  toast(`Added ${rows.length} example transactions`);
}

// ---------- budget ----------

function renderBudget() {
  const root = $("#view-budget");
  if (!state.transactions.length) {
    root.innerHTML = emptyState();
    return;
  }
  const scope = accountScope();
  const perAccount = hasAccountBudgets(state.settings);
  const budgets = budgetsForScope(state.settings, scope);
  const reported = reportRows();
  const key = state.period;
  const kind = period.kindOf(key);
  const label = pLabel(key);
  // Budgets are monthly; a week or a year gets them scaled (period.budgetFactor).
  const factor = period.budgetFactor(key);
  const { comparison, byAccount } = period.periodBudgetComparison(reported, budgets, key, state.budgetScope);

  // Budgeted categories with no spending yet still show, at 0.
  const rows = [...comparison];
  for (const [category, budget] of Object.entries(budgets)) {
    const scaled = Math.round(budget * factor * 100) / 100;
    if (budget > 0 && !rows.some((r) => r.category === category)) rows.push({ category, actual: 0, budget: scaled, overUnder: scaled });
  }
  rows.sort((a, b) => (b.budget > 0) - (a.budget > 0) || b.actual - a.actual);

  const budgeted = rows.filter((r) => r.budget > 0);
  const totalBudget = budgeted.reduce((s, r) => s + r.budget, 0);
  const spentBudgeted = budgeted.reduce((s, r) => s + r.actual, 0);
  const unbudgeted = rows.filter((r) => !(r.budget > 0));
  const unbudgetedTotal = unbudgeted.reduce((s, r) => s + r.actual, 0);

  // Tap a category to see the transactions that make up its total.
  const expandable = (category, summaryHtml) => {
    const rowKey = `${scope}|${key}|${category}`;
    const txs = period.periodBudgetTransactions(reported, key, category, scope);
    const items = txs.map((t) => txButton(t, `${dayLabel(t.date)}${scope === "All" ? ` · ${t.account}` : ""}`)).join("");
    return `
      <details class="cat-tx" data-budget-row="${esc(rowKey)}" ${state.openBudgetRows.has(rowKey) ? "open" : ""}>
        <summary>${summaryHtml}</summary>
        ${txs.length ? `<div class="tx-list">${items}</div>` : `<p class="muted small cat-empty">No transactions in ${esc(label)}.</p>`}
      </details>`;
  };
  const chev = `<span class="chev" aria-hidden="true">›</span>`;
  // Set or change one category's monthly budget straight from its row.
  const setBudget = (category, has) =>
    `<button class="set-budget" type="button" data-set-budget="${esc(category)}" aria-label="${has ? "Change" : "Set"} the budget for ${esc(category)}">${has ? "Edit" : "Set budget"}</button>`;

  const meter = (r) => {
    const over = r.actual > r.budget;
    const scale = Math.max(r.actual, r.budget, 1);
    return expandable(r.category, `
      <div class="meter-row">
        <span class="name">${esc(r.category || "Uncategorized")}${chev} ${setBudget(r.category, true)}</span><span class="amount num">${money(r.actual)} <span class="muted">/ ${money(r.budget)}</span></span>
        <div class="meter ${over ? "over" : ""}"><span data-style="width:${(r.actual / scale) * 100}%"></span>${over ? `<i class="marker" data-style="left:calc(${(r.budget / scale) * 100}% - 1px)"></i>` : ""}</div>
        <span class="note">${over ? `<span class="status-over">▲ ${money(r.actual - r.budget)} over budget</span>` : `<span class="status-ok">✓</span> ${money(r.budget - r.actual)} left`}</span>
      </div>`);
  };

  const scopeChips = accountChips();

  const summaryCard = budgeted.length
    ? `
    <div class="kpis">
      <div class="kpi"><div class="label">Budgeted</div><div class="value">${money(totalBudget)}</div></div>
      <div class="kpi"><div class="label">Spent in budgets</div><div class="value ${spentBudgeted > totalBudget ? "neg" : ""}">${money(spentBudgeted)}</div><div class="delta">${spentBudgeted > totalBudget ? `▲ ${money(spentBudgeted - totalBudget)} over` : `${money(totalBudget - spentBudgeted)} left`}</div></div>
    </div>`
    : `<div class="notice">${scope === "All" ? "No budgets yet. Set a monthly amount per category to track it here." : `No budgets for ${esc(scope)} yet.`}
        <button class="btn primary block" data-action="edit-budgets" data-style="margin-top:10px">Set ${scope === "All" ? "" : `${esc(scope)} `}budgets</button></div>`;

  const factorNote = period.budgetFactorNote(key);
  const budgetHint =
    (scope !== "All"
      ? `Budgets for ${esc(scope)}: its expense-type transactions per category; refunds reduce the total.`
      : perAccount
        ? "Totals of each account's budgets. Tap Edit on a category to change it per account, or choose an account above."
        : "Expense-type transactions per category; refunds reduce the total. Choose an account above to give it budgets of its own.") +
    (factorNote ? ` ${esc(factorNote)}` : "");
  const editButton =
    scope === "All" && perAccount
      ? ""
      : `<button class="btn block" data-action="edit-budgets" data-style="margin-top:10px">Edit all ${scope === "All" ? "" : `${esc(scope)} `}budgets</button>`;

  const budgetCard = `
    <div class="card">
      <h2>${esc(label)}</h2>
      <p class="sub">${budgetHint}</p>
      ${budgeted.map(meter).join("") || `<p class="muted">No budgeted categories.</p>`}
      ${editButton}
    </div>`;

  const unbudgetedCard = unbudgeted.length
    ? `
    <div class="card">
      <h2>Without a budget</h2>
      <p class="sub">${money(unbudgetedTotal)} in ${esc(label)}</p>
      ${unbudgeted.map((r) => expandable(r.category, `<div class="cat-sum"><span>${esc(r.category || "Uncategorized")}${chev}${r.category ? ` ${setBudget(r.category, false)}` : ""}</span><span class="num">${money(r.actual)}</span></div>`)).join("")}
    </div>`
    : "";

  const accountRows = byAccount;
  const accountCard =
    state.budgetScope === "All" && accountRows.length > 1
      ? `<div class="card"><h2>Spending by account</h2><ul class="list-plain">${accountRows.map((r) => `<li><span>${esc(r.account)}</span><span class="num">${money(r.actual)}</span></li>`).join("")}</ul></div>`
      : "";

  const bills = state.settings.bills || [];
  // From the period's first month: 6 months, or the whole year.
  const expected = calculateExpectedBillsByMonth(bills, period.periodRange(key).start.slice(0, 7), kind === "year" ? 12 : 6);
  const billsCard = bills.length
    ? `
    <div class="card">
      <h2>Expected fixed bills</h2>
      <p class="sub">From ${bills.length} bill${bills.length === 1 ? "" : "s"} in Settings</p>
      <ul class="list-plain">${expected.map((e) => `<li><span>${esc(monthLabel(e.month, "short"))}</span><span class="num">${money(e.expected)}</span></li>`).join("")}</ul>
    </div>`
    : "";

  // Offset savings against the savings goal, for all accounts or the Offset account.
  const goalSet = (Number(state.settings.savingsGoal) || 0) > 0;
  const savingsTile = scope === "All" || scope === "Offset"
    ? offsetSavingsTile(key, true) + `<button class="set-budget kpi-wide" type="button" data-action="edit-savings-goal">${goalSet ? `Savings goal ${money(state.settings.savingsGoal)} a month · Edit` : "Set a monthly savings goal"}</button>`
    : "";
  root.innerHTML = scopeChips + (savingsTile ? `<div class="kpis">${savingsTile}</div>` : "") + summaryCard + budgetCard + unbudgetedCard + accountCard + billsCard;
}

/** Accounts to offer on the Budget tab: those in Settings and any with transactions. */
function budgetAccounts() {
  return [...new Set([...(state.settings.accounts || []), ...state.transactions.map((r) => r.account)])].filter(Boolean).sort();
}

function editBudgets() {
  const scope = state.budgetScope;
  const budgets = budgetsForScope(state.settings, scope);
  const shared = state.settings.budgets || {};
  // The first account budgets replace the single all-accounts set; offer it as a starting point.
  const offerCopy = scope !== "All" && !Object.keys(budgets).length && Object.keys(shared).length;
  const categories = budgetCategories(reportRows(), offerCopy ? { ...shared, ...budgets } : budgets);
  const firstSplit = scope !== "All" && !hasAccountBudgets(state.settings) && Object.keys(shared).length;
  openSheet(
    `
    <h2>Monthly budgets${scope === "All" ? "" : ` · ${esc(scope)}`}</h2>
    <p class="muted small">Amount in kr. per month${scope === "All" ? "" : ` for spending in ${esc(scope)}`}. Leave empty for no budget.</p>
    ${firstSplit ? `<p class="small notice">After this, All accounts shows the total of each account's budgets, instead of your current budgets for all accounts.</p>` : ""}
    ${offerCopy ? `<button class="btn block" type="button" id="budget-copy" data-style="margin-bottom:10px">Start from the all-accounts budgets</button>` : ""}
    <form id="budget-form">
      ${categories
        .map(
          (c, i) => `
        <label class="inline-input"><span>${esc(c)}</span>
          <input type="number" inputmode="decimal" min="0" step="any" name="b${i}" data-cat="${esc(c)}" value="${budgets[c] ? budgets[c] : ""}" placeholder="–">
        </label>`,
        )
        .join("")}
      <div class="btn-row" data-style="margin-top:14px">
        <button class="btn primary" type="submit">Save budgets</button>
        <button class="btn" type="button" id="budget-cancel">Cancel</button>
      </div>
    </form>`,
    (dlg) => {
      $("#budget-cancel", dlg).addEventListener("click", closeSheet);
      $("#budget-copy", dlg)?.addEventListener("click", () => {
        for (const input of dlg.querySelectorAll("input[data-cat]")) if (shared[input.dataset.cat]) input.value = shared[input.dataset.cat];
      });
      $("#budget-form", dlg).addEventListener("submit", async (e) => {
        e.preventDefault();
        const next = {};
        for (const input of dlg.querySelectorAll("input[data-cat]")) {
          const value = Number(input.value);
          if (input.value !== "" && value > 0) next[input.dataset.cat] = value;
        }
        if (scope === "All") {
          await saveBudgets({ budgets: next });
        } else {
          await saveBudgets({ accountBudgets: { ...(state.settings.accountBudgets || {}), [scope]: next } });
        }
        closeSheet();
        render();
        toast(scope === "All" ? "Budgets saved" : `Budgets for ${scope} saved`);
      });
    },
  );
}

/** Set the monthly savings goal; it syncs to the desktop's Income & Savings tab with the budgets. */
function editSavingsGoal() {
  const current = Number(state.settings.savingsGoal) || 0;
  openSheet(
    `
    <h2>Savings goal</h2>
    <p class="muted small">How much you want to save each month, in kr. The Offset savings tile compares with it, scaled to a week or a year like the budgets. Leave empty for no goal.</p>
    <form id="goal-form">
      <label class="inline-input"><span>Per month</span>
        <input type="number" inputmode="decimal" min="0" step="any" name="goal" value="${current > 0 ? current : ""}" placeholder="–">
      </label>
      <div class="btn-row" data-style="margin-top:14px">
        <button class="btn primary" type="submit">Save goal</button>
        <button class="btn" type="button" id="goal-cancel">Cancel</button>
      </div>
    </form>`,
    (dlg) => {
      $("#goal-cancel", dlg).addEventListener("click", closeSheet);
      $("#goal-form", dlg).addEventListener("submit", async (e) => {
        e.preventDefault();
        const value = Number(e.target.goal.value);
        await saveBudgets({ savingsGoal: value > 0 ? value : 0 });
        closeSheet();
        render();
        toast(value > 0 ? "Savings goal saved" : "Savings goal removed");
      });
    },
  );
}

/** Set one category's monthly budget; with budgets per account, one field per account. */
function editCategoryBudget(category) {
  const scope = state.budgetScope;
  const perAccount = scope === "All" && hasAccountBudgets(state.settings);
  const accounts = perAccount ? budgetAccounts() : [scope];
  const current = (acc) => (perAccount || scope !== "All" ? (state.settings.accountBudgets?.[acc] || {})[category] : (state.settings.budgets || {})[category]) || "";
  openSheet(
    `
    <h2>Budget · ${esc(category)}</h2>
    <p class="muted small">Amount in kr. per month${scope === "All" && !perAccount ? "" : perAccount ? ", per account" : ` for spending in ${esc(scope)}`}. Weeks and years use it scaled. Leave empty for no budget.</p>
    <form id="cat-budget-form">
      ${accounts
        .map(
          (acc, i) => `
        <label class="field"><span>${perAccount ? esc(acc) : "Monthly budget (kr.)"}</span>
          <input type="number" inputmode="decimal" min="0" step="any" id="cb${i}" data-account="${esc(acc)}" value="${current(acc)}" placeholder="No budget"></label>`,
        )
        .join("")}
      <div class="btn-row" data-style="margin-top:6px">
        <button class="btn primary" type="submit">Save</button>
        <button class="btn" type="button" id="cat-budget-cancel">Cancel</button>
      </div>
    </form>`,
    (dlg) => {
      $("#cb0", dlg)?.focus();
      $("#cat-budget-cancel", dlg).addEventListener("click", closeSheet);
      $("#cat-budget-form", dlg).addEventListener("submit", async (e) => {
        e.preventDefault();
        const withValue = (budgets, value) => {
          const next = { ...(budgets || {}) };
          if (value > 0) next[category] = value;
          else delete next[category];
          return next;
        };
        const inputs = [...dlg.querySelectorAll("input[data-account]")];
        if (scope === "All" && !perAccount) {
          await saveBudgets({ budgets: withValue(state.settings.budgets, Number(inputs[0].value) || 0) });
        } else {
          const accountBudgets = { ...(state.settings.accountBudgets || {}) };
          for (const input of inputs) accountBudgets[input.dataset.account] = withValue(accountBudgets[input.dataset.account], Number(input.value) || 0);
          await saveBudgets({ accountBudgets });
        }
        closeSheet();
        render();
        toast(`Budget for ${category} saved`);
      });
    },
  );
}

// ---------- home: loans, value and LTV ----------

const DEFAULT_HOME = {
  homeValue: 0,
  sizeSqm: 100,
  address: "",
  assessment: 0,
  assessmentYear: 0,
  tk: { balance: 2500000, ratePct: 3, bidragPct: 0, years: 30, originalBalance: 0, firstPayment: "", paymentsPerYear: 12 },
  bp: { balance: 500000, ratePct: 4.5, feePct: 0, years: 30, interestOnlyUntil: "2035-01-01", dayBasis: 365 },
  offsetBalance: 0,
  useOffsetFromTx: true,
  projectionYears: 30,
  growthPct: 0,
  valueBasis: "stated",
  overpayment: 5000,
  compPostcode: "",
};
const GROWTH_CHOICES = [0, 1, 2, 3, 5];
const pct1 = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const asPct = (x) => `${pct1.format(x * 100)}%`;
const fullDate = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
};

function homeSettings() {
  const h = state.settings.home || {};
  return { ...DEFAULT_HOME, ...h, tk: { ...DEFAULT_HOME.tk, ...(h.tk || {}) }, bp: { ...DEFAULT_HOME.bp, ...(h.bp || {}) } };
}

function homeModel() {
  const h = homeSettings();
  const today = mortgage.localToday();
  // Totalkredit today: from the original loan's payment schedule when it is set.
  const perYear = Math.max(1, Math.trunc(Number(h.tk.paymentsPerYear) || 12));
  const scheduled = Number(h.tk.originalBalance) > 0 && h.tk.firstPayment
    ? mortgage.scheduledBalance(h.tk.originalBalance, h.tk.ratePct, h.tk.years, perYear, h.tk.firstPayment, today)
    : null;
  const tk = scheduled
    ? { balance: scheduled.balance, years: Math.max(0.25, Number(h.tk.years) - scheduled.made / perYear), made: scheduled.made, total: Math.round(Number(h.tk.years) * perYear) }
    : { balance: Number(h.tk.balance) || 0, years: Number(h.tk.years) || 30, made: 0, total: 0 };
  // The Offset account is the BoligPrioritet credit line: negative by what is owed.
  const creditLatest = mortgage.latestCreditBalance(state.transactions);
  const offsetFromTx = Boolean(h.useOffsetFromTx && creditLatest);
  const offset = offsetFromTx ? mortgage.offsetFromBalance(creditLatest.balance, h.bp.balance) : Number(h.offsetBalance) || 0;
  const loanArgs = {
    tkRatePct: h.tk.ratePct, tkBidragPct: h.tk.bidragPct, tkPaymentsPerYear: perYear, tkFirstPayment: h.tk.firstPayment || null,
    bpBalance: h.bp.balance, bpRatePct: h.bp.ratePct, bpYears: h.bp.years, bpInterestOnlyUntil: h.bp.interestOnlyUntil,
    bpFeePct: h.bp.feePct, offsetBalance: offset,
  };
  const projection = mortgage.buildMortgageProjection({
    ...loanArgs, tkBalance: tk.balance, tkYears: tk.years, months: Math.round(h.projectionYears * 12), today,
  });
  // The payment schedule runs from the loans' start: one payment period before the first payment.
  let schedule = null;
  let loanStart = null;
  if (scheduled && 12 % perYear === 0) {
    const [fy, fm] = h.tk.firstPayment.split("-").map(Number);
    const startIndex = fy * 12 + (fm - 1) - 12 / perYear + 1;
    const [ty, tm] = today.split("-").map(Number);
    const before = ty * 12 + (tm - 1) - startIndex;
    if (before >= 0) {
      loanStart = `${Math.floor(startIndex / 12)}-${String((startIndex % 12) + 1).padStart(2, "0")}-01`;
      schedule = mortgage.buildMortgageProjection({
        ...loanArgs, tkBalance: h.tk.originalBalance, tkYears: Number(h.tk.years) || 30,
        months: before + Math.round(h.projectionYears * 12), today: loanStart,
      });
    }
  }
  const creditMonths = mortgage.monthlyCreditInterest(state.transactions, h.bp.balance, h.bp.ratePct, h.bp.feePct, h.bp.dayBasis, today);
  const total = tk.balance + (Number(h.bp.balance) || 0);
  const compSplit = mortgage.filterCompsByPostcode(state.comps, h.compPostcode);
  const valuation = mortgage.estimateValueFromComps(compSplit.kept, h.sizeSqm, total, h.homeValue, today, h.assessment, h.assessmentYear || null);
  const calibrated = h.valueBasis === "calibrated" && valuation.available;
  const value = calibrated ? valuation.calibratedValue : Number(h.homeValue) || 0;
  const forecast = value > 0 ? mortgage.ltvForecast(projection, value, h.growthPct, valuation) : null;
  return { h, today, tk, scheduled: Boolean(scheduled), schedule, loanStart, offset, offsetFromTx, creditLatest, creditMonths, projection, total, valuation, calibrated, value, forecast, compSplit };
}

/** LTV over time as an SVG line with the 80% line; tap or drag to read a month. */
function ltvChart(points) {
  const W = 340, H = 190, L = 34, R = 10, T = 10, B = 24;
  const maxLtv = Math.max(...points.map((p) => p.ltv));
  const top = Math.max(0.9, Math.ceil(maxLtv * 10) / 10);
  const x = (i) => L + (i / Math.max(1, points.length - 1)) * (W - L - R);
  const y = (v) => T + (1 - v / top) * (H - T - B);
  const ticks = [];
  for (let v = 0; v <= top + 1e-9; v += top > 1.2 ? 0.4 : 0.2) ticks.push(v);
  const path = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.ltv).toFixed(1)}`).join("");
  const years = Math.round(points.length / 12);
  const step = years > 20 ? 10 : years > 8 ? 5 : years > 3 ? 2 : 1;
  const xTicks = [];
  for (let i = 0; i < points.length; i++) {
    const [yy, mm] = points[i].month.split("-").map(Number);
    if (mm === 1 && yy % step === 0) xTicks.push([i, yy]);
  }
  const hit = points.findIndex((p) => p.ltv <= 0.8);
  return `
    <svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Loan-to-value by month, from ${asPct(points[0].ltv)} to ${asPct(points[points.length - 1].ltv)}">
      ${ticks.map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${Math.round(v * 100)}%</text>`).join("")}
      ${xTicks.map(([i, yy]) => `<text class="axis" x="${x(i)}" y="${H - 6}" text-anchor="middle">${yy}</text>`).join("")}
      <line class="ref" x1="${L}" x2="${W - R}" y1="${y(0.8)}" y2="${y(0.8)}"/>
      <text class="ref-label" x="${W - R}" y="${y(0.8) - 5}" text-anchor="end">80%</text>
      <path class="ltv-line" d="${path}"/>
      ${hit >= 0 ? `<circle class="ltv-dot" cx="${x(hit)}" cy="${y(points[hit].ltv)}" r="4.5"/>` : ""}
      <line class="cursor" id="ltv-cursor" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>
      <circle class="ltv-dot" id="ltv-cursor-dot" r="4.5" visibility="hidden"/>
      <rect class="hit" x="${L}" y="0" width="${W - L - R}" height="${H}" data-l="${L}" data-w="${W - L - R}" data-vw="${W}"/>
    </svg>`;
}

function readoutText(p, calibrated) {
  const parts = [`${monthLabel(p.month, "short")}: LTV ${asPct(p.ltv)}`, `loan ${money(p.balance)}`, `value ${money(p.value)}${calibrated ? " (calibrated)" : ""}`];
  if (p.probability !== null) parts.push(`P(≤80%) ${pct0.format(p.probability * 100)}%`);
  return parts.join(" · ");
}

function wireLtvChart(root, model) {
  const svg = $("svg.chart", root);
  if (!svg || !model.forecast) return;
  const points = model.forecast.points;
  const rect = $("rect.hit", svg);
  const L = Number(rect.dataset.l), Wd = Number(rect.dataset.w), VW = Number(rect.dataset.vw);
  const top = Math.max(0.9, Math.ceil(Math.max(...points.map((p) => p.ltv)) * 10) / 10);
  const readout = $("#ltv-readout", root);
  const initial = readout.textContent;
  const move = (event) => {
    const box = svg.getBoundingClientRect();
    const vx = ((event.clientX - box.left) / box.width) * VW;
    const i = Math.round(Math.min(1, Math.max(0, (vx - L) / Wd)) * (points.length - 1));
    const cx = L + (i / Math.max(1, points.length - 1)) * Wd;
    const cy = 10 + (1 - points[i].ltv / top) * (190 - 10 - 24);
    for (const el of [$("#ltv-cursor", svg)]) { el.setAttribute("x1", cx); el.setAttribute("x2", cx); el.setAttribute("visibility", "visible"); }
    const dot = $("#ltv-cursor-dot", svg);
    dot.setAttribute("cx", cx); dot.setAttribute("cy", cy); dot.setAttribute("visibility", "visible");
    readout.textContent = readoutText(points[i], model.calibrated);
  };
  const leave = () => {
    $("#ltv-cursor", svg).setAttribute("visibility", "hidden");
    $("#ltv-cursor-dot", svg).setAttribute("visibility", "hidden");
    readout.textContent = initial;
  };
  rect.addEventListener("pointermove", move);
  rect.addEventListener("pointerdown", move);
  rect.addEventListener("pointerleave", leave);
}

function renderHome() {
  const root = $("#view-home");
  if (!state.settings.home) {
    root.innerHTML = `
      <div class="card">
        <h2>Your loans and home</h2>
        <p class="muted">Enter your Totalkredit and BoligPrioritet loans and your home's value to see how the loans pay down, your loan-to-value (LTV), and the month it reaches 80%. Add sales of similar homes to estimate the value and the chance your LTV is already 80% or less.</p>
        <div class="btn-row">
          <button class="btn primary" data-action="edit-home">Enter details</button>
          <button class="btn" data-action="import-home">Import from personal_settings.json</button>
        </div>
        <p class="small muted" data-style="margin-top:10px">Everything stays on this phone, like your transactions.</p>
      </div>`;
    return;
  }
  const model = homeModel();
  const { h, valuation, forecast, projection, total, value } = model;
  const ltvNow = value > 0 ? total / value : null;
  const prob = valuation.available ? valuation.probabilityLtv80 : null;
  let reaches = "Add your home value";
  let reachesNote = "";
  if (forecast) {
    if (ltvNow <= 0.8) reaches = "Already there";
    else if (forecast.reaches80) {
      reaches = monthLabel(forecast.reaches80, "short");
      const n = forecast.points.findIndex((p) => p.month === forecast.reaches80) + 1;
      reachesNote = `in ${n >= 24 ? `${pct1.format(n / 12)} years` : `${n} months`}`;
    } else reaches = `Not within ${h.projectionYears} years`;
  }
  const probNotice = prob === null ? "" : prob >= 0.7
    ? `<p class="notice good">Comparable sales suggest a high chance your LTV is at or below 80%.</p>`
    : prob >= 0.4
      ? `<p class="notice">Comparable sales suggest a moderate chance of 80% LTV; check with a formal valuation.</p>`
      : `<p class="notice warn">Comparable sales currently suggest a low chance your LTV is at or below 80%.</p>`;

  const first = projection[0];
  const tkNext = projection.find((r) => r.tkPayment > 0) || first;
  const scheduleByYear = [];
  for (const r of model.schedule || []) {
    const year = r.month.slice(0, 4);
    let y = scheduleByYear[scheduleByYear.length - 1];
    if (!y || y.year !== year) scheduleByYear.push((y = { year, paid: 0, interest: 0, principal: 0, balance: 0 }));
    y.paid += r.tkPayment + r.bpPayment;
    y.interest += r.totalInterest;
    y.principal += r.tkPrincipal + r.bpPrincipal;
    y.balance = r.totalBalance;
  }
  const in12 = projection.slice(0, 12).reduce((s, r) => s + r.totalInterest, 0);
  const at = (years) => projection[Math.min(projection.length, years * 12) - 1];
  const yearly = forecast ? forecast.points.filter((_, i) => i % 12 === 11 || i === 0) : [];
  const over = h.overpayment > 0 && model.tk.balance > 0 ? mortgage.overpaymentScenario(model.tk.balance, h.tk.ratePct, Math.max(1, Math.trunc(model.tk.years)), h.overpayment) : null;
  const pct2 = (x) => `${(Number(x) || 0).toLocaleString("en-GB", { maximumFractionDigits: 4 })}%`;
  const months = model.creditMonths;
  const current = months.find((r) => r.status === "In progress");
  const lastDone = [...months].reverse().find((r) => r.status === "Complete");
  const creditCard = `
    <div class="card">
      <h2>BoligPrioritet interest by month</h2>
      ${months.length ? `
        <p class="sub">Each day: what is owed at the close of the day × ${esc(pct2(h.bp.ratePct))} ÷ ${h.bp.dayBasis} days, plus ${esc(pct2(h.bp.feePct))} of ${money(h.bp.balance)} as the provision fee.</p>
        <div class="kpis">
          ${lastDone ? `<div class="kpi"><div class="label">Charge for ${esc(monthLabel(lastDone.month, "short"))}</div><div class="value num">${money2(lastDone.total)}</div><div class="delta">interest ${money2(lastDone.interest)} + fee ${money2(lastDone.fee)}</div></div>` : ""}
          ${current ? `<div class="kpi"><div class="label">${esc(monthLabel(current.month, "short"))} so far</div><div class="value num">${money2(current.total)}</div><div class="delta">${current.days} days</div></div>
          <div class="kpi"><div class="label">${esc(monthLabel(current.month, "short"))} full month</div><div class="value num">${money2(current.estimate)}</div><div class="delta">the rest at today's balance</div></div>` : ""}
        </div>
        <details><summary>Show every month</summary>
          <table class="data"><thead><tr><th>Month</th><th>Interest</th><th>Fee</th><th>Total</th></tr></thead><tbody>
          ${[...months].reverse().map((r) => `<tr><td>${esc(monthLabel(r.month, "short"))}${r.status === "Complete" ? "" : ` <span class="muted small">(${r.status === "Partial" ? `${r.days} day${r.days === 1 ? "" : "s"}` : "so far"})</span>`}</td><td class="num">${money(r.interest)}</td><td class="num">${money(r.fee)}</td><td class="num">${money2(r.total)}</td></tr>`).join("")}
          </tbody></table>
        </details>
        <div class="chips" role="group" aria-label="Days in the year the bank divides by" data-style="margin-top:8px">
          ${mortgage.DAY_BASES.map((b) => `<button class="chip" data-day-basis="${b}" aria-pressed="${Number(h.bp.dayBasis) === b}">${b}-day year</button>`).join("")}
        </div>
        <p class="small muted">Uses booking dates; days after the newest transaction keep its balance. If a month doesn't match your statement, try the other year length.</p>`
      : `<p class="muted small">Needs Offset account transactions with a balance (sync from the desktop app or import a bank export).</p>`}
    </div>`;
  const byDate = (a, b) => b.saleDate.localeCompare(a.saleDate);
  const comps = [...model.compSplit.kept].sort(byDate);
  const leftOut = [...model.compSplit.excluded].sort(byDate);
  const compButton = (c) => `<button class="tx" data-comp="${esc(c.id)}"><span class="desc">${esc(c.address || "Unnamed sale")}</span><span class="amt num">${money(c.salePrice)}</span><span class="meta">${esc(fullDate(c.saleDate))} · ${esc(pct0.format(c.areaSqm))} m² · ${esc(String(c.distanceKm))} km</span><span class="tag num muted">${money(c.salePrice / c.areaSqm)}/m²</span></button>`;
  const postcodeOf = (c) => mortgage.compPostcode(c.address);

  root.innerHTML = `
    <div class="kpis">
      <div class="kpi"><div class="label">Mortgage today</div><div class="value num">${money(total)}</div><div class="delta">Totalkredit and BoligPrioritet</div></div>
      <div class="kpi"><div class="label">LTV today</div><div class="value num">${ltvNow === null ? "–" : asPct(ltvNow)}</div><div class="delta">${value > 0 ? `on ${money(value)}${model.calibrated ? " (calibrated)" : ""}` : "add your home value"}</div></div>
      <div class="kpi"><div class="label">P(LTV ≤ 80%)</div><div class="value num">${prob === null ? "–" : `${pct1.format(prob * 100)}%`}</div><div class="delta">${valuation.available ? `from ${valuation.compCount} comparable sale${valuation.compCount === 1 ? "" : "s"}` : "add comparable sales"}</div></div>
      <div class="kpi"><div class="label">Reaches 80% LTV</div><div class="value">${esc(reaches)}</div><div class="delta">${esc(reachesNote || (h.growthPct ? `home prices +${h.growthPct}%/yr` : "home value flat"))}</div></div>
    </div>
    ${probNotice}

    <div class="card">
      <h2>LTV forecast</h2>
      <p class="sub">Projected loan balance ÷ home value. The dot marks the first month at or below 80%.</p>
      <div class="chips" role="group" aria-label="Home price growth per year" data-style="margin-bottom:8px">
        ${GROWTH_CHOICES.map((g) => `<button class="chip" data-growth="${g}" aria-pressed="${Number(h.growthPct) === g}">${g ? `+${g}%` : "Flat"}/yr</button>`).join("")}
      </div>
      <div class="chips" role="group" aria-label="Home value used" data-style="margin-bottom:8px">
        <button class="chip" data-basis="stated" aria-pressed="${!model.calibrated}">Your value</button>
        <button class="chip" data-basis="calibrated" aria-pressed="${model.calibrated}" ${valuation.available ? "" : "disabled"}>Calibrated with sales</button>
      </div>
      ${forecast ? `
        <p class="small readout" id="ltv-readout" aria-live="polite">${esc(readoutText(forecast.points[0], model.calibrated))}</p>
        ${ltvChart(forecast.points)}
        <details><summary>Show as table</summary>
          <table class="data"><thead><tr><th>Month</th><th>Loan</th><th>Value</th><th>LTV</th>${valuation.available ? "<th>P(≤80%)</th>" : ""}</tr></thead><tbody>
          ${yearly.map((p) => `<tr><td>${esc(monthLabel(p.month, "short"))}</td><td class="num">${money(p.balance)}</td><td class="num">${money(p.value)}</td><td class="num">${asPct(p.ltv)}</td>${valuation.available ? `<td class="num">${p.probability === null ? "–" : `${pct0.format(p.probability * 100)}%`}</td>` : ""}</tr>`).join("")}
          </tbody></table>
        </details>` : `<p class="muted">Add your home value to see the forecast.</p>`}
      <button class="btn block" data-action="edit-home" data-style="margin-top:10px">Edit loans and home</button>
    </div>

    <div class="card">
      <h2>Loans</h2>
      <table class="data"><thead><tr><th></th><th>Totalkredit</th><th>BoligPrioritet</th></tr></thead><tbody>
        <tr><td>Balance</td><td class="num">${money(model.tk.balance)}</td><td class="num">${money(h.bp.balance)}</td></tr>
        <tr><td>Rate</td><td class="num">${esc(pct2(h.tk.ratePct))}</td><td class="num">${esc(pct2(h.bp.ratePct))}</td></tr>
        <tr><td>Bidrag / provision fee</td><td class="num">${esc(pct2(h.tk.bidragPct))}</td><td class="num">${esc(pct2(h.bp.feePct))}</td></tr>
        <tr><td>Next payment</td><td class="num">${money(tkNext.tkPayment)}<br><span class="muted small">${esc(shortMonth(tkNext.month))}</span></td><td class="num">${money(first.bpPayment)}<br><span class="muted small">${esc(shortMonth(first.month))}</span></td></tr>
        <tr><td>of which interest and fees</td><td class="num">${money(tkNext.tkInterest + tkNext.tkBidrag)}</td><td class="num">${money(first.bpInterest + first.bpFee)}</td></tr>
        <tr><td>In 10 years</td><td class="num">${at(10) ? money(at(10).tkBalance) : "–"}</td><td class="num">${at(10) ? money(at(10).bpBalance) : "–"}</td></tr>
      </tbody></table>
      ${model.scheduled ? `<p class="small muted" data-style="margin:10px 0 0">Totalkredit: ${money(h.tk.originalBalance)} loan, ${model.tk.made} of ${model.tk.total} payments made, ${esc(pct1.format(model.tk.years))} years left.</p>` : ""}
      ${scheduleByYear.length ? `
        <details data-style="margin-top:10px"><summary>Payment schedule by year, from ${esc(monthLabel(model.loanStart.slice(0, 7), "short"))}</summary>
          <table class="data"><thead><tr><th>Year</th><th>Paid</th><th>Interest and fees</th><th>Balance at year end</th></tr></thead><tbody>
          ${scheduleByYear.filter((y) => y.paid > 0 || y.balance > 0).map((y) => `<tr${y.year === model.today.slice(0, 4) ? ' aria-current="true"' : ""}><td>${esc(y.year)}</td><td class="num">${money(y.paid)}</td><td class="num">${money(y.interest)}</td><td class="num">${money(y.balance)}</td></tr>`).join("")}
          </tbody></table>
          <p class="small muted">Totalkredit is paid ${Number(h.tk.paymentsPerYear) === 4 ? "quarterly" : `${esc(String(h.tk.paymentsPerYear))} times a year`} from ${esc(fullDate(h.tk.firstPayment))}. BoligPrioritet uses today's offset for every month.</p>
        </details>` : ""}
      <p class="small muted" data-style="margin:10px 0 0">BoligPrioritet interest is charged on the balance minus your offset savings (${money(model.offset)}${model.offsetFromTx ? `: ${money(h.bp.balance)} credit minus ${money(mortgage.amountOwed(model.creditLatest.balance))} owed on the Offset account on ${esc(fullDate(model.creditLatest.date))}` : ""})${h.bp.interestOnlyUntil ? `, interest-only until ${esc(fullDate(h.bp.interestOnlyUntil))}` : ""}. Interest and fees over the next 12 months: <span class="num">${money(in12)}</span></p>
    </div>
    ${creditCard}

    <div class="card">
      <h2>Pay extra on Totalkredit</h2>
      <label class="inline-input"><span>Extra each month (kr.)</span><input id="overpay" type="number" inputmode="decimal" min="0" step="500" value="${esc(h.overpayment)}"></label>
      <p class="small" id="overpay-result">${over ? `Paid off ${pct1.format(over.yearsSaved)} years sooner (${over.newPayoffMonths} months in all), saving <span class="num">${money(over.interestSaved)}</span> in interest.` : "Enter an amount to see the effect."}</p>
    </div>

    <div class="card">
      <h2>Comparable sales</h2>
      <p class="sub">Recent sales of similar homes nearby. Recent, close and well-matched sales count most.</p>
      <label class="inline-input"><span>Only use sales in postcode</span><input id="comp-postcode" type="text" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" placeholder="All" value="${esc(h.compPostcode)}"></label>
      ${h.compPostcode ? `<p class="small muted">Using ${comps.length} sale${comps.length === 1 ? "" : "s"} in ${esc(h.compPostcode)}${leftOut.length ? `; ${leftOut.length} left out` : ""}. Clear the box to use every sale.</p>` : ""}
      ${valuation.available ? `
        <table class="data"><tbody>
          <tr><td>Weighted price</td><td class="num">${money(valuation.estimatedPpm2)}/m²</td></tr>
          ${valuation.assessmentUsed ? `
          <tr><td>From price per m² <span class="muted small">(${pct0.format((1 - valuation.assessmentShare) * 100)}%)</span></td><td class="num">${money(valuation.ppm2Value)} ± ${money(valuation.ppm2Std)}</td></tr>
          <tr><td>From offentlig vurdering <span class="muted small">(yours × ${esc(valuation.assessmentRatio.toFixed(3))}, ${valuation.assessmentCount} sales; ${pct0.format(valuation.assessmentShare * 100)}%)</span></td><td class="num">${money(valuation.assessmentValue)} ± ${money(valuation.assessmentStd)}</td></tr>
          <tr><td>Estimated value <span class="muted small">(the two mixed)</span></td><td class="num">${money(valuation.estimatedValue)}</td></tr>`
          : `<tr><td>Value at ${esc(pct0.format(h.sizeSqm))} m²</td><td class="num">${money(valuation.estimatedValue)}</td></tr>`}
          <tr><td>Likely range</td><td class="num">${money(valuation.lowValue)} – ${money(valuation.highValue)}</td></tr>
          <tr><td>Calibrated value</td><td class="num">${money(valuation.calibratedValue)}</td></tr>
          <tr><td>LTV on calibrated</td><td class="num">${valuation.ltvOnCalibrated === null ? "–" : asPct(valuation.ltvOnCalibrated)}</td></tr>
          <tr><td>Value needed for 80%</td><td class="num">${money(valuation.valueNeededFor80)}</td></tr>
        </tbody></table>
        <p class="muted small">${valuation.assessmentUsed
          ? `${esc(valuation.assessmentRatio.toFixed(3))} is the weighted median of sale price ÷ offentlig vurdering over the sales with one. Each method counts by how tightly its sales agree; the range is the same mix.`
          : `Offentlig vurdering method not used: ${esc(valuation.assessmentReason)}`}</p>` : `<p class="muted small">${esc(valuation.reason)}</p>`}
      <div class="tx-list" data-style="margin-top:10px">
        ${comps.map(compButton).join("") || `<p class="muted small" data-style="padding:12px">${leftOut.length ? `No sales in ${esc(h.compPostcode)} yet.` : "No sales yet."}</p>`}
      </div>
      ${leftOut.length ? `
        <details data-style="margin-top:10px"><summary>Left out: ${leftOut.length} sale${leftOut.length === 1 ? "" : "s"} outside ${esc(h.compPostcode)}</summary>
          <p class="small muted">${leftOut.some((c) => !postcodeOf(c)) ? "Sales with no postcode in the address are left out too; edit the address to add it. " : ""}They stay saved and come back if you change or clear the postcode.</p>
          <div class="tx-list">${leftOut.map(compButton).join("")}</div>
        </details>` : ""}
      <div class="btn-row" data-style="margin-top:10px">
        <button class="btn" data-action="add-comp">Add a sale</button>
        <button class="btn" data-action="paste-boliga">Paste a list of sales</button>
        <button class="btn" data-action="vur-lookup">Look up offentlig vurderinger</button>
      </div>
    </div>`;
  wireLtvChart(root, model);
}

function numField(name, label, value, attrs = "") {
  return `<label class="field"><span>${label}</span><input name="${name}" type="number" inputmode="decimal" step="any" value="${esc(value)}" ${attrs}></label>`;
}

function editHome() {
  const h = homeSettings();
  const latest = mortgage.latestCreditBalance(state.transactions);
  openSheet(
    `
    <h2>Loans and home</h2>
    <form id="home-form">
      ${numField("homeValue", "Your estimate of the home's value (kr.)", h.homeValue || "", 'min="0" required')}
      ${numField("sizeSqm", "Living area (m²)", h.sizeSqm, 'min="1" required')}
      <label class="field"><span>Your address, with floor and door for a flat (for the vurdering lookup; saved on this phone)</span><input name="address" type="text" autocomplete="off" value="${esc(h.address)}" placeholder="Eksempelvej 1, 2. th, 2100 København Ø"></label>
      ${numField("assessment", "Your offentlig vurdering (kr., optional): with 3 or more sales that have one, the value is also worked out from them", h.assessment || "", 'min="0"')}
      ${numField("assessmentYear", "Its valuation year (vurderingsår; only sales valued the same year count, blank for all)", h.assessmentYear || "", 'min="1900" max="2200" step="1"')}
      <button class="btn block" type="button" id="home-vur">Look up my offentlig vurdering (Datafordeler)</button>
      <p class="small" id="home-vur-result" hidden></p>
      <h3>Totalkredit</h3>
      ${numField("tkBalance", "Balance (kr.)", h.tk.balance, 'min="0"')}
      ${numField("tkRate", "Interest rate (% a year)", h.tk.ratePct, 'min="0"')}
      ${numField("tkBidrag", "Bidrag (% a year, on the balance)", h.tk.bidragPct, 'min="0"')}
      ${numField("tkYears", "Years left (or the loan's full term with the original loan below)", h.tk.years, 'min="0.25"')}
      ${numField("tkOriginal", "Original loan (kr.), to work out today's balance; 0 to use the balance above", h.tk.originalBalance, 'min="0"')}
      <label class="field"><span>First payment date</span><input name="tkFirst" type="date" value="${esc(h.tk.firstPayment)}"></label>
      <label class="field"><span>Payments a year</span><select name="tkPerYear">${[12, 4, 2, 1].map((n) => `<option value="${n}" ${Number(h.tk.paymentsPerYear) === n ? "selected" : ""}>${n}</option>`).join("")}</select></label>
      <h3>BoligPrioritet</h3>
      ${numField("bpBalance", "Credit balance (kr.)", h.bp.balance, 'min="0"')}
      ${numField("bpRate", "Interest rate on the amount owed (% a year)", h.bp.ratePct, 'min="0"')}
      ${numField("bpFee", "Provision fee on the whole credit (% a year)", h.bp.feePct, 'min="0"')}
      ${numField("bpYears", "Years left", h.bp.years, 'min="0.1"')}
      <label class="field"><span>Interest-only until (blank if it already amortizes)</span><input name="bpUntil" type="date" value="${esc(h.bp.interestOnlyUntil)}"></label>
      <h3>Offset savings</h3>
      <label class="field check"><input type="checkbox" name="useOffsetFromTx" ${h.useOffsetFromTx ? "checked" : ""} ${latest ? "" : "disabled"}><span>Use the Offset account's latest balance${latest ? ` (${money(latest.balance)} on ${esc(fullDate(latest.date))}: credit minus what is owed)` : " (no Offset transactions with a balance yet)"}</span></label>
      ${numField("offsetBalance", "Otherwise, offset savings (kr.)", h.offsetBalance, 'min="0"')}
      ${numField("projectionYears", "Years to project", h.projectionYears, 'min="1" max="40" step="1"')}
      <div class="btn-row"><button class="btn primary" type="submit">Save</button><button class="btn" type="button" id="home-cancel">Cancel</button></div>
      <button class="btn block" type="button" data-action="import-home" data-style="margin-top:10px">Import from personal_settings.json</button>
    </form>`,
    (dlg) => {
      $("#home-cancel", dlg).addEventListener("click", closeSheet);
      $("#home-vur", dlg).addEventListener("click", async () => {
        const button = $("#home-vur", dlg);
        const form = $("#home-form", dlg);
        const result = $("#home-vur-result", dlg);
        const show = (message, cls = "small") => {
          result.textContent = message;
          result.className = cls;
          result.hidden = false;
        };
        const address = form.elements.address.value.trim();
        if (!address) return show("Enter your address first.", "small neg");
        const { key } = await store.loadDatafordelerKey();
        if (!key) return show("Save a Datafordeler key first: Home → Comparable sales → Look up offentlig vurderinger (or sync it from the computer).", "small neg");
        button.disabled = true;
        show("Looking up…");
        const out = await vurlookup.lookupVurdering(vurlookup.createClient(key), address);
        button.disabled = false;
        if (!out.ok) return show(`Couldn't look it up: ${out.error}`, "small neg");
        form.elements.assessment.value = out.value;
        form.elements.assessmentYear.value = out.year;
        show(`${money(out.value)} for ${out.year} (${out.matchedAddress}). Save to keep it; sales are then looked up for the same year.`);
      });
      $("#home-form", dlg).addEventListener("submit", async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const n = (k) => Math.max(0, Number(f.get(k)) || 0);
        await saveSettings({
          home: {
            ...h,
            homeValue: n("homeValue"),
            sizeSqm: n("sizeSqm") || DEFAULT_HOME.sizeSqm,
            address: String(f.get("address") || "").trim(),
            assessment: n("assessment"),
            assessmentYear: Math.trunc(n("assessmentYear")),
            tk: {
              balance: n("tkBalance"), ratePct: n("tkRate"), bidragPct: n("tkBidrag"), years: Math.max(0.25, n("tkYears")),
              originalBalance: n("tkOriginal"), firstPayment: String(f.get("tkFirst") || ""), paymentsPerYear: Number(f.get("tkPerYear")) || 12,
            },
            bp: {
              ...h.bp, balance: n("bpBalance"), ratePct: n("bpRate"), feePct: n("bpFee"),
              years: Math.max(0.1, n("bpYears")), interestOnlyUntil: String(f.get("bpUntil") || ""),
            },
            useOffsetFromTx: f.get("useOffsetFromTx") === "on",
            offsetBalance: n("offsetBalance"),
            projectionYears: Math.min(40, Math.max(1, Math.round(n("projectionYears")) || 30)),
          },
        });
        closeSheet();
        render();
        toast("Saved");
      });
    },
  );
}

async function importHome() {
  const file = await pickFile($("#file-json"));
  if (!file) return;
  try {
    const found = mortgage.homeFromSettingsFile(JSON.parse(await file.text()));
    const h = homeSettings();
    await saveSettings({ home: { ...h, ...found, tk: { ...h.tk, ...(found.tk || {}) }, bp: { ...h.bp, ...(found.bp || {}) } } });
    closeSheet();
    render();
    toast(`Imported loan details${h.homeValue ? "" : ". Add your home's value to see LTV."}`);
  } catch (err) {
    toast(`Could not import: ${err instanceof SyntaxError ? "the file is not valid JSON" : err.message}`);
  }
}

async function saveComps(comps) {
  state.comps = comps;
  await store.saveComps(comps);
}

function editComp(id) {
  const c = state.comps.find((x) => x.id === id) || { address: "", saleDate: "", salePrice: "", areaSqm: homeSettings().sizeSqm, distanceKm: 1, matchScore: 0.8, assessment: null };
  const isNew = !state.comps.some((x) => x.id === id);
  openSheet(
    `
    <h2>${isNew ? "Add a sale" : "Edit sale"}</h2>
    <form id="comp-form">
      <label class="field"><span>Address</span><input name="address" value="${esc(c.address)}" autocomplete="off"></label>
      <label class="field"><span>Sale date</span><input name="saleDate" type="date" value="${esc(c.saleDate)}" required></label>
      ${numField("salePrice", "Price (kr.)", c.salePrice, 'min="1" required')}
      ${numField("areaSqm", "Living area (m²)", c.areaSqm, 'min="1" required')}
      ${numField("distanceKm", "Distance from your home (km)", c.distanceKm, 'min="0"')}
      <label class="field"><span>How similar is it?</span><select name="matchScore">
        ${[[1, "Very similar"], [0.8, "Similar"], [0.6, "Somewhat"], [0.4, "Not very"], [0.2, "Hardly"]].map(([v, l]) => `<option value="${v}"${Math.abs(c.matchScore - v) < 0.1 ? " selected" : ""}>${l}</option>`).join("")}
      </select></label>
      ${numField("assessment", "Public assessment, offentlig vurdering (optional, kr.)", c.assessment ?? "", 'min="0"')}
      ${numField("assessmentYear", "Its valuation year (vurderingsår, optional)", c.assessmentYear ?? "", 'min="1900" max="2200" step="1"')}
      <p class="small neg" id="comp-error" hidden></p>
      <div class="btn-row"><button class="btn primary" type="submit">Save</button><button class="btn" type="button" id="comp-cancel">Cancel</button></div>
      ${isNew ? "" : `<button class="btn danger block" type="button" id="comp-delete" data-style="margin-top:10px">Delete sale</button>`}
    </form>`,
    (dlg) => {
      $("#comp-cancel", dlg).addEventListener("click", closeSheet);
      $("#comp-delete", dlg)?.addEventListener("click", async () => {
        await saveComps(state.comps.filter((x) => x.id !== id));
        closeSheet();
        render();
      });
      $("#comp-form", dlg).addEventListener("submit", async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const assessment = String(f.get("assessment") || "").trim();
        const next = mortgage.normalizeComp({
          address: f.get("address"), saleDate: f.get("saleDate"), salePrice: f.get("salePrice"), areaSqm: f.get("areaSqm"),
          distanceKm: f.get("distanceKm"), matchScore: f.get("matchScore"), assessment: assessment ? assessment : null,
          assessmentYear: String(f.get("assessmentYear") || "").trim() || null,
          source: isNew ? "manual" : c.source,
        });
        const error = $("#comp-error", dlg);
        if (!next) {
          error.textContent = "A sale needs a date, a price and a living area.";
          error.hidden = false;
          return;
        }
        const others = state.comps.filter((x) => x.id !== id);
        if (others.some((x) => x.key === next.key)) {
          error.textContent = "That sale is already in the list.";
          error.hidden = false;
          return;
        }
        await saveComps([...others, next]);
        closeSheet();
        render();
      });
    },
  );
}

function pasteBoliga() {
  openSheet(
    `
    <h2>Paste sales</h2>
    <p class="muted small">Paste either a table of sales with a header row (comma, semicolon or tab separated, with columns for the sale date, living area in m² and price; address and trade type are read too), or the results list copied from Boliga's sold homes (Salg → Solgte boliger).</p>
    <form id="paste-form">
      <label class="field"><span>Copied text</span><textarea name="text" rows="6"></textarea></label>
      <label class="field check"><input type="checkbox" name="family"><span>Include family sales (Fam. Salg). They are often below market price, so they are left out unless ticked.</span></label>
      <details id="paste-boliga-size"><summary class="small">Size for a Boliga list</summary>
        <p class="muted small">Boliga's lists don't show each home's size, so it comes from the page address's size filter, or the number below. Tables use their own size column.</p>
        <label class="field"><span>Page address (optional, for the size filter)</span><input name="url" type="url" inputmode="url" autocomplete="off" placeholder="https://www.boliga.dk/salg/resultater?…"></label>
        ${numField("area", "Otherwise, living area for these sales (m²)", homeSettings().sizeSqm, 'min="1"')}
      </details>
      <details id="paste-vurdering"><summary class="small">Offentlig vurderinger (optional)</summary>
        <p class="muted small">Boliga's lists don't show them. Paste one sale per line: address; offentlig vurdering; vurderingsår (year optional; semicolons, tabs or | between). They are matched to these sales and the ones already saved by street, number, floor and door; the postcode and town don't matter. You can paste only this box to add valuations to saved sales.</p>
        <label class="field"><span>Address; vurdering; year</span><textarea name="vurdering" rows="4" placeholder="Eksempelvej 3, 2. tv; 2.400.000; 2024"></textarea></label>
      </details>
      <p class="small" id="paste-result" hidden></p>
      <div class="btn-row"><button class="btn primary" type="submit">Add sales</button><button class="btn" type="button" id="paste-cancel">Cancel</button></div>
    </form>`,
    (dlg) => {
      $("#paste-cancel", dlg).addEventListener("click", closeSheet);
      $("#paste-form", dlg).addEventListener("submit", async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const text = String(f.get("text") || "");
        const vurderingText = String(f.get("vurdering") || "");
        const result = $("#paste-result", dlg);
        const fail = (message) => {
          result.textContent = message;
          result.className = "small neg";
          result.hidden = false;
        };
        const vurdering = mortgage.parseVurderingLines(vurderingText);
        if (!text.trim() && !vurderingText.trim()) return fail("Paste a list of sales, offentlig vurderinger, or both.");
        if (vurderingText.trim() && !vurdering.rows.length) {
          $("#paste-vurdering", dlg).open = true;
          return fail("Couldn't read any offentlig vurdering: each line needs an address, then a semicolon, tab or |, then the amount.");
        }
        let comps = state.comps;
        let added = 0;
        const notes = [];
        let table = {};
        if (text.trim()) {
          table = mortgage.parseCompsTable(text, { includeFamilySales: f.get("family") === "on" });
          const out = table.columns ? table : mortgage.parseBoligaText(text, String(f.get("url") || ""), 0.8, Number(f.get("area")) || 0);
          if (!out.ok) {
            return fail(table.columns && table.skippedFamily ? `All ${table.skippedFamily} sales are family sales. Tick “Include family sales” to add them.` : out.error);
          }
          ({ comps, added } = mortgage.mergeComps(state.comps, out.comps));
          if (out.comps.length > added) notes.push(`${out.comps.length - added} already listed`);
          if (table.columns && table.skippedFamily) notes.push(`${table.skippedFamily} family sale${table.skippedFamily === 1 ? "" : "s"} left out`);
          if (table.columns && table.skippedInvalid) notes.push(`${table.skippedInvalid} without a date, size or price`);
        }
        let valued = null;
        if (vurdering.rows.length) {
          valued = mortgage.applyVurderinger(comps, vurdering.rows);
          comps = valued.comps;
          if (valued.unmatched.length) notes.push(`no sale found for ${valued.unmatched.length} vurdering${valued.unmatched.length === 1 ? "" : "er"}: ${valued.unmatched.slice(0, 3).join("; ")}${valued.unmatched.length > 3 ? " …" : ""}`);
        }
        await saveComps(comps);
        closeSheet();
        render();
        const parts = [];
        if (text.trim()) parts.push(`Added ${added} sale${added === 1 ? "" : "s"}`);
        if (valued) parts.push(`${text.trim() ? "o" : "O"}ffentlig vurdering set on ${valued.updated} sale${valued.updated === 1 ? "" : "s"}`);
        toast(`${parts.join(", ")}${notes.length ? ` (${notes.join(", ")})` : ""}`);
      });
    },
  );
}

async function lookupVurderinger() {
  const savedKey = (await store.loadDatafordelerKey()).key;
  const missing = state.comps.filter((c) => !(Number(c.assessment) > 0) && String(c.address || "").trim()).length;
  const h = homeSettings();
  openSheet(
    `
    <h2>Look up offentlig vurderinger</h2>
    <p class="muted small">Looks up the offentlig vurdering of each saved sale that has none, by its address, in Datafordeler (the Danish public data service). Flats need their floor and door in the address. ${h.assessmentYear ? `Valuations from ${esc(h.assessmentYear)}, your vurderingsår, are taken when there is one; otherwise the newest.` : "The newest valuation is taken; set your vurderingsår under Loans and home to prefer that year."}</p>
    <p class="small">${missing} sale${missing === 1 ? "" : "s"} without one.</p>
    <form id="vur-form">
      <label class="field"><span>Datafordeler API key ${savedKey ? "(saved on this phone)" : "(free at portal.datafordeler.dk)"}</span><input name="key" type="password" autocomplete="off" placeholder="${savedKey ? "Leave empty to keep the saved key" : "Paste the key"}"></label>
      <p class="muted small">The key is saved on this phone and travels in the encrypted sync and backup files, so saving it here or on the computer sets up both (the one saved last wins). Only the addresses are sent, to graphql.datafordeler.dk.</p>
      <p class="small" id="vur-result" hidden></p>
      <div class="btn-row"><button class="btn primary" type="submit" ${missing ? "" : "disabled"}>Look up</button>${savedKey ? '<button class="btn" type="button" id="vur-forget">Forget key</button>' : ""}<button class="btn" type="button" id="vur-cancel">Close</button></div>
    </form>`,
    (dlg) => {
      $("#vur-cancel", dlg).addEventListener("click", closeSheet);
      const forget = $("#vur-forget", dlg);
      if (forget) forget.addEventListener("click", async () => {
        await store.saveDatafordelerKey("");
        closeSheet();
        toast("Datafordeler key forgotten");
      });
      $("#vur-form", dlg).addEventListener("submit", async (e) => {
        e.preventDefault();
        const typed = String(new FormData(e.currentTarget).get("key") || "").trim();
        const key = typed || savedKey;
        const result = $("#vur-result", dlg);
        const show = (message, cls = "small") => {
          result.textContent = message;
          result.className = cls;
          result.hidden = false;
        };
        if (!key) return show("Paste a Datafordeler API key first.", "small neg");
        const button = $("button[type=submit]", dlg);
        button.disabled = true;
        const out = await vurlookup.fillMissing(vurlookup.createClient(key), state.comps, h.assessmentYear || null,
          (i, n) => show(i < n ? `Looking up ${i + 1} of ${n}…` : "Done."));
        if (typed && !out.stopped) await store.saveDatafordelerKey(typed);
        if (out.updated) {
          await saveComps(out.comps);
          render();
        }
        button.disabled = false;
        if (out.stopped) {
          return show(/DAF-AUTH/.test(out.stopped)
            ? `Datafordeler refused the key (${out.stopped}). New keys can take a few minutes to start working.`
            : "Couldn't reach Datafordeler with this key. Check the key (new keys can take a few minutes to start working) and the connection.", "small neg");
        }
        const reasons = out.failed.slice(0, 5).map((f) => `${f.address}: ${f.error}`).join("\n");
        show(`Offentlig vurdering found for ${out.updated} sale${out.updated === 1 ? "" : "s"}.${out.failed.length ? ` Not found for ${out.failed.length}:\n${reasons}${out.failed.length > 5 ? "\n…" : ""}` : ""}`,
          out.failed.length ? "small pre-line" : "small");
      });
    },
  );
}

// ---------- settings ----------

function driveCard() {
  const d = driveSettings();
  const when = (iso) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
  if (!d.clientId) {
    return `
    <div class="card">
      <h2>Google Drive sync</h2>
      <p class="sub">Sync with the desktop app through your Google Drive, no file picking.</p>
      <p class="small muted">Signs in to Google with the narrowest Drive permission: the app can only see the files it creates in a “Finance Sync” folder. Files are encrypted with your password before they leave the phone. Needs a Google Cloud Client ID; see the README.</p>
      <button class="btn block" data-action="drive-connect">Connect Google Drive</button>
    </div>`;
  }
  const status = [
    d.lastUploadedAt ? `Last synced ${esc(when(d.lastUploadedAt))}.` : "Not synced yet.",
    d.lastImportedAt ? `Desktop changes last received ${esc(when(d.lastImportedAt))}.` : "",
  ].filter(Boolean).join(" ");
  return `
    <div class="card">
      <h2>Google Drive sync</h2>
      <p class="sub">${status}</p>
      <button class="btn primary block" data-action="drive-sync" ${state.driveBusy ? "disabled" : ""}>${state.driveBusy ? "Syncing…" : "Sync with Google Drive"}</button>
      <p class="small muted" data-style="margin:10px 0 8px">Gets the desktop's changes, then uploads this phone's. Google may ask you to confirm your account about once an hour.</p>
      <button class="btn block" data-action="drive-disconnect">Disconnect Google Drive</button>
    </div>`;
}

function renderSettings() {
  const root = $("#view-settings");
  const s = state.settings;
  const demoCount = state.transactions.filter((r) => r.demo).length;
  root.innerHTML = `
    <div class="card">
      <h2>Accounts</h2>
      <p class="sub">Imports are filed under one of these. Transactions in an account named “Offset” count as savings.</p>
      <ul class="list-plain">
        ${s.accounts.map((a, i) => `<li><span>${esc(a)}</span><button class="icon-btn" data-remove-account="${i}" aria-label="Remove ${esc(a)}">✕</button></li>`).join("")}
      </ul>
      <button class="btn block" data-action="add-account" data-style="margin-top:8px">Add account</button>
    </div>

    <div class="card">
      <h2>Fixed bills</h2>
      <p class="sub">Used for the expected-bills forecast on the Budget tab.</p>
      <ul class="list-plain">
        ${(s.bills || []).map((b, i) => `<li><span>${esc(b.name)} <span class="muted small">${esc(b.frequency)}${b.first_due ? ` from ${esc(b.first_due)}` : ""}</span></span><span class="num">${money(b.amount)} <button class="icon-btn" data-remove-bill="${i}" aria-label="Remove ${esc(b.name)}">✕</button></span></li>`).join("") || `<li class="muted">No bills yet.</li>`}
      </ul>
      <div class="btn-row" data-style="margin-top:8px">
        <button class="btn" data-action="add-bill">Add bill</button>
        <button class="btn" data-action="import-bills">Import from personal_settings.json</button>
      </div>
    </div>

    <div class="card">
      <h2>Netted categories</h2>
      <p class="sub">Money in and out of these categories is added together per account and month. Only the difference counts in Overview and Budget, as a cost or income in the category you choose. Transactions themselves are not changed.</p>
      <ul class="list-plain">
        ${(s.netCategories || []).map((r, i) => `<li><span>${esc(r.category)} <span class="muted">→ ${esc(r.reportAs)}</span></span><button class="icon-btn" data-remove-net="${i}" aria-label="Stop netting ${esc(r.category)}">✕</button></li>`).join("") || `<li class="muted">None.</li>`}
      </ul>
      <button class="btn block" data-action="add-net" data-style="margin-top:8px">Add netted category</button>
    </div>

    <div class="card">
      <h2>Appearance</h2>
      <div class="chips" role="group" aria-label="Theme">
        ${[["auto", "Match phone"], ["light", "Light"], ["dark", "Dark"]].map(([k, l]) => `<button class="chip" data-theme-choice="${k}" aria-pressed="${s.theme === k}">${l}</button>`).join("")}
      </div>
    </div>

    ${lockCard()}

    ${driveCard()}

    <div class="card">
      <h2>Backup and sync</h2>
      <p class="sub">${state.transactions.length} transactions stored on this device${state.persisted ? ", protected from automatic clean-up" : ""}.</p>
      <p class="small muted">Export makes a password-protected file of everything. Keep it as a backup, or save it to your Google Drive sync folder (or open it in the desktop app's Sync with Finance Pocket) to move your transactions, categories and comparable sales there. The password is remembered until you close the app.</p>
      <button class="btn primary block" data-action="export">Export backup / sync file</button>
      <p class="small muted" data-style="margin:14px 0 8px">Import the desktop's file (finance-desktop-sync.json in your sync folder) or one from another phone. New transactions are added and the most recently edited categories win; nothing is deleted.</p>
      <button class="btn block" data-action="import-sync">Import sync file</button>
      <p class="small muted" data-style="margin:14px 0 8px">Restore replaces everything on this device with a backup.</p>
      <button class="btn block" data-action="restore">Restore backup</button>
    </div>

    <div class="card">
      <h2>Delete data</h2>
      ${demoCount ? `<button class="btn block" data-action="remove-demo" data-style="margin-bottom:8px">Remove ${demoCount} example transactions</button>` : ""}
      <button class="btn danger block" data-action="delete-all">Delete all data on this device</button>
    </div>

    <div class="card small">
      <h2>Privacy</h2>
      <p class="muted">Finance Pocket has no server. Bank files are read in the browser and kept in this browser's storage on this device. The page may only contact Google, and only if you connect Google Drive; it uses no API keys and no analytics. Categories are suggested from keywords, offline. <a href="privacy.html">Privacy policy</a></p>
      <p class="muted">Version ${VERSION}</p>
    </div>`;
}

/** Ask for a password in a sheet; resolves to the password, or null if cancelled. */
function askPassword({ title, text, confirm = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      closeSheet();
      resolve(value);
    };
    openSheet(
      `
      <h2>${esc(title)}</h2>
      <p class="muted small">${esc(text)}</p>
      <form id="pw-form">
        <label class="field"><span>Password</span><input type="password" id="pw1" autocomplete="${confirm ? "new-password" : "current-password"}" required ${confirm ? `minlength="${MIN_PASSWORD_LENGTH}"` : ""}></label>
        ${confirm ? `<label class="field"><span>Repeat password</span><input type="password" id="pw2" autocomplete="new-password" required></label>` : ""}
        <p class="small neg" id="pw-error" hidden></p>
        <div class="btn-row"><button class="btn primary" type="submit">Continue</button><button class="btn" type="button" id="pw-cancel">Cancel</button></div>
      </form>`,
      (dlg) => {
        $("#pw1", dlg).focus();
        $("#pw-cancel", dlg).addEventListener("click", () => finish(null));
        dlg.addEventListener("close", () => finish(null), { once: true });
        $("#pw-form", dlg).addEventListener("submit", (e) => {
          e.preventDefault();
          const pw = $("#pw1", dlg).value;
          const error = $("#pw-error", dlg);
          if (confirm && pw.length < MIN_PASSWORD_LENGTH) {
            error.textContent = `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
            error.hidden = false;
          } else if (confirm && pw !== $("#pw2", dlg).value) {
            error.textContent = "The passwords do not match.";
            error.hidden = false;
          } else {
            finish(pw);
          }
        });
      },
    );
  });
}

/** Pick a backup or sync file and return its decrypted contents, or null. */
async function readSyncFile() {
  const file = await pickFile($("#file-json"));
  if (!file) return null;
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw new Error("the file is not valid JSON");
  }
  if (!isEncrypted(data)) return data;
  if (state.syncPassword) {
    try {
      return await decryptBackup(data, state.syncPassword);
    } catch (err) {
      if (!/Wrong password/.test(err.message)) throw err;
    }
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const password = await askPassword({
      title: "Enter the file's password",
      text: attempt ? "That password did not work. Try again." : "This file is password protected.",
    });
    if (password === null) return null;
    toast("Decrypting…");
    try {
      const out = await decryptBackup(data, password);
      state.syncPassword = password;
      return out;
    } catch (err) {
      if (!/Wrong password/.test(err.message)) throw err;
    }
  }
  throw new Error("wrong password");
}

/** Merge a decrypted sync file into this device; returns a summary for a toast. */
async function applySyncData(data) {
  const { transactions, comps, budgets, bills } = readBackup(data);
  const { changed, added, updated, unchanged } = mergeTransactions(state.transactions, transactions);
  const compMerge = mortgage.mergeComps(state.comps, comps);
  if (compMerge.added) await saveComps(compMerge.comps);
  const takeBudgets = incomingBudgetsWin(budgetsBlock(state.settings), budgets);
  if (takeBudgets) {
    await saveSettings({ budgets: budgets.categories, accountBudgets: budgets.accounts, savingsGoal: budgets.savingsGoal ?? state.settings.savingsGoal, budgetsUpdatedAt: budgets.updatedAt });
  }
  const takeBills = incomingBillsWin(billsBlock(state.settings), bills);
  if (takeBills) await saveSettings({ bills: bills.items, billsUpdatedAt: bills.updatedAt });
  const takeKey = await takeIncomingKey(data);
  await store.putTransactions(changed);
  const byId = new Map(changed.map((r) => [r.id, r]));
  const known = new Set(state.transactions.map((r) => r.id));
  state.transactions = state.transactions.map((r) => byId.get(r.id) || r).concat(changed.filter((r) => !known.has(r.id)));
  if (added) state.period = newestPeriod();
  render();
  return `${added} added, ${updated} recategorized, ${unchanged} already up to date${compMerge.added ? `; ${compMerge.added} comparable sale${compMerge.added === 1 ? "" : "s"} added` : ""}${takeBudgets ? "; budgets updated" : ""}${takeBills ? "; bills updated" : ""}${takeKey ? "; Datafordeler key updated" : ""}`;
}

/** Saves the Datafordeler key from a sync or backup file when it should replace this phone's. */
async function takeIncomingKey(data) {
  const local = await store.loadDatafordelerKey();
  const taken = vurlookup.incomingKey(local.key, local.updatedAt, data);
  if (taken) await store.saveDatafordelerKey(taken.key, taken.updatedAt);
  return Boolean(taken);
}

async function importSync() {
  try {
    const data = await readSyncFile();
    if (!data) return;
    toast(`Synced: ${await applySyncData(data)}`);
  } catch (err) {
    toast(`Could not import: ${err.message}`);
  }
}

/** Everything on the device, encrypted; this device's Google Drive connection is left out. */
async function encryptedBackup(password) {
  const { drive: _drive, ...shared } = state.settings;
  const saved = await store.loadDatafordelerKey();
  return encryptBackup(makeBackup(state.transactions, shared, undefined, state.comps, budgetsBlock(state.settings), billsBlock(state.settings),
    vurlookup.keySyncBlock(saved.key, saved.updatedAt)), password);
}

async function exportBackup() {
  const password = state.syncPassword || await askPassword({
    title: "Protect the file with a password",
    text: "You will need this password to open the file in the desktop app or to restore it. It cannot be recovered if forgotten.",
    confirm: true,
  });
  if (password === null) return;
  state.syncPassword = password;
  toast("Encrypting…");
  const data = await encryptedBackup(password);
  // Local date and time, so the desktop can tell several exports on one day apart.
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const name = `finance-pocket-backup-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.json`;
  const file = new File([JSON.stringify(data, null, 1)], name, { type: "application/json" });
  if (navigator.canShare && navigator.canShare({ files: [file] }) && /Mobi|Android|iPhone|iPad/.test(navigator.userAgent)) {
    try {
      await navigator.share({ files: [file], title: name });
      return;
    } catch (err) {
      if (err.name === "AbortError") return;
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  toast("Backup saved");
}

async function restoreBackup() {
  try {
    const data = await readSyncFile();
    if (!data) return;
    const { transactions, settings, comps: backupComps } = readBackup(data);
    if (!confirm(`Replace the ${state.transactions.length} transactions on this device with the ${transactions.length} in the backup?`)) return;
    const { drive: _ignored, ...restored } = settings || {};
    const merged = { ...store.DEFAULT_SETTINGS, ...restored, ...(state.settings.drive ? { drive: state.settings.drive } : {}) };
    const comps = mortgage.mergeComps([], backupComps).comps;
    await store.replaceAll(transactions, merged, comps);
    await takeIncomingKey(data);
    state.transactions = transactions;
    state.comps = comps;
    state.settings = merged;
    applyTheme();
    render();
    toast(`Restored ${transactions.length} transactions`);
  } catch (err) {
    toast(`Could not restore: ${err.message}`);
  }
}

// ---------- Google Drive ----------

const driveSettings = () => state.settings.drive || {};

function connectDrive() {
  openSheet(
    `
    <h2>Connect Google Drive</h2>
    <p class="muted small">Paste the Client ID of the “Web application” sign-in you made in Google Cloud. It ends in .apps.googleusercontent.com.</p>
    <form id="drive-form">
      <label class="field"><span>Google Client ID</span><input id="drive-client" autocomplete="off" autocapitalize="off" spellcheck="false" required></label>
      <p class="small neg" id="drive-error" hidden></p>
      <div class="btn-row"><button class="btn primary" type="submit">Save</button><button class="btn" type="button" id="drive-cancel">Cancel</button></div>
    </form>`,
    (dlg) => {
      $("#drive-client", dlg).focus();
      $("#drive-cancel", dlg).addEventListener("click", closeSheet);
      $("#drive-form", dlg).addEventListener("submit", async (e) => {
        e.preventDefault();
        const value = $("#drive-client", dlg).value.trim();
        if (!drive.isClientId(value)) {
          $("#drive-error", dlg).textContent = "That does not look like a Google Client ID.";
          $("#drive-error", dlg).hidden = false;
          return;
        }
        await saveSettings({ drive: { clientId: value } });
        closeSheet();
        renderSettings();
        drive.loadGoogleSignIn().catch(() => {});
        toast("Google Drive connected. Tap Sync with Google Drive.");
      });
    },
  );
}

async function disconnectDrive() {
  if (!confirm("Disconnect Google Drive on this phone? The files already in Drive stay there.")) return;
  drive.forgetToken();
  const { drive: _drive, ...rest } = state.settings;
  state.settings = rest;
  await store.saveSettings(state.settings);
  renderSettings();
  toast("Google Drive disconnected");
}

async function syncDrive() {
  const { clientId } = driveSettings();
  if (!clientId || state.driveBusy) return;
  state.driveBusy = true;
  renderSettings();
  try {
    // Ask Google first, while the tap still counts as the user's action (popups need it).
    await drive.loadGoogleSignIn();
    const token = await drive.getToken(clientId);
    const password = state.syncPassword || await askPassword({
      title: "Sync password",
      text: "The same password as on the desktop. It encrypts the files in Google Drive and cannot be recovered if forgotten.",
      confirm: true,
    });
    if (password === null) return;
    toast("Syncing with Google Drive…");
    const { state: next, imported } = await drive.syncRound(drive.createDrive(token), driveSettings(), {
      importText: async (text) => {
        let envelope;
        try {
          envelope = JSON.parse(text);
        } catch {
          throw new Error("the desktop's file in Google Drive is not valid JSON");
        }
        const data = isEncrypted(envelope) ? await decryptBackup(envelope, password) : envelope;
        return applySyncData(data);
      },
      makeText: async () => JSON.stringify(await encryptedBackup(password)),
    });
    state.syncPassword = password;
    await saveSettings({ drive: { ...next, clientId } });
    toast(imported ? `Synced with Google Drive: ${imported}` : "Synced with Google Drive: nothing new from the desktop; this phone's file is uploaded");
  } catch (err) {
    if (/Wrong password/.test(err.message)) {
      state.syncPassword = null;
      toast("Could not sync: wrong password for the desktop's file");
    } else if (err instanceof drive.DriveError && err.status === 401) {
      drive.forgetToken();
      toast("Google sign-in expired. Tap Sync again.");
    } else {
      toast(`Could not sync: ${err.message}`);
    }
  } finally {
    state.driveBusy = false;
    if (state.view === "settings") renderSettings();
  }
}

function addNetCategory() {
  const used = new Set((state.settings.netCategories || []).map((r) => r.category));
  const options = (list) => list.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
  const categories = allCategories().filter((c) => !used.has(c) && c !== "Transfer");
  openSheet(
    `
    <h2>Net a category</h2>
    <p class="muted small">For example, work expenses that are paid back: the money out and the money back cancel out, and only what is left counts.</p>
    <form id="net-form">
      <label class="field"><span>Category to net</span><select id="net-cat" required>${options(categories)}</select></label>
      <label class="field"><span>Count what is left as</span><select id="net-as" required>${options(allCategories().filter((c) => c !== "Transfer"))}</select></label>
      <p class="small neg" id="net-error" hidden></p>
      <div class="btn-row"><button class="btn primary" type="submit">Save</button><button class="btn" type="button" id="net-cancel">Cancel</button></div>
    </form>`,
    (dlg) => {
      if ($("#net-as", dlg).querySelector('option[value="Entertainment"]')) $("#net-as", dlg).value = "Entertainment";
      $("#net-cancel", dlg).addEventListener("click", closeSheet);
      $("#net-form", dlg).addEventListener("submit", async (e) => {
        e.preventDefault();
        const category = $("#net-cat", dlg).value;
        const reportAs = $("#net-as", dlg).value;
        if (category === reportAs) {
          $("#net-error", dlg).textContent = "Choose a different category to count it as.";
          $("#net-error", dlg).hidden = false;
          return;
        }
        await saveSettings({ netCategories: [...(state.settings.netCategories || []), { category, reportAs }] });
        closeSheet();
        render();
        toast(`${category} is now netted into ${reportAs}`);
      });
    },
  );
}

function addBill() {
  openSheet(
    `
    <h2>Add fixed bill</h2>
    <form id="bill-form">
      <label class="field"><span>Name</span><input name="name" required autocomplete="off"></label>
      <label class="field"><span>Amount (kr.)</span><input name="amount" type="number" inputmode="decimal" min="0" step="any" required></label>
      <label class="field"><span>How often</span><select name="frequency"><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="annual">Yearly</option></select></label>
      <label class="field"><span>First payment month (for quarterly or yearly)</span><input name="first_due" type="month"></label>
      <div class="btn-row"><button class="btn primary" type="submit">Add</button><button class="btn" type="button" id="bill-cancel">Cancel</button></div>
    </form>`,
    (dlg) => {
      $("#bill-cancel", dlg).addEventListener("click", closeSheet);
      $("#bill-form", dlg).addEventListener("submit", async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const due = String(f.get("first_due") || "");
        const bill = { name: String(f.get("name")).trim(), amount: Number(f.get("amount")), frequency: String(f.get("frequency")), account: "", first_due: due ? `${due}-01` : "" };
        await saveBills([...(state.settings.bills || []), bill]);
        closeSheet();
        render();
      });
    },
  );
}

async function importBills() {
  const file = await pickFile($("#file-json"));
  if (!file) return;
  try {
    const bills = billsFromSettingsFile(JSON.parse(await file.text()));
    if (!confirm(`Replace your fixed bills with the ${bills.length} in this file? Only the bills are read; nothing else from the file is kept.`)) return;
    await saveBills(bills);
    render();
    toast(`Imported ${bills.length} bills`);
  } catch (err) {
    toast(`Could not import: ${err instanceof SyntaxError ? "the file is not valid JSON" : err.message}`);
  }
}

// ---------- events ----------

document.addEventListener("click", async (event) => {
  const target = event.target.closest("button");
  if (!target) return;
  const d = target.dataset;
  if (d.view) return show(d.view);
  if (d.tx) return editTransaction(d.tx);
  if (d.kpi) return showKpi(d.kpi);
  if (d.filter) {
    state.txFilter = d.filter;
    return renderTransactions();
  }
  if (d.scope) {
    state.budgetScope = d.scope;
    return state.view === "overview" ? renderOverview() : renderBudget();
  }
  if (d.period && target.closest(".history")) {
    // A month bar in the year view opens that month.
    state.periodKind = period.kindOf(d.period);
    state.period = d.period;
    return render();
  }
  if (d.periodKind) return switchPeriodKind(d.periodKind);
  if (d.setBudget !== undefined) {
    event.preventDefault(); // inside a <summary>: don't open or close the row
    return editCategoryBudget(d.setBudget);
  }
  if (d.comp) return editComp(d.comp);
  if (d.growth !== undefined) {
    await saveSettings({ home: { ...homeSettings(), growthPct: Number(d.growth) } });
    return renderHome();
  }
  if (d.basis) {
    await saveSettings({ home: { ...homeSettings(), valueBasis: d.basis } });
    return renderHome();
  }
  if (d.dayBasis) {
    const h = homeSettings();
    await saveSettings({ home: { ...h, bp: { ...h.bp, dayBasis: Number(d.dayBasis) } } });
    return renderHome();
  }
  if (d.themeChoice) {
    await saveSettings({ theme: d.themeChoice });
    applyTheme();
    return renderSettings();
  }
  if (d.removeAccount !== undefined) {
    const accounts = state.settings.accounts.filter((_, i) => i !== Number(d.removeAccount));
    await saveSettings({ accounts });
    return renderSettings();
  }
  if (d.removeNet !== undefined) {
    await saveSettings({ netCategories: (state.settings.netCategories || []).filter((_, i) => i !== Number(d.removeNet)) });
    return render();
  }
  if (d.removeBill !== undefined) {
    await saveBills(state.settings.bills.filter((_, i) => i !== Number(d.removeBill)));
    return renderSettings();
  }
  switch (d.action) {
    case "import":
      return importFlow();
    case "demo":
      return loadDemo();
    case "go-review":
      state.txFilter = "review";
      return show("transactions");
    case "accept-all":
      return acceptAll();
    case "edit-budgets":
      return editBudgets();
    case "edit-savings-goal":
      return editSavingsGoal();
    case "add-account": {
      const name = (prompt("Account name (for example Personal or Common)") || "").trim();
      if (name && !state.settings.accounts.includes(name)) {
        await saveSettings({ accounts: [...state.settings.accounts, name] });
        renderSettings();
      }
      return;
    }
    case "add-bill":
      return addBill();
    case "add-net":
      return addNetCategory();
    case "edit-home":
      return editHome();
    case "import-home":
      return importHome();
    case "add-comp":
      return editComp("");
    case "vur-lookup":
      return lookupVurderinger();
    case "paste-boliga":
      return pasteBoliga();
    case "import-bills":
      return importBills();
    case "export":
      return exportBackup();
    case "lock-on":
      return turnOnLock();
    case "lock-now":
      return lockApp();
    case "lock-off":
      return turnOffLock();
    case "lock-change-pin":
      return changeLockPin();
    case "drive-connect":
      return connectDrive();
    case "drive-sync":
      return syncDrive();
    case "drive-disconnect":
      return disconnectDrive();
    case "restore":
      return restoreBackup();
    case "import-sync":
      return importSync();
    case "remove-demo": {
      const ids = state.transactions.filter((r) => r.demo).map((r) => r.id);
      await store.deleteTransactions(ids);
      state.transactions = state.transactions.filter((r) => !r.demo);
      render();
      return toast("Example data removed");
    }
    case "delete-all":
      if (!confirm("Delete every transaction, budget, setting, loan detail and comparable sale on this device? This cannot be undone without a backup.")) return;
      await store.replaceAll([], { ...store.DEFAULT_SETTINGS }, []);
      await store.saveDatafordelerKey("");
      state.transactions = [];
      state.comps = [];
      state.settings = { ...store.DEFAULT_SETTINGS };
      applyTheme();
      render();
      return toast("All data deleted");
  }
});

document.addEventListener("change", async (event) => {
  if (event.target.id === "comp-postcode") {
    const code = event.target.value.trim();
    if (code && !/^\d{4}$/.test(code)) {
      toast("A postcode has four digits");
      return renderHome();
    }
    await saveSettings({ home: { ...homeSettings(), compPostcode: code } });
    return renderHome();
  }
  if (event.target.id !== "overpay") return;
  await saveSettings({ home: { ...homeSettings(), overpayment: Math.max(0, Number(event.target.value) || 0) } });
  renderHome();
});

$("#month-picker").addEventListener("change", (e) => {
  state.period = e.target.value;
  if (state.txFilter === "review") state.txFilter = "all";
  render();
});

// Remember which budget rows are open, so editing a transaction keeps them open.
document.addEventListener(
  "toggle",
  (e) => {
    const key = e.target.dataset?.budgetRow;
    if (!key) return;
    if (e.target.open) state.openBudgetRows.add(key);
    else state.openBudgetRows.delete(key);
  },
  true,
);

sheet().addEventListener("click", (e) => {
  if (e.target === sheet()) closeSheet(); // tap on the backdrop
});


// ---------- app lock ----------

// Face ID / fingerprint (a passkey made on this phone) or a backup PIN before the app shows
// anything. The lock is kept apart from the synced settings, so it never travels in a sync file
// and a restore does not remove it. It locks opening the app; it does not encrypt the data.
const appLock = { config: null, locked: false, hiddenAt: null, pinFailures: 0, lastPinFailure: 0, checkedPasskey: null };
const lockSite = () => ({ rpId: location.hostname, origin: location.origin });

function lockCard() {
  const on = Boolean(appLock.config);
  const can = appLock.checkedPasskey;
  return `
    <div class="card">
      <h2>App lock</h2>
      ${
        on
          ? `<p class="sub">On: Face ID / fingerprint (or your backup PIN) is needed to open the app, and again after ${lock.RELOCK_MINUTES} minutes away.</p>
             <div class="btn-row">
               <button class="btn" data-action="lock-now">Lock now</button>
               <button class="btn" data-action="lock-change-pin">Change backup PIN</button>
             </div>
             <button class="btn danger block" data-action="lock-off" data-style="margin-top:8px">Turn off app lock</button>`
          : `<p class="sub">Ask for Face ID / fingerprint before the app opens. Your phone checks it; nothing leaves the phone. You also choose a backup PIN, in case Face ID / fingerprint stops working.</p>
             ${can === false ? `<p class="small muted">This browser can't use Face ID / fingerprint here. On iPhone, open the app from the Home Screen in iOS 16 or later, or in Safari; on Android, in Chrome with a screen lock set.</p>` : ""}
             <button class="btn primary block" data-action="lock-on" ${can === false ? "disabled" : ""}>Turn on Face ID / fingerprint lock</button>`
      }
      <p class="small muted" data-style="margin-top:8px">This keeps the app closed to someone holding your unlocked phone. Your sync files stay protected by the sync password, and Google Drive by your Google sign-in.</p>
    </div>`;
}

/** Ask for a new backup PIN twice; resolves to the PIN, or null if cancelled. */
function askNewPin(title) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      closeSheet();
      resolve(value);
    };
    openSheet(
      `
      <h2>${esc(title)}</h2>
      <p class="muted small">Used only if Face ID / fingerprint doesn't work. At least ${lock.MIN_PIN_LENGTH} digits; don't use your phone's own code.</p>
      <form id="pin-form">
        <label class="field"><span>Backup PIN</span><input type="password" id="pin1" inputmode="numeric" pattern="[0-9]*" autocomplete="new-password" required minlength="${lock.MIN_PIN_LENGTH}"></label>
        <label class="field"><span>Repeat PIN</span><input type="password" id="pin2" inputmode="numeric" pattern="[0-9]*" autocomplete="new-password" required></label>
        <p class="small neg" id="pin-error" hidden></p>
        <div class="btn-row"><button class="btn primary" type="submit">Continue</button><button class="btn" type="button" id="pin-cancel">Cancel</button></div>
      </form>`,
      (dlg) => {
        $("#pin1", dlg).focus();
        $("#pin-cancel", dlg).addEventListener("click", () => finish(null));
        dlg.addEventListener("close", () => finish(null), { once: true });
        $("#pin-form", dlg).addEventListener("submit", (e) => {
          e.preventDefault();
          const pin = $("#pin1", dlg).value.trim();
          const error = $("#pin-error", dlg);
          if (!/^\d+$/.test(pin) || pin.length < lock.MIN_PIN_LENGTH) {
            error.textContent = `Use at least ${lock.MIN_PIN_LENGTH} digits.`;
            error.hidden = false;
          } else if (pin !== $("#pin2", dlg).value.trim()) {
            error.textContent = "The PINs do not match.";
            error.hidden = false;
          } else {
            finish(pin);
          }
        });
      },
    );
  });
}

/**
 * Fill `box` with the unlock controls (Face ID / fingerprint, or the backup PIN).
 * Calls onUnlock() once the person is confirmed.
 */
function unlockControls(box, { title, onUnlock, onCancel }) {
  box.innerHTML = `
    <h2>${esc(title)}</h2>
    <button class="btn primary block" type="button" id="lock-passkey">Unlock with Face ID / fingerprint</button>
    <form id="lock-pin-form" data-style="margin-top:12px">
      <label class="field"><span>Or your backup PIN</span><input type="password" id="lock-pin" inputmode="numeric" pattern="[0-9]*" autocomplete="off"></label>
      <button class="btn block" type="submit">Unlock with PIN</button>
    </form>
    <p class="small neg" id="lock-error" role="alert" hidden></p>
    ${onCancel ? `<button class="btn block" type="button" id="lock-cancel" data-style="margin-top:8px">Cancel</button>` : ""}`;
  const error = $("#lock-error", box);
  const say = (text) => {
    error.textContent = text;
    error.hidden = !text;
  };
  $("#lock-passkey", box).addEventListener("click", async () => {
    say("");
    try {
      if (await lock.unlockWithPasskey(navigator.credentials, appLock.config.credentialId, lockSite())) return onUnlock();
      say("That didn't work. Try again, or use your backup PIN.");
    } catch (err) {
      say(err?.name === "NotAllowedError" ? "Cancelled or not recognised. Try again, or use your backup PIN." : `Face ID / fingerprint is unavailable: ${err.message}`);
    }
  });
  $("#lock-pin-form", box).addEventListener("submit", async (e) => {
    e.preventDefault();
    const wait = lock.pinWaitSeconds(appLock.pinFailures, appLock.lastPinFailure, Date.now());
    if (wait) return say(`Too many wrong PINs. Try again in ${wait} seconds.`);
    const input = $("#lock-pin", box);
    if (await lock.checkPin(input.value.trim(), appLock.config.pin)) {
      appLock.pinFailures = 0;
      return onUnlock();
    }
    appLock.pinFailures += 1;
    appLock.lastPinFailure = Date.now();
    input.value = "";
    say(appLock.pinFailures >= lock.MAX_PIN_TRIES ? `Wrong PIN. Wait ${lock.PIN_WAIT_SECONDS} seconds before the next try.` : "Wrong PIN.");
  });
  $("#lock-cancel", box)?.addEventListener("click", onCancel);
}

/** Hide everything and show the lock screen. */
function lockApp() {
  if (!appLock.config) return;
  appLock.locked = true;
  closeSheet();
  for (const view of document.querySelectorAll("main .view")) view.innerHTML = "";
  $("#month-picker").innerHTML = "";
  document.body.classList.add("locked");
  const screen = $("#lock-screen");
  screen.hidden = false;
  unlockControls($(".lock-box", screen), {
    title: "Finance Pocket is locked",
    onUnlock: () => {
      appLock.locked = false;
      appLock.hiddenAt = null;
      screen.hidden = true;
      $(".lock-box", screen).innerHTML = "";
      document.body.classList.remove("locked");
      render();
    },
  });
}

/** Confirm it's the owner (for turning the lock off or changing the PIN); resolves true or false. */
function confirmOwner(title) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      closeSheet();
      resolve(ok);
    };
    openSheet(`<div class="lock-confirm"></div>`, (dlg) => {
      dlg.addEventListener("close", () => finish(false), { once: true });
      unlockControls($(".lock-confirm", dlg), { title, onUnlock: () => finish(true), onCancel: () => finish(false) });
    });
  });
}

async function turnOnLock() {
  if (!(await lock.passkeyAvailable(window))) {
    appLock.checkedPasskey = false;
    toast("Face ID / fingerprint isn't available in this browser.");
    return renderSettings();
  }
  const pin = await askNewPin("Choose a backup PIN");
  if (!pin) return;
  try {
    const credentialId = await lock.createPasskey(navigator.credentials, { rpId: location.hostname });
    appLock.config = { credentialId, pin: await lock.makePinRecord(pin), createdAt: new Date().toISOString() };
    await store.saveLock(appLock.config);
    toast("App lock is on.");
  } catch (err) {
    appLock.config = null;
    toast(err?.name === "NotAllowedError" ? "Cancelled: the app lock is still off." : `Couldn't turn on the app lock: ${err.message}`);
  }
  renderSettings();
}

async function turnOffLock() {
  if (!(await confirmOwner("Turn off app lock"))) return;
  appLock.config = null;
  await store.saveLock(null);
  toast("App lock is off. You can remove the Finance Pocket passkey in your phone's password settings.");
  renderSettings();
}

async function changeLockPin() {
  if (!(await confirmOwner("Confirm it's you"))) return;
  const pin = await askNewPin("Choose a new backup PIN");
  if (!pin) return;
  appLock.config = { ...appLock.config, pin: await lock.makePinRecord(pin) };
  await store.saveLock(appLock.config);
  toast("Backup PIN changed.");
}

document.addEventListener("visibilitychange", () => {
  if (!appLock.config || appLock.locked) return;
  if (document.visibilityState === "hidden") appLock.hiddenAt = Date.now();
  else if (lock.shouldRelock(appLock.hiddenAt, Date.now())) lockApp();
  else appLock.hiddenAt = null;
});

// ---------- start ----------

// Apply data-style to everything rendered from here on (main views and sheets).
new MutationObserver(() => applyStyles()).observe(document.body, { childList: true, subtree: true });

async function start() {
  try {
    const { transactions, settings, comps } = await store.loadAll();
    state.transactions = transactions;
    state.comps = comps;
    state.settings = settings;
  } catch (err) {
    toast(`Storage is unavailable: ${err.message}`);
  }
  applyTheme();
  state.period = newestPeriod();
  try {
    appLock.config = await store.loadLock();
  } catch {
    appLock.config = null;
  }
  if (appLock.config) lockApp();
  else render();
  lock.passkeyAvailable(window).then((ok) => {
    appLock.checkedPasskey = ok;
    if (state.view === "settings" && !appLock.locked) renderSettings();
  });
  // Load Google's sign-in early only if Drive is connected, so the Sync tap can open it at once.
  if (state.settings.drive?.clientId) drive.loadGoogleSignIn().catch(() => {});
  store.requestPersistence().then((ok) => {
    state.persisted = ok;
    if (state.view === "settings" && !appLock.locked) renderSettings();
  });
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    // When an update takes over, reload once so the new version shows straight away.
    // (Not on the very first visit, when there was nothing to replace.)
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || reloading) return;
      reloading = true;
      location.reload();
    });
    navigator.serviceWorker
      .register("sw.js", { updateViaCache: "none" })
      .then((registration) => {
        // An app resumed from the background does not reload, so check for updates on return too.
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") registration.update().catch(() => {});
        });
      })
      .catch(() => {});
  }
}

start();
