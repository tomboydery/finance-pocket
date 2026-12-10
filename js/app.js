import {
  CATEGORY_KEYWORDS,
  TRANSACTION_TYPES,
  monthlyCashflowSummary,
  expensesByCategory,
  cashflowSankeyData,
  analyzeCategoryTrends,
  monthlyBudgetComparison,
  calculateExpectedBillsByMonth,
  budgetCategories,
  suggestTransactionType,
} from "./core.js";
import { parseBankExport } from "./csv.js";
import { prepareImport, withCategory, makeBackup, readBackup, billsFromSettingsFile } from "./ledger.js";
import { encryptBackup, decryptBackup, isEncrypted, mergeTransactions, MIN_PASSWORD_LENGTH } from "./sync.js";
import * as store from "./store.js";
import { demoExports, DEMO_BUDGETS } from "./demo.js";

const VERSION = "0.2.0";

const state = {
  transactions: [],
  settings: { ...store.DEFAULT_SETTINGS },
  view: "overview",
  month: "",
  txQuery: "",
  txFilter: "all",
  budgetScope: "All",
  persisted: false,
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
const currentMonth = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
};
const addMonths = (ym, n) => {
  const [y, m] = ym.split("-").map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
};
const inMonth = (rows, ym) => rows.filter((r) => r.date.startsWith(ym));
const months = () => [...new Set(state.transactions.map((r) => r.date.slice(0, 7)))].sort().reverse();
const toReview = () => state.transactions.filter((r) => !r.reviewed);

