// Bank-export CSV parsing, ported from utils/categorizer.py in Finance-App.
//
// Output rows: { date: "YYYY-MM-DD", description, amount, balance, currency }.

export const REQUIRED_COLUMNS = ["Date", "Transaction Name", "Amount", "Account Balance", "Currency"];

export const HEADER_ALIASES = {
  Date: ["Date"],
  "Transaction Name": ["Transaction Name", "Description", "Text", "Booking Text"],
  Amount: ["Amount", "Belob", "Beløb"],
  "Account Balance": ["Account Balance", "Balance", "Running Balance"],
  Currency: ["Currency", "Valuta"],
};

/** Split CSV text into rows of fields (RFC 4180 quoting). */
export function splitCsv(text, delimiter) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field === "") {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((value) => value.trim() !== ""));
}

const fold = (value) => String(value).trim().toLowerCase();

function countHeaderMatches(header) {
  const names = new Set(header.map(fold));
  return Object.entries(HEADER_ALIASES).filter(([canonical, aliases]) =>
    [canonical, ...aliases].some((alias) => names.has(fold(alias))),
  ).length;
}

/** Map each required column to its index in the header, using the aliases. */
function columnIndexes(header) {
  const trimmed = header.map((h) => String(h).trim());
  const lookup = new Map(trimmed.map((h, i) => [fold(h), i]));
  const indexes = {};
  for (const [canonical, aliases] of Object.entries(HEADER_ALIASES)) {
    const exact = trimmed.indexOf(canonical);
    if (exact >= 0) {
      indexes[canonical] = exact;
      continue;
    }
    for (const alias of aliases) {
      if (lookup.has(fold(alias))) {
        indexes[canonical] = lookup.get(fold(alias));
        break;
      }
    }
  }
  const missing = REQUIRED_COLUMNS.filter((c) => !(c in indexes));
  // A file with exactly the five columns under other names is read by position.
  if (missing.length && header.length === REQUIRED_COLUMNS.length) {
    return Object.fromEntries(REQUIRED_COLUMNS.map((c, i) => [c, i]));
  }
  if (missing.length) throw new Error(`Missing required columns: ${missing.join(", ")}`);
  return indexes;
}

/**
 * Parse a bank amount. Danish format ("1.234,56", "-440,53") is read as in the
 * Python app. A value without a comma is read with "." as the decimal point
 * ("12.50"), unless its dots group thousands ("1.234.567"); the Python app
 * removes every dot and would read "12.50" as 1250.
 */
export function parseAmount(value) {
  let text = String(value ?? "").replace(/[ \s]/g, "");
  if (text.includes(",")) {
    text = text.replace(/\./g, "").replace(",", ".");
  } else if (/^[-+]?\d{1,3}(\.\d{3})+$/.test(text.replace(/[^0-9.+-]/g, ""))) {
    text = text.replace(/\./g, "");
  }
  text = text.replace(/[^0-9.-]/g, "");
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(text)) return NaN;
  return Number(text);
}

/** Day-first date ("31-12-2026", "31.12.2026", "31/12/26") or ISO; "" if invalid. */
export function parseDate(value) {
  const text = String(value ?? "").trim();
  let y;
  let m;
  let d;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/.exec(text);
  if (match) {
    [, y, m, d] = match.map(Number);
  } else {
    match = /^(\d{1,2})[-./](\d{1,2})[-./](\d{2}|\d{4})$/.exec(text);
    if (!match) return "";
    [, d, m, y] = match.map(Number);
    if (y < 100) y += 2000;
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return "";
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function parseScore(rows) {
  const header = rows[0] || [];
  if (header.length < 2) return -1000;
  const ragged = rows.slice(1).some((r) => r.length !== header.length);
  return countHeaderMatches(header) * 20 + (ragged ? 0 : 5) - Math.abs(header.length - REQUIRED_COLUMNS.length);
}

/**
 * Rebuild rows of a comma-separated file whose amounts use unquoted decimal
 * commas, e.g. "01-10-2026,Netto,-4.000,00,-440.530,00,DKK".
 */
function repairDecimalCommaDrift(rows) {
  const header = rows[0];
  if (countHeaderMatches(header) < 4 || header.length !== REQUIRED_COLUMNS.length) return null;
  const out = [header];
  for (const tokens of rows.slice(1)) {
    if (tokens.length === header.length) {
      out.push(tokens);
    } else if (tokens.length >= header.length + 2) {
      const n = tokens.length;
      const description = n > header.length + 2 ? tokens.slice(1, n - 5).join(",").trim() : tokens[1];
      out.push([tokens[0], description, `${tokens[n - 5]},${tokens[n - 4]}`, `${tokens[n - 3]},${tokens[n - 2]}`, tokens[n - 1]]);
    } else {
      return null;
    }
  }
  return out;
}

/** Parse a bank export into transactions; rows without date, name or amount are dropped. */
export function parseBankExport(text) {
  const clean = String(text ?? "").replace(/^﻿/, "");
  let best = null;
  let bestScore = -Infinity;
  let bestDelimiter = ";";
  for (const delimiter of [";", ",", "\t"]) {
    const rows = splitCsv(clean, delimiter);
    const score = rows.length ? parseScore(rows) : -Infinity;
    if (score > bestScore) {
      best = rows;
      bestScore = score;
      bestDelimiter = delimiter;
    }
  }
  if (!best || !best.length) throw new Error("The file is empty.");
  if (bestDelimiter === "," && best.slice(1).some((r) => r.length !== best[0].length)) {
    best = repairDecimalCommaDrift(best) || best;
  }
  const columns = columnIndexes(best[0]);
  const out = [];
  for (const row of best.slice(1)) {
    const cell = (name) => String(row[columns[name]] ?? "").trim();
    const date = parseDate(cell("Date"));
    const description = cell("Transaction Name");
    const amount = parseAmount(cell("Amount"));
    if (!date || !description || Number.isNaN(amount)) continue;
    const balance = parseAmount(cell("Account Balance"));
    out.push({
      date,
      description,
      amount,
      balance: Number.isNaN(balance) ? null : balance,
      currency: cell("Currency"),
    });
  }
  return out;
}