function allCategories() {
  const set = new Set(Object.keys(CATEGORY_KEYWORDS));
  set.add("Bills");
  for (const r of state.transactions) if (r.category) set.add(r.category);
  for (const c of Object.keys(state.settings.budgets || {})) set.add(c);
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

function applyTheme() {
  const theme = state.settings.theme;
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}

// ---------- navigation ----------

const TITLES = { overview: "Overview", transactions: "Transactions", budget: "Budget", settings: "Settings" };

function show(view) {
  state.view = view;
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
  const list = months();
  if (!list.length) list.push(currentMonth());
  if (!list.includes(state.month)) state.month = list[0];
  const select = $("#month-picker");
  select.innerHTML = list.map((m) => `<option value="${m}"${m === state.month ? " selected" : ""}>${esc(monthLabel(m, "short"))}</option>`).join("");
  $("#month-picker-wrap").hidden = state.view === "settings" || !state.transactions.length;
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
  ({ overview: renderOverview, transactions: renderTransactions, budget: renderBudget, settings: renderSettings })[state.view]();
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
  const month = state.month;
  const summary = monthlyCashflowSummary(state.transactions);
  const row = summary.find((s) => s.month === month) || { income: 0, expenses: 0, net: 0, savingsRate: 0 };
  const prev = summary.find((s) => s.month === addMonths(month, -1));
  const monthRows = inMonth(state.transactions, month);

  const delta = (now, before, goodWhenUp) => {
    if (!before) return "";
    const diff = now - before;
    if (Math.abs(diff) < 1) return `<div class="delta">Same as ${esc(shortMonth(addMonths(month, -1)))}</div>`;
    const good = goodWhenUp ? diff > 0 : diff < 0;
    return `<div class="delta"><span class="${good ? "pos" : "neg"}">${diff > 0 ? "▲" : "▼"} ${money(Math.abs(diff))}</span> vs ${esc(shortMonth(addMonths(month, -1)))}</div>`;
  };

  const kpis = `
    <div class="kpis">
      <div class="kpi"><div class="label">Income</div><div class="value">${money(row.income)}</div>${delta(row.income, prev?.income, true)}</div>
      <div class="kpi"><div class="label">Spending</div><div class="value">${money(row.expenses)}</div>${delta(row.expenses, prev?.expenses, false)}</div>
      <div class="kpi"><div class="label">Net</div><div class="value ${row.net < 0 ? "neg" : ""}">${money(row.net)}</div>${delta(row.net, prev?.net, true)}</div>
      <div class="kpi"><div class="label">Savings rate</div><div class="value">${row.income > 0 ? pct0.format(row.savingsRate) + "%" : "–"}</div><div class="delta">Net ÷ income</div></div>
    </div>`;

  // Last six months, income vs spending.
  const window6 = Array.from({ length: 6 }, (_, i) => addMonths(month, i - 5));
  const hist = window6.map((m) => summary.find((s) => s.month === m) || { month: m, income: 0, expenses: 0 });
  const top = Math.max(1, ...hist.map((h) => Math.max(h.income, h.expenses)));
  const history = `
    <div class="card">
      <h2>Income and spending, last 6 months</h2>
      <div class="history" role="group" aria-label="Monthly income and spending">
        ${hist
          .map(
            (h) => `
          <button class="col" data-month="${h.month}" aria-pressed="${h.month === month}" title="${esc(monthLabel(h.month))}: income ${money(h.income)}, spending ${money(h.expenses)}">
            <span class="bars"><span class="inc" data-style="height:${(h.income / top) * 100}%"></span><span class="exp" data-style="height:${(h.expenses / top) * 100}%"></span></span>
            <span class="m">${esc(shortMonth(h.month))}</span>
          </button>`,
          )
          .join("")}
      </div>
      <div class="key"><span><i data-style="background:var(--s3)"></i>Income</span><span><i data-style="background:var(--s2)"></i>Spending</span></div>
      <details><summary>Show as table</summary>
        <table class="data"><thead><tr><th>Month</th><th>Income</th><th>Spending</th><th>Net</th></tr></thead><tbody>
        ${hist.map((h) => `<tr><td>${esc(shortMonth(h.month))}</td><td class="num">${money(h.income)}</td><td class="num">${money(h.expenses)}</td><td class="num">${money(h.income - h.expenses)}</td></tr>`).join("")}
        </tbody></table>
      </details>
    </div>`;

  // Where the income went this month (same flows as the desktop Sankey).
  const flows = cashflowSankeyData(monthRows, 5);
  let where = "";
  if (flows) {
    const total = flows.values.reduce((a, b) => a + b, 0);
    const items = flows.values.map((value, i) => {
      const label = flows.labels[flows.targets[i]];
      const color = label === "Savings / Investments" ? "var(--s-save)" : label === "Other spending" ? "var(--s-other)" : `var(${SERIES[i % SERIES.length]})`;
      return { label, value, color };
    });
    where = `
      <div class="card">
        <h2>Where the income went</h2>
        <p class="sub">${money(row.income)} income in ${esc(monthLabel(month))}, transfers excluded</p>
        <div class="stack" role="img" aria-label="${esc(items.map((it) => `${it.label} ${money(it.value)}`).join(", "))}">
          ${items.map((it) => `<span data-style="flex:${it.value} 0 0;background:${it.color}" title="${esc(it.label)}: ${money(it.value)}"></span>`).join("")}
        </div>
        <ul class="legend">
          ${items.map((it) => `<li><span class="swatch" data-style="background:${it.color}"></span><span>${esc(it.label)}</span><span class="num">${money(it.value)}</span><span class="pct num">${pct0.format((it.value / total) * 100)}%</span></li>`).join("")}
        </ul>
      </div>`;
  }

  // Spending by category with the budget as a marker.
  const cats = expensesByCategory(monthRows);
  const maxCat = Math.max(1, ...cats.map((c) => Math.max(c.amount, state.settings.budgets[c.category] || 0)));
  const byCategory = cats.length
    ? `
    <div class="card">
      <h2>Spending by category</h2>
      ${cats
        .map((c) => {
          const budget = state.settings.budgets[c.category] || 0;
          const over = budget > 0 && c.amount > budget;
          return `
          <div class="meter-row">
            <span class="name">${esc(c.category)}</span><span class="amount num">${money(c.amount)}</span>
            <div class="meter ${over ? "over" : ""}"><span data-style="width:${(c.amount / maxCat) * 100}%"></span>${budget ? `<i class="marker" data-style="left:calc(${(budget / maxCat) * 100}% - 1px)" title="Budget ${money(budget)}"></i>` : ""}</div>
            ${budget ? `<span class="note">${over ? `<span class="status-over">▲ ${money(c.amount - budget)} over</span>` : `${money(budget - c.amount)} left`} of ${money(budget)} budget</span>` : ""}
          </div>`;
        })
        .join("")}
    </div>`
    : `<div class="card"><h2>Spending by category</h2><p class="muted">No spending recorded in ${esc(monthLabel(month))}.</p></div>`;

  // Trends: each category's last two months up to the selected month.
  const trends = analyzeCategoryTrends(state.transactions.filter((r) => r.date.slice(0, 7) <= month)).filter((t) => t.latestMonth === month);
  const trendCard = trends.length
    ? `
    <div class="card">
      <h2>Compared with the month before</h2>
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

  root.innerHTML = reviewNote + kpis + where + byCategory + trendCard + history;
}

// ---------- transactions ----------

function filteredTransactions() {
  const q = state.txQuery.trim().toLowerCase();
  let rows = state.txFilter === "review" ? toReview() : inMonth(state.transactions, state.month);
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
    ["all", `All in ${shortMonth(state.month)}`],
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
    list += `
      <button class="tx ${r.reviewed ? "" : "unreviewed"}" data-tx="${esc(r.id)}">
        <span class="desc">${esc(r.description)}</span>
        <span class="amt num ${r.amount > 0 ? "pos" : ""}">${money2(r.amount)}</span>
        <span class="meta">${esc(r.account)} · ${esc(r.type)}${r.demo ? " · example" : ""}</span>
        <span class="tag">${r.category ? `<span class="pill">${esc(r.category)}</span>` : `<span class="muted">Uncategorized</span>`}</span>
      </button>`;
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
            state.month = added.map((r) => r.date.slice(0, 7)).sort().at(-1);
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
  state.month = currentMonth();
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
  const budgets = state.settings.budgets || {};
  const accounts = [...new Set(state.transactions.map((r) => r.account))].sort();
  if (state.budgetScope !== "All" && !accounts.includes(state.budgetScope)) state.budgetScope = "All";
  const { comparison, byAccount } = monthlyBudgetComparison(state.transactions, budgets, state.budgetScope);
  const thisMonth = comparison.filter((c) => c.month === state.month);

  // Budgeted categories with no spending yet still show, at 0.
  const rows = [...thisMonth];
  for (const [category, budget] of Object.entries(budgets)) {
    if (budget > 0 && !rows.some((r) => r.category === category)) rows.push({ month: state.month, category, actual: 0, budget, overUnder: budget });
  }
  rows.sort((a, b) => (b.budget > 0) - (a.budget > 0) || b.actual - a.actual);

  const budgeted = rows.filter((r) => r.budget > 0);
  const totalBudget = budgeted.reduce((s, r) => s + r.budget, 0);
  const spentBudgeted = budgeted.reduce((s, r) => s + r.actual, 0);
  const unbudgeted = rows.filter((r) => !(r.budget > 0));
  const unbudgetedTotal = unbudgeted.reduce((s, r) => s + r.actual, 0);

  const meter = (r) => {
    const over = r.actual > r.budget;
    const scale = Math.max(r.actual, r.budget, 1);
    return `
      <div class="meter-row">
        <span class="name">${esc(r.category || "Uncategorized")}</span><span class="amount num">${money(r.actual)} <span class="muted">/ ${money(r.budget)}</span></span>
        <div class="meter ${over ? "over" : ""}"><span data-style="width:${(r.actual / scale) * 100}%"></span>${over ? `<i class="marker" data-style="left:calc(${(r.budget / scale) * 100}% - 1px)"></i>` : ""}</div>
        <span class="note">${over ? `<span class="status-over">▲ ${money(r.actual - r.budget)} over budget</span>` : `<span class="status-ok">✓</span> ${money(r.budget - r.actual)} left`}</span>
      </div>`;
  };

  const scopeChips = `
    <div class="chips" role="group" aria-label="Account" data-style="margin-bottom:12px">
      ${["All", ...accounts].map((a) => `<button class="chip" data-scope="${esc(a)}" aria-pressed="${state.budgetScope === a}">${esc(a === "All" ? "All accounts" : a)}</button>`).join("")}
    </div>`;

  const summaryCard = budgeted.length
    ? `
    <div class="kpis">
      <div class="kpi"><div class="label">Budgeted</div><div class="value">${money(totalBudget)}</div></div>
      <div class="kpi"><div class="label">Spent in budgets</div><div class="value ${spentBudgeted > totalBudget ? "neg" : ""}">${money(spentBudgeted)}</div><div class="delta">${spentBudgeted > totalBudget ? `▲ ${money(spentBudgeted - totalBudget)} over` : `${money(totalBudget - spentBudgeted)} left`}</div></div>
    </div>`
    : `<div class="notice">No budgets yet. Set a monthly amount per category to track it here.</div>`;

  const budgetCard = `
    <div class="card">
      <h2>${esc(monthLabel(state.month))}</h2>
      <p class="sub">Expense-type transactions per category; refunds reduce the total.</p>
      ${budgeted.map(meter).join("") || `<p class="muted">No budgeted categories.</p>`}
      <button class="btn block" data-action="edit-budgets" data-style="margin-top:10px">Edit budgets</button>
    </div>`;

  const unbudgetedCard = unbudgeted.length
    ? `
    <div class="card">
      <h2>Without a budget</h2>
      <p class="sub">${money(unbudgetedTotal)} this month</p>
      <ul class="list-plain">${unbudgeted.map((r) => `<li><span>${esc(r.category || "Uncategorized")}</span><span class="num">${money(r.actual)}</span></li>`).join("")}</ul>
    </div>`
    : "";

  const accountRows = byAccount.filter((r) => r.month === state.month);
  const accountCard =
    state.budgetScope === "All" && accountRows.length > 1
      ? `<div class="card"><h2>Spending by account</h2><ul class="list-plain">${accountRows.map((r) => `<li><span>${esc(r.account)}</span><span class="num">${money(r.actual)}</span></li>`).join("")}</ul></div>`
      : "";

  const bills = state.settings.bills || [];
  const expected = calculateExpectedBillsByMonth(bills, state.month, 6);
  const billsCard = bills.length
    ? `
    <div class="card">
      <h2>Expected fixed bills</h2>
      <p class="sub">From ${bills.length} bill${bills.length === 1 ? "" : "s"} in Settings</p>
      <ul class="list-plain">${expected.map((e) => `<li><span>${esc(monthLabel(e.month, "short"))}</span><span class="num">${money(e.expected)}</span></li>`).join("")}</ul>
    </div>`
    : "";

  root.innerHTML = scopeChips + summaryCard + budgetCard + unbudgetedCard + accountCard + billsCard;
}

function editBudgets() {
  const budgets = state.settings.budgets || {};
  const categories = budgetCategories(state.transactions, budgets);
  openSheet(
    `
    <h2>Monthly budgets</h2>
    <p class="muted small">Amount in kr. per month. Leave empty for no budget.</p>
    <form id="budget-form">
      ${categories
        .map(
          (c, i) => `
        <label class="inline-input"><span>${esc(c)}</span>
          <input type="number" inputmode="decimal" min="0" step="50" name="b${i}" data-cat="${esc(c)}" value="${budgets[c] ? budgets[c] : ""}" placeholder="–">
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
      $("#budget-form", dlg).addEventListener("submit", async (e) => {
        e.preventDefault();
        const next = {};
        for (const input of dlg.querySelectorAll("input[data-cat]")) {
          const value = Number(input.value);
          if (input.value !== "" && value > 0) next[input.dataset.cat] = value;
        }
        await saveSettings({ budgets: next });
        closeSheet();
        render();
        toast("Budgets saved");
      });
    },
  );
}

// ---------- settings ----------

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
      <h2>Appearance</h2>
      <div class="chips" role="group" aria-label="Theme">
        ${[["auto", "Match phone"], ["light", "Light"], ["dark", "Dark"]].map(([k, l]) => `<button class="chip" data-theme-choice="${k}" aria-pressed="${s.theme === k}">${l}</button>`).join("")}
      </div>
    </div>

    <div class="card">
      <h2>Backup and sync</h2>
      <p class="sub">${state.transactions.length} transactions stored on this device${state.persisted ? ", protected from automatic clean-up" : ""}.</p>
      <p class="small muted">Export makes a password-protected file of everything. Keep it as a backup, or open it in the desktop Finance app (Sync with Finance Pocket) to move your transactions and categories there.</p>
      <button class="btn primary block" data-action="export">Export backup / sync file</button>
      <p class="small muted" data-style="margin:14px 0 8px">Import a sync file from the desktop app or another phone. New transactions are added and the most recently edited categories win; nothing is deleted.</p>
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
      <p class="muted">Finance Pocket has no server. Bank files are read in the browser and kept in this browser's storage on this device. The page is not allowed to contact other websites, uses no API keys and no analytics. Categories are suggested from keywords, offline.</p>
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
  for (let attempt = 0; attempt < 3; attempt++) {
    const password = await askPassword({
      title: "Enter the file's password",
      text: attempt ? "That password did not work. Try again." : "This file is password protected.",
    });
    if (password === null) return null;
    toast("Decrypting…");
    try {
      return await decryptBackup(data, password);
    } catch (err) {
      if (!/Wrong password/.test(err.message)) throw err;
    }
  }
  throw new Error("wrong password");
}

async function importSync() {
  try {
    const data = await readSyncFile();
    if (!data) return;
    const { transactions } = readBackup(data);
    const { changed, added, updated, unchanged } = mergeTransactions(state.transactions, transactions);
    await store.putTransactions(changed);
    const byId = new Map(changed.map((r) => [r.id, r]));
    const known = new Set(state.transactions.map((r) => r.id));
    state.transactions = state.transactions.map((r) => byId.get(r.id) || r).concat(changed.filter((r) => !known.has(r.id)));
    if (added) state.month = months()[0];
    render();
    toast(`Synced: ${added} added, ${updated} recategorized, ${unchanged} already up to date`);
  } catch (err) {
    toast(`Could not import: ${err.message}`);
  }
}

async function exportBackup() {
  const password = await askPassword({
    title: "Protect the file with a password",
    text: "You will need this password to open the file in the desktop app or to restore it. It cannot be recovered if forgotten.",
    confirm: true,
  });
  if (password === null) return;
  toast("Encrypting…");
  const data = await encryptBackup(makeBackup(state.transactions, state.settings), password);
  const name = `finance-pocket-backup-${new Date().toISOString().slice(0, 10)}.json`;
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
    const { transactions, settings } = readBackup(data);
    if (!confirm(`Replace the ${state.transactions.length} transactions on this device with the ${transactions.length} in the backup?`)) return;
    const merged = { ...store.DEFAULT_SETTINGS, ...settings };
    await store.replaceAll(transactions, merged);
    state.transactions = transactions;
    state.settings = merged;
    applyTheme();
    render();
    toast(`Restored ${transactions.length} transactions`);
  } catch (err) {
    toast(`Could not restore: ${err.message}`);
  }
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
        await saveSettings({ bills: [...(state.settings.bills || []), bill] });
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
    await saveSettings({ bills });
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
  if (d.filter) {
    state.txFilter = d.filter;
    return renderTransactions();
  }
  if (d.scope) {
    state.budgetScope = d.scope;
    return renderBudget();
  }
  if (d.month && target.closest(".history")) {
    state.month = d.month;
    return render();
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
  if (d.removeBill !== undefined) {
    await saveSettings({ bills: state.settings.bills.filter((_, i) => i !== Number(d.removeBill)) });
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
    case "import-bills":
      return importBills();
    case "export":
      return exportBackup();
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
      if (!confirm("Delete every transaction, budget and setting on this device? This cannot be undone without a backup.")) return;
      await store.replaceAll([], { ...store.DEFAULT_SETTINGS });
      state.transactions = [];
      state.settings = { ...store.DEFAULT_SETTINGS };
      applyTheme();
      render();
      return toast("All data deleted");
  }
});

$("#month-picker").addEventListener("change", (e) => {
  state.month = e.target.value;
  if (state.txFilter === "review") state.txFilter = "all";
  render();
});

sheet().addEventListener("click", (e) => {
  if (e.target === sheet()) closeSheet(); // tap on the backdrop
});

// ---------- start ----------

// Apply data-style to everything rendered from here on (main views and sheets).
new MutationObserver(() => applyStyles()).observe(document.body, { childList: true, subtree: true });

async function start() {
  try {
    const { transactions, settings } = await store.loadAll();
    state.transactions = transactions;
    state.settings = settings;
  } catch (err) {
    toast(`Storage is unavailable: ${err.message}`);
  }
  applyTheme();
  state.month = months()[0] || currentMonth();
  render();
  store.requestPersistence().then((ok) => {
    state.persisted = ok;
    if (state.view === "settings") renderSettings();
  });
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}

start();
