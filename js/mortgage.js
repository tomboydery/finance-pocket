// Loan projection, home valuation from comparable sales and LTV, ported from
// Finance-App finance_core/mortgage.py (tests/parity.test.mjs checks they agree).
// Pure functions; anything that depends on today's date takes `today` (yyyy-mm-dd).

import { parseAmount, parseDate, splitCsv } from "./csv.js";

const DAY_MS = 86400000;

/** yyyy-mm-dd for the phone's local today. */
export function localToday() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** Valid yyyy-mm-dd to a UTC timestamp, or null. */
function isoToTime(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? "").trim().slice(0, 10));
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const date = new Date(t);
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  return t;
}

const daysBetween = (fromIso, toIso) => Math.round((isoToTime(toIso) - isoToTime(fromIso)) / DAY_MS);

export function monthlyAnnuityPayment(principal, annualRatePct, years) {
  if (principal <= 0 || years <= 0) return 0;
  const r = annualRatePct / 100 / 12;
  if (r < 1e-10) return principal / (years * 12);
  const n = years * 12;
  const g = (1 + r) ** n;
  return Math.max(0, principal * ((r * g) / (g - 1)));
}

/** Payoff time and interest saved by paying extra each month. */
export function overpaymentScenario(principal, ratePct, years, monthlyOverpayment) {
  const r = ratePct / 100 / 12;
  if (r < 1e-10) return { monthsSaved: 0, interestSaved: 0 };
  const standard = monthlyAnnuityPayment(principal, ratePct, years);
  const payment = standard + monthlyOverpayment;
  let balance = principal;
  let totalInterest = 0;
  let months = 0;
  while (balance > 0 && months < 500) {
    const interest = balance * r;
    balance -= Math.min(payment - interest, balance);
    totalInterest += interest;
    months++;
  }
  const standardMonths = years * 12;
  const monthsSaved = Math.max(0, standardMonths - months);
  const standardInterest = standard * standardMonths - principal;
  return {
    monthsSaved,
    interestSaved: Math.max(0, standardInterest - totalInterest),
    newPayoffMonths: months,
    yearsSaved: monthsSaved / 12,
  };
}

/**
 * Month-by-month balances of a Totalkredit annuity loan and a BoligPrioritet
 * loan that is interest-only (on balance minus offset savings) until a date,
 * then amortizes. Starts with the month that contains `today`.
 * tkBidragPct (Totalkredit contribution fee on the balance) and bpFeePct
 * (BoligPrioritet provision fee on the whole credit) are paid on top and
 * counted as interest cost.
 * With tkPaymentsPerYear other than 12 and a tkFirstPayment date, Totalkredit
 * is paid only in the months of its payment dates (every 12 / tkPaymentsPerYear
 * months from the first), each payment covering the period's interest and
 * bidrag; tkYears is then the term left from the first projected month.
 */
export function buildMortgageProjection({
  tkBalance,
  tkRatePct,
  tkYears,
  bpBalance,
  bpRatePct,
  bpYears,
  bpInterestOnlyUntil,
  offsetBalance,
  months,
  today = localToday(),
  tkBidragPct = 0,
  bpFeePct = 0,
  tkPaymentsPerYear = 12,
  tkFirstPayment = null,
}) {
  const count = Math.max(1, Math.trunc(Number(months) || 0));
  let tk = Math.max(0, Number(tkBalance) || 0);
  let bp = Math.max(0, Number(bpBalance) || 0);
  const offset = Math.max(0, Number(offsetBalance) || 0);
  const tkRate = Math.max(0, Number(tkRatePct) || 0) / 100;
  const bpRate = Math.max(0, Number(bpRatePct) || 0) / 100;
  const tkYrs = Math.max(1, Number(tkYears) || 0);
  const tkBidragRate = Math.max(0, Number(tkBidragPct) || 0) / 100;
  const bpFeeRate = Math.max(0, Number(bpFeePct) || 0) / 100;
  const bpYrs = Math.max(0.1, Number(bpYears) || 0);
  const cutoff = isoToTime(bpInterestOnlyUntil) === null ? null : String(bpInterestOnlyUntil).trim().slice(0, 10);

  const tkPaymentFixed = monthlyAnnuityPayment(tk, Number(tkRatePct) || 0, tkYrs);
  const tkPerYear = Math.max(1, Math.trunc(Number(tkPaymentsPerYear) || 12));
  const quarterly = tkPerYear !== 12 && 12 % tkPerYear === 0 && isoToTime(tkFirstPayment) !== null;
  let tkFirstIndex = 0, tkStep = 1, tkPeriodRate = 0, tkPeriodPayment = 0;
  if (quarterly) {
    const [fy, fm] = String(tkFirstPayment).slice(0, 10).split("-").map(Number);
    tkFirstIndex = fy * 12 + (fm - 1);
    tkStep = 12 / tkPerYear;
    const periods = Math.max(1, Math.round(tkYrs * tkPerYear));
    tkPeriodRate = tkRate / tkPerYear;
    tkPeriodPayment = tkPeriodRate < 1e-12 ? tk / periods : (tk * tkPeriodRate) / (1 - (1 + tkPeriodRate) ** -periods);
  }
  let bpYearsAtAmortStart = bpYrs;
  if (cutoff) bpYearsAtAmortStart = bpYrs - daysBetween(today, cutoff) / 30.44 / 12;
  const bpPaymentAmort = monthlyAnnuityPayment(bp, Number(bpRatePct) || 0, Math.max(0.1, bpYearsAtAmortStart));

  const [y0, m0] = today.split("-").map(Number);
  const rows = [];
  for (let i = 0; i < count; i++) {
    const t = y0 * 12 + (m0 - 1) + i;
    const month = `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;

    let tkInterest, tkBidrag, tkPayment;
    if (!quarterly) {
      tkInterest = (tk * tkRate) / 12;
      tkBidrag = (tk * tkBidragRate) / 12;
      tkPayment = Math.min(tkPaymentFixed, tk + tkInterest);
    } else if (t - tkFirstIndex >= 0 && (t - tkFirstIndex) % tkStep === 0) {
      tkInterest = tk * tkPeriodRate;
      tkBidrag = (tk * tkBidragRate) / tkPerYear;
      tkPayment = Math.min(tkPeriodPayment, tk + tkInterest);
    } else {
      tkInterest = tkBidrag = tkPayment = 0;
    }
    const tkPrincipal = Math.max(0, tkPayment - tkInterest);
    tk = Math.max(0, tk - tkPrincipal);
    tkPayment += tkBidrag;

    const bpEffective = Math.max(0, bp - offset);
    const bpInterest = (bpEffective * bpRate) / 12;
    const bpFee = (bp * bpFeeRate) / 12;
    let bpPayment;
    let bpPrincipal = 0;
    if (cutoff && `${month}-01` >= cutoff) {
      bpPayment = Math.min(bpPaymentAmort, bp + bpInterest);
      bpPrincipal = Math.max(0, bpPayment - bpInterest);
      bp = Math.max(0, bp - bpPrincipal);
    } else {
      bpPayment = bpInterest;
    }
    bpPayment += bpFee;
    rows.push({
      month,
      tkBalance: tk,
      tkPayment,
      tkInterest,
      tkBidrag,
      tkPrincipal,
      bpBalance: bp,
      bpEffective,
      bpPayment,
      bpInterest,
      bpFee,
      bpPrincipal,
      totalInterest: tkInterest + tkBidrag + bpInterest + bpFee,
      totalBalance: tk + bp,
    });
  }
  return rows;
}

const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** iso plus k months, the day kept or cut to the month's last day; atMonthEnd puts it on the last day. */
function addMonths(iso, k, atMonthEnd = false) {
  const [y, m, d] = iso.split("-").map(Number);
  const t = y * 12 + (m - 1) + k;
  const yy = Math.floor(t / 12);
  const mm = (t % 12) + 1;
  const last = daysInMonth(yy, mm);
  return `${yy}-${String(mm).padStart(2, "0")}-${String(atMonthEnd ? last : Math.min(d, last)).padStart(2, "0")}`;
}

/**
 * Balance left on an annuity loan today, from its original principal: a fixed
 * payment every 12 / paymentsPerYear months from firstPayment (on the month's
 * last day when that one is). Contribution fees (bidrag) are paid on top and do
 * not change it. Returns { balance, made }.
 */
export function scheduledBalance(principal, annualRatePct, years, paymentsPerYear, firstPayment, today = localToday()) {
  const perYear = Math.max(1, Math.trunc(Number(paymentsPerYear) || 0));
  const total = Math.round(Math.max(0, Number(years) || 0) * perYear);
  let balance = Math.max(0, Number(principal) || 0);
  if (balance <= 0 || total <= 0 || isoToTime(firstPayment) === null) return { balance, made: 0 };
  const rate = Math.max(0, Number(annualRatePct) || 0) / 100 / perYear;
  const payment = rate < 1e-12 ? balance / total : (balance * rate) / (1 - (1 + rate) ** -total);
  const first = String(firstPayment).slice(0, 10);
  const [fy, fm, fd] = first.split("-").map(Number);
  const monthEnd = fd === daysInMonth(fy, fm);
  const step = 12 % perYear === 0 ? 12 / perYear : 1;
  let made = 0;
  while (made < total) {
    if (addMonths(first, made * step, monthEnd) > today) break;
    balance = Math.max(0, balance * (1 + rate) - payment);
    made += 1;
  }
  return { balance: Math.round(balance * 100) / 100, made };
}

// ---------- BoligPrioritet interest from the Offset account (finance_core/credit_interest.py) ----------

export const DAY_BASES = [365, 360];
const round2 = (x) => Math.round(x * 100) / 100;
const cents = (x) => Math.round(x * 100);

/** The day's closing balance from its rows in any order: the row whose balance no other row started from. */
function dayClose(rows) {
  const hasBalance = (r) => typeof r.balance === "number" && Number.isFinite(r.balance);
  if (rows.length === 1) return hasBalance(rows[0]) ? rows[0].balance : null;
  if (!rows.every(hasBalance)) return null;
  const starts = new Set(rows.map((r) => cents(r.balance - r.amount)));
  const ends = rows.filter((r) => !starts.has(cents(r.balance)));
  return ends.length === 1 ? ends[0].balance : null;
}

/** Closing balance on each day the account had transactions: [{ date, net, close }]. */
export function dailyCloses(transactions, account = "Offset") {
  const want = account.toLowerCase();
  const byDay = new Map();
  for (const r of transactions || []) {
    if (String(r.account ?? "").trim().toLowerCase() !== want) continue;
    if (isoToTime(r.date) === null || !Number.isFinite(r.amount)) continue;
    const day = String(r.date).slice(0, 10);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(r);
  }
  const days = [...byDay.keys()].sort();
  const nets = days.map((d) => round2(byDay.get(d).reduce((s, r) => s + r.amount, 0)));
  const closes = days.map((d) => dayClose(byDay.get(d)));
  const first = closes.findIndex((c) => c !== null);
  if (first < 0) return [];
  for (let i = first - 1; i >= 0; i--) closes[i] = round2(closes[i + 1] - nets[i + 1]);
  for (let i = first + 1; i < closes.length; i++) if (closes[i] === null) closes[i] = round2(closes[i - 1] + nets[i]);
  return days.map((date, i) => ({ date, net: nets[i], close: closes[i] }));
}

/** What interest is charged on: the negative part of the balance. */
export const amountOwed = (balance) => Math.max(0, -Number(balance));

/** The unused part of the credit: limit 700,000 and balance -523,300 give 176,700. */
export function offsetFromBalance(balance, creditLimit) {
  const limit = Math.max(0, Number(creditLimit) || 0);
  return Math.max(0, limit - Math.min(limit, amountOwed(balance)));
}

/** The account's newest closing balance, or null. */
export function latestCreditBalance(transactions, account = "Offset") {
  const closes = dailyCloses(transactions, account);
  if (!closes.length) return null;
  const last = closes[closes.length - 1];
  return { date: last.date, balance: last.close };
}

/**
 * Interest and provision fee per month, day by day: each day's closing amount
 * owed x interestPct / dayBasis, plus creditLimit x feePct / dayBasis. Days
 * after the newest transaction keep its balance, up to today. Status is
 * "In progress" (with a full-month estimate), "Partial" (history starts
 * mid-month) or "Complete".
 */
export function monthlyCreditInterest(transactions, creditLimit, interestPct, feePct, dayBasis = 365, today = localToday(), account = "Offset") {
  const closes = dailyCloses(transactions, account);
  if (!closes.length) return [];
  const basis = DAY_BASES.includes(Number(dayBasis)) ? Number(dayBasis) : 365;
  const rate = Math.max(0, Number(interestPct) || 0) / 100;
  const feePerDay = (Math.max(0, Number(creditLimit) || 0) * Math.max(0, Number(feePct) || 0)) / 100 / basis;
  const start = closes[0].date;
  if (today < start) return [];
  const months = new Map();
  let k = 0;
  let close = closes[0].close;
  for (let t = isoToTime(start); t <= isoToTime(today); t += DAY_MS) {
    const day = new Date(t).toISOString().slice(0, 10);
    while (k < closes.length && closes[k].date <= day) close = closes[k++].close;
    const key = day.slice(0, 7);
    if (!months.has(key)) months.set(key, { firstDay: Number(day.slice(8, 10)), owed: [], interest: 0 });
    const owed = amountOwed(close);
    const m = months.get(key);
    m.owed.push(owed);
    m.interest += (owed * rate) / basis;
  }
  const currentMonth = today.slice(0, 7);
  return [...months.entries()].map(([month, m]) => {
    const days = m.owed.length;
    const [y, mo] = month.split("-").map(Number);
    const monthDays = daysInMonth(y, mo);
    const fee = feePerDay * days;
    const status = month === currentMonth && days < monthDays ? "In progress" : m.firstDay !== 1 ? "Partial" : "Complete";
    let estimate = null;
    if (status === "In progress") {
      const remaining = monthDays - Number(today.slice(8, 10));
      estimate = round2(m.interest + fee + remaining * ((m.owed[days - 1] * rate) / basis + feePerDay));
    }
    return {
      month,
      days,
      averageOwed: round2(m.owed.reduce((s, x) => s + x, 0) / days),
      interest: round2(m.interest),
      fee: round2(fee),
      total: round2(m.interest + fee),
      estimate,
      status,
    };
  });
}

/** Suggested offset savings: the latest Offset-account balance, else the net Offset flow. */
export function estimateOffsetBalance(transactions) {
  const offset = (transactions || []).filter((r) => String(r.account ?? "").trim().toLowerCase() === "offset");
  if (!offset.length) return { available: false };
  let latestBalance = null;
  let latestMonth = null;
  const withBalance = offset.filter((r) => typeof r.balance === "number" && Number.isFinite(r.balance));
  const dated = withBalance.filter((r) => isoToTime(r.date) !== null);
  if (dated.length) {
    const last = dated.reduce((a, b) => (b.date >= a.date ? b : a));
    latestBalance = last.balance;
    latestMonth = last.date.slice(0, 7);
  } else if (withBalance.length) {
    latestBalance = withBalance[withBalance.length - 1].balance;
  }
  const netFlow = offset.reduce((s, r) => s + (Number.isFinite(r.amount) ? r.amount : 0), 0);
  const fromBalance = latestBalance !== null;
  return {
    available: true,
    suggestedBalance: Math.max(0, fromBalance ? latestBalance : netFlow),
    source: fromBalance ? "latest_offset_balance" : "net_offset_flow",
    latestBalance,
    latestBalanceMonth: latestMonth,
    netFlow,
    rowsUsed: offset.length,
  };
}

const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const clip = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Premium ratio (sale price / public assessment) and a match score lowered for
 * comps whose premium is far from the group's median premium.
 */
export function assessmentAdjustedScoring(comps) {
  const rows = (comps || []).map((c) => {
    const price = num(c.salePrice);
    const assessment = num(c.assessment);
    const ratio = price !== null && assessment !== null && assessment > 0 ? price / assessment : null;
    const base = clip(num(c.matchScore) ?? 0.7, 0.1, 1);
    return { comp: c, ratio, base };
  });
  const valid = rows.filter((r) => r.ratio !== null).map((r) => clip(r.ratio, 0.25, 4));
  const center = valid.length ? median(valid) : null;
  return rows.map(({ comp, ratio, base }) => {
    let adjusted = base;
    if (center !== null && ratio !== null) {
      const deviation = Math.abs(ratio - center) / Math.max(center, 1e-6);
      adjusted = base * clip(1 - deviation, 0.4, 1);
    }
    return { ...comp, premiumRatio: ratio, matchAdjusted: clip(adjusted, 0.1, 1) };
  });
}

/** erf to double precision: power series for small x, continued fraction for erfc beyond. */
export function erf(x) {
  if (x < 0) return -erf(-x);
  if (x < 2.5) {
    let term = x;
    let sum = x;
    for (let n = 1; n < 200; n++) {
      term *= (-x * x) / n;
      const add = term / (2 * n + 1);
      sum += add;
      if (Math.abs(add) < 1e-17 * Math.abs(sum)) break;
    }
    return (2 / Math.sqrt(Math.PI)) * sum;
  }
  // erfc(x) = exp(-x²)/√π · 1/(x + (1/2)/(x + 1/(x + (3/2)/(x + …))))
  let f = x;
  for (let k = 120; k >= 1; k--) f = x + k / 2 / f;
  return 1 - Math.exp(-x * x) / Math.sqrt(Math.PI) / f;
}

const normalCdf = (z) => 0.5 * (1 + erf(z / Math.SQRT2));

export const ASSESSMENT_MIN_SALES = 3;

/**
 * The value where the weights reach half on both sides; when a value's cumulative
 * weight is exactly half, the middle of it and the next value (the plain median
 * for equal weights). As Finance-App mortgage._weighted_median.
 */
export function weightedMedian(values, weights) {
  const pairs = values.map((v, i) => [v, weights[i]]).sort((a, b) => a[0] - b[0]);
  const total = pairs.reduce((s, p) => s + p[1], 0);
  const half = total / 2;
  const tol = total * 1e-9;
  let cumulative = 0;
  for (let i = 0; i < pairs.length; i++) {
    cumulative += pairs[i][1];
    if (cumulative >= half - tol) {
      if (Math.abs(cumulative - half) <= tol && i + 1 < pairs.length) return (pairs[i][0] + pairs[i + 1][0]) / 2;
      return pairs[i][0];
    }
  }
  return pairs[pairs.length - 1][0];
}

/**
 * Value from public assessments: your offentlig vurdering × the weighted median of
 * the sales' sale price / offentlig vurdering. Only sales from your valuation year
 * count (a sale without a year counts). Needs ASSESSMENT_MIN_SALES such sales.
 */
function assessmentEstimate(work, subjectAssessment, subjectYear) {
  if (!(subjectAssessment > 0)) return { used: false, count: 0, reason: "Add your own offentlig vurdering to use the sales' valuations." };
  const year = Math.trunc(num(subjectYear) || 0);
  const rows = work.filter((r) => {
    const a = num(r.assessment);
    const y = num(r.assessmentYear);
    return a !== null && a > 0 && (!year || y === null || y === year);
  });
  if (rows.length < ASSESSMENT_MIN_SALES) {
    return {
      used: false,
      count: rows.length,
      reason: `${rows.length} of the sales have an offentlig vurdering${year ? ` from ${year}` : ""}; at least ${ASSESSMENT_MIN_SALES} are needed.`,
    };
  }
  const ratios = rows.map((r) => num(r.salePrice) / num(r.assessment));
  const weights = rows.map((r) => r.weight);
  const ratio = weightedMedian(ratios, weights);
  const total = weights.reduce((s, w) => s + w, 0);
  const spread = Math.sqrt(ratios.reduce((s, r, i) => s + weights[i] * (r - ratio) ** 2, 0) / total);
  const value = ratio * subjectAssessment;
  return { used: true, count: rows.length, ratio, value, std: Math.max(value * 0.05, spread * subjectAssessment), reason: "" };
}

/**
 * Market value from comparable sales and the probability that the loan-to-value
 * is 80% or less. Weights favour recent (24-month scale), nearby (5 km scale) and
 * well-matched sales. Two methods with the same weights: kr/m² × your size, and
 * (with `subjectAssessment`, your offentlig vurdering) your valuation × the sales'
 * weighted median sale price / valuation. With both, the estimate and its spread
 * mix them by inverse variance (the tighter method counts more); the spread is the
 * same mix of the two spreads. As Finance-App estimate_value_from_comparable_sales.
 */
export function estimateValueFromComps(comps, subjectSizeSqm, totalMortgage, statedHomeValue, today = localToday(), subjectAssessment = 0, subjectAssessmentYear = null) {
  if (!comps || !comps.length || !(subjectSizeSqm > 0)) {
    return { available: false, reason: "Add comparable sales and your home's size to estimate its value." };
  }
  const scored = assessmentAdjustedScoring(comps);
  const todayTime = isoToTime(today);
  const work = [];
  for (const c of scored) {
    const saleTime = isoToTime(c.saleDate);
    const price = num(c.salePrice);
    const area = num(c.areaSqm);
    if (saleTime === null || price === null || area === null || !(price > 0) || !(area > 0)) continue;
    const distance = num(c.distanceKm) ?? 3;
    const monthsAgo = Math.max(0, Math.round((todayTime - saleTime) / DAY_MS)) / 30.44;
    const weight = Math.exp(-(monthsAgo / 24)) * Math.exp(-(Math.max(0, distance) / 5)) * (0.2 + 0.8 * clip(c.matchAdjusted, 0.1, 1));
    work.push({ ...c, monthsAgo, ppm2: price / area, weight });
  }
  if (!work.length) return { available: false, reason: "No usable comparable sales (each needs a date, price and size)." };
  const totalWeight = work.reduce((s, r) => s + r.weight, 0);
  if (!(totalWeight > 0)) return { available: false, reason: "Comparable sales weights could not be calculated." };

  const ppm2 = work.reduce((s, r) => s + r.ppm2 * r.weight, 0) / totalWeight;
  const ppm2Value = ppm2 * subjectSizeSqm;
  const variance = work.reduce((s, r) => s + (r.ppm2 - ppm2) ** 2 * r.weight, 0) / totalWeight;
  const ppm2Std = Math.max(ppm2Value * 0.05, Math.sqrt(Math.max(0, variance)) * subjectSizeSqm);
  const assessment = assessmentEstimate(work, Number(subjectAssessment) || 0, subjectAssessmentYear);
  let value = ppm2Value;
  let stdValue = ppm2Std;
  let assessmentShare = 0;
  if (assessment.used) {
    const wA = 1 / assessment.std ** 2;
    const wP = 1 / ppm2Std ** 2;
    assessmentShare = wA / (wA + wP);
    value = assessmentShare * assessment.value + (1 - assessmentShare) * ppm2Value;
    stdValue = assessmentShare * assessment.std + (1 - assessmentShare) * ppm2Std;
  }
  const confidence = Math.min(0.75, work.length / 10);
  const calibrated = statedHomeValue > 0 ? (1 - confidence) * statedHomeValue + confidence * value : value;
  const valueFor80 = totalMortgage > 0 ? totalMortgage / 0.8 : 0;
  const probability = stdValue > 0 ? clip(1 - normalCdf((valueFor80 - value) / stdValue), 0, 1) : null;
  return {
    available: true,
    comps: work,
    compCount: work.length,
    estimatedPpm2: ppm2,
    subjectSizeSqm,
    estimatedValue: value,
    stdValue,
    ppm2Value,
    ppm2Std,
    assessmentUsed: assessment.used,
    assessmentCount: assessment.count,
    assessmentRatio: assessment.used ? assessment.ratio : null,
    assessmentValue: assessment.used ? assessment.value : null,
    assessmentStd: assessment.used ? assessment.std : null,
    assessmentShare,
    assessmentReason: assessment.reason,
    lowValue: Math.max(0, value - stdValue),
    highValue: value + stdValue,
    calibratedValue: calibrated,
    ltvOnCalibrated: calibrated > 0 ? totalMortgage / calibrated : null,
    valueNeededFor80: valueFor80,
    probabilityLtv80: probability,
  };
}

/**
 * LTV month by month: projected loan balance against a home value that grows
 * by `growthPct` a year (0 = flat). With a comps valuation, also the chance
 * the LTV is 80% or less each month (the value range grows with the value).
 * `reaches80` is the first month at or below 80% (null if never in the horizon).
 */
export function ltvForecast(projection, homeValue, growthPct = 0, valuation = null) {
  const g = 1 + (Number(growthPct) || 0) / 100;
  const points = projection.map((row, i) => {
    const factor = g ** ((i + 1) / 12);
    const value = homeValue * factor;
    let probability = null;
    if (valuation && valuation.available && valuation.stdValue > 0) {
      const mean = valuation.estimatedValue * factor;
      const sd = valuation.stdValue * factor;
      probability = clip(1 - normalCdf((row.totalBalance / 0.8 - mean) / sd), 0, 1);
    }
    return { month: row.month, balance: row.totalBalance, value, ltv: value > 0 ? row.totalBalance / value : null, probability };
  });
  const hit = points.find((p) => p.ltv !== null && p.ltv <= 0.8);
  return { points, reaches80: hit ? hit.month : null };
}

// ---------- comparable sales ----------

/** Identifies a sale, the same as Finance-App sync.comp_key: address|yyyy-mm-dd|price. */
export function compKey(address, saleDate, salePrice) {
  const price = num(salePrice);
  return `${String(address ?? "").trim().toLowerCase()}|${saleDate}|${price === null ? "" : price.toFixed(0)}`;
}

/** A valuation year (e.g. 2024) as a whole number, or null. */
function yearOrNull(value) {
  const n = num(value);
  return n !== null && n >= 1900 && n <= 2200 ? Math.trunc(n) : null;
}

/** A comp with the fields the app uses, or null when it lacks a date, price or size. */
export function normalizeComp(c) {
  const saleDate = isoToTime(c?.saleDate) === null ? "" : String(c.saleDate).trim().slice(0, 10);
  const salePrice = num(c?.salePrice);
  const areaSqm = num(c?.areaSqm);
  if (!saleDate || !(salePrice > 0) || !(areaSqm > 0)) return null;
  const key = compKey(c.address, saleDate, salePrice);
  return {
    id: String(c.id || key),
    key,
    address: String(c.address ?? "").trim(),
    saleDate,
    salePrice,
    areaSqm,
    distanceKm: num(c.distanceKm) ?? 2,
    matchScore: num(c.matchScore) ?? 0.8,
    assessment: num(c.assessment),
    assessmentYear: yearOrNull(c.assessmentYear),
    source: String(c.source ?? ""),
  };
}

/** Add incoming comps whose sale is not stored yet; stored ones are kept as they are. */
export function mergeComps(local, incoming) {
  const known = new Set((local || []).map((c) => compKey(c.address, c.saleDate, c.salePrice)));
  const added = [];
  for (const raw of incoming || []) {
    const c = normalizeComp(raw);
    if (!c || known.has(c.key)) continue;
    known.add(c.key);
    added.push(c);
  }
  return { comps: [...(local || []), ...added], added: added.length };
}

/** Living area from a Boliga URL's sizeMin/sizeMax filters (their midpoint), or null. */
function areaFromUrl(url) {
  const query = String(url ?? "").split("#")[0].split("?").slice(1).join("?");
  if (!query) return null;
  const params = new URLSearchParams(query);
  const read = (name) => {
    const v = parseAmount(params.get(name) ?? "");
    return Number.isFinite(v) && v !== 0 ? v : null;
  };
  const lo = read("sizeMin");
  const hi = read("sizeMax");
  if (lo && hi) return (lo + hi) / 2;
  return lo || hi || null;
}

/**
 * Sales from text copied off Boliga's sold-homes results page
 * ("<address> Salgsdato dd-mm-yyyy Købesum 1.234.567 kr"). Living area comes
 * from the page URL's size filters, else `defaultAreaSqm`.
 */
export function parseBoligaText(rawText, sourceUrl = "", defaultMatchScore = 0.8, defaultAreaSqm = 0) {
  if (!String(rawText ?? "").trim()) return { ok: false, error: "Nothing was pasted." };
  const area = areaFromUrl(sourceUrl) ?? defaultAreaSqm;
  const pattern = /([^\n\r]{5,120})\s+Salgsdato\s*(\d{2}-\d{2}-\d{4})\s+K(?:ø|ö|o)besum\s*([0-9.,\s]+)\s*kr/giu;
  const comps = [];
  const seen = new Set();
  for (const m of String(rawText).matchAll(pattern)) {
    const address = m[1].replace(/\s+/g, " ").trim();
    const [d, mo, y] = m[2].split("-");
    const saleDate = `${y}-${mo}-${d}`;
    const salePrice = parseAmount(m[3].trim());
    if (isoToTime(saleDate) === null || !Number.isFinite(salePrice)) continue;
    const dedupe = [address, saleDate, salePrice, area].join("|");
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    comps.push({
      address,
      saleDate,
      salePrice,
      areaSqm: area,
      distanceKm: 2,
      matchScore: Math.max(0.1, defaultMatchScore - 0.1),
      assessment: null,
      source: String(sourceUrl ?? "").trim(),
    });
  }
  return comps.length ? { ok: true, comps } : { ok: false, error: "No sales found. Copy the whole results list, including “Salgsdato” and “Købesum”." };
}

/** Property and loan details from a Finance-App personal_settings.json. */
export function homeFromSettingsFile(data) {
  const p = data?.property || {};
  const tk = data?.totalkredit || {};
  const bp = data?.boligprioritet || {};
  if (!data || (!data.property && !data.totalkredit && !data.boligprioritet)) {
    throw new Error("No property or loan details found in this file.");
  }
  const out = {};
  if (num(p.size_sqm)) out.sizeSqm = num(p.size_sqm);
  if (/^\d{4}$/.test(String(p.postcode ?? "").trim())) out.compPostcode = String(p.postcode).trim();
  if (num(p.offentlig_vurdering) > 0) out.assessment = num(p.offentlig_vurdering);
  if (yearOrNull(p.vurderingsaar)) out.assessmentYear = yearOrNull(p.vurderingsaar);
  const address = [p.address, p.city].map((x) => String(x ?? "").trim()).filter(Boolean).join(", ");
  if (address) out.address = address;
  if (data.totalkredit) {
    out.tk = {
      balance: num(tk.balance) ?? 0,
      ratePct: num(tk.interest_pct) ?? 0,
      bidragPct: num(tk.bidrag_pct) ?? 0,
      years: num(tk.years) ?? 30,
      originalBalance: num(tk.original_balance) ?? 0,
      firstPayment: isoToTime(tk.first_payment) === null ? "" : String(tk.first_payment).slice(0, 10),
      paymentsPerYear: num(tk.payments_per_year) ?? 12,
    };
  }
  if (data.boligprioritet) {
    out.bp = {
      balance: num(bp.balance) ?? 0,
      ratePct: num(bp.interest_pct) ?? 0,
      feePct: num(bp.fee_pct) ?? 0,
      years: num(bp.years) ?? 30,
      interestOnlyUntil: isoToTime(bp.interest_only_until) === null ? "" : String(bp.interest_only_until).slice(0, 10),
    };
  }
  return out;
}

// ---------- comparable sales pasted as a table ----------

const COMP_COLUMNS = {
  address: ["address", "adresse", "vej"],
  postcode: ["postcode", "postnr", "postnummer", "zip", "zipcode", "postalcode"],
  saleDate: ["saledate", "solddate", "date", "dato", "salgsdato", "handelsdato"],
  areaSqm: ["sqm", "m2", "kvm", "area", "areasqm", "livingarea", "livingaream2", "size", "boligareal", "areal", "boligstorrelse", "storrelse"],
  salePrice: ["pricedkk", "price", "saleprice", "pris", "kobesum", "kontantpris", "salgspris"],
  tradeType: ["tradetype", "salestype", "saletype", "salgstype", "handelstype", "type"],
  assessment: ["assessment", "offentligvurdering", "offentligvurderinglatest", "ejendomsvaerdi"],
  assessmentYear: ["assessmentyear", "vurderingsar", "vurderingsaar", "valuationyear"],
  distanceKm: ["distancekm", "distance", "afstand", "afstandkm"],
};

/** "Sale date", "sale_date" and "Salgsdato" all fold to plain letters and digits. */
const foldHeader = (h) =>
  String(h).trim().toLowerCase().replace(/æ/g, "ae").replace(/ø/g, "o").replace(/å/g, "a").replace(/[^a-z0-9]/g, "");

function tableColumns(header) {
  const folded = header.map(foldHeader);
  const out = {};
  for (const [field, names] of Object.entries(COMP_COLUMNS)) {
    const i = folded.findIndex((h) => names.includes(h));
    if (i >= 0) out[field] = i;
  }
  return out;
}

/**
 * Comparable sales from a pasted table (comma, semicolon or tab separated, with
 * a header row). Needs date, living area and price columns; address, trade type,
 * public assessment and distance are read when present. Family sales
 * ("Fam. Salg", "familiehandel") are often below market price and are left out
 * unless `includeFamilySales`.
 */
export function parseCompsTable(text, { includeFamilySales = false, defaultMatchScore = 0.8, defaultDistanceKm = 2 } = {}) {
  const source = String(text ?? "").replace(/^﻿/, "");
  const firstLine = source.split(/\r?\n/).find((line) => line.trim()) || "";
  let best = null;
  for (const delimiter of ["\t", ";", ","]) {
    if (!firstLine.includes(delimiter)) continue;
    const rows = splitCsv(source, delimiter);
    const columns = tableColumns(rows[0] || []);
    if (["saleDate", "areaSqm", "salePrice"].every((k) => k in columns)) {
      best = { rows, columns };
      break;
    }
  }
  if (!best) {
    return { ok: false, columns: null, error: "Couldn't find columns for the sale date, living area (m²) and price in the first row.", comps: [] };
  }
  const { rows, columns } = best;
  const cell = (row, field) => (field in columns ? String(row[columns[field]] ?? "").trim() : "");
  const number = (row, field) => {
    const v = cell(row, field);
    if (!v || /^(null|none|nan|-|n\/a)$/i.test(v)) return null;
    const n = parseAmount(v.replace(/kr\.?|dkk|m²|m2/gi, ""));
    return Number.isFinite(n) ? n : null;
  };
  const comps = [];
  let family = 0;
  let invalid = 0;
  for (const row of rows.slice(1)) {
    const tradeType = cell(row, "tradeType");
    if (/fam|familie/i.test(tradeType) && !includeFamilySales) {
      family++;
      continue;
    }
    let address = cell(row, "address");
    const postcode = cell(row, "postcode");
    if (/^\d{4}$/.test(postcode) && compPostcode(address) !== postcode) address = address ? `${address}, ${postcode}` : postcode;
    const comp = normalizeComp({
      address,
      saleDate: parseDate(cell(row, "saleDate")),
      salePrice: number(row, "salePrice"),
      areaSqm: number(row, "areaSqm"),
      distanceKm: number(row, "distanceKm") ?? defaultDistanceKm,
      matchScore: defaultMatchScore,
      assessment: number(row, "assessment"),
      assessmentYear: number(row, "assessmentYear"),
      source: "pasted table",
    });
    if (comp) comps.push(comp);
    else invalid++;
  }
  return {
    ok: comps.length > 0,
    columns,
    comps,
    skippedFamily: family,
    skippedInvalid: invalid,
    error: comps.length ? "" : "No usable sales: each needs a date, a living area and a price.",
  };
}

// ---------- offentlig vurdering pasted per address (Finance-App mortgage.address_key / parse_vurdering_lines / apply_vurderinger) ----------

const TRAILING_TOWN = /(?:,\s*|\s+)\d{4}\s+[a-zæøåéü][^\d,]*$/;

/**
 * An address for matching: postcode and town left out, lower case, æ/ø/å folded,
 * punctuation dropped. "Eksempelvej 3, 2. tv, 2100 København Ø" → "eksempelvej 3 2 tv",
 * so the floor and door must agree (flats in one building are valued apart).
 */
export function addressKey(address) {
  return String(address ?? "")
    .trim()
    .toLowerCase()
    .replace(TRAILING_TOWN, "")
    .replace(/æ/g, "ae")
    .replace(/ø/g, "oe")
    .replace(/å/g, "aa")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** A Danish-format krone amount ("3.450.000", "1.234,50") or null; as Finance-App _danish_kr. */
function danishKr(text) {
  let t = String(text ?? "").replace(/\s/g, "");
  t = t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t.replace(/\./g, "");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/**
 * Offentlig vurderinger pasted one per line: address; amount; year (year optional),
 * separated by semicolons, tabs or |. Amounts are Danish style ("2.400.000 kr").
 * Returns { rows: [{ address, key, assessment, year }], skipped: lines that are not one }.
 */
export function parseVurderingLines(text) {
  const rows = [];
  let skipped = 0;
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split(/[;\t|]/).map((p) => p.trim());
    const address = parts[0] || "";
    const amount = parts.length > 1 ? danishKr(parts[1].replace(/[^0-9.,]/g, "")) : null;
    const yearMatch = parts.length > 2 ? parts[2].match(/(?<!\d)(19\d{2}|2[01]\d{2})(?!\d)/) : null;
    const key = addressKey(address);
    if (amount === null || amount < 10000 || !/[a-z]/.test(key) || !/\d/.test(key)) {
      skipped++;
      continue;
    }
    rows.push({ address, key, assessment: amount, year: yearMatch ? Number(yearMatch[1]) : null });
  }
  return { rows, skipped };
}

/**
 * Set the offentlig vurdering (and year) of each sale whose addressKey matches a
 * pasted row; a later row for the same address wins. Returns { comps (new objects
 * for the changed ones), updated: sales changed, unmatched: pasted addresses that
 * matched no sale }.
 */
export function applyVurderinger(comps, rows) {
  const byKey = new Map((rows || []).map((r) => [r.key, r]));
  const used = new Set();
  let updated = 0;
  const out = (comps || []).map((c) => {
    const key = addressKey(c.address);
    const row = key ? byKey.get(key) : undefined;
    if (!row) return c;
    updated++;
    used.add(key);
    return { ...c, assessment: row.assessment, assessmentYear: row.year };
  });
  const unmatched = [...byKey.entries()].filter(([k]) => !used.has(k)).map(([, r]) => r.address);
  return { comps: out, updated, unmatched };
}

// ---------- postcode filter (Finance-App mortgage.postcode_of / filter_comps_by_postcode) ----------

/** The Danish postcode in an address: the last stand-alone four-digit number, "" if none. */
export function compPostcode(address) {
  const found = String(address ?? "").match(/(?<!\d)\d{4}(?!\d)/g);
  return found ? found[found.length - 1] : "";
}

/**
 * Splits sales into those whose address has this postcode and those left out
 * (another postcode, or none in the address). An empty postcode keeps every sale.
 */
export function filterCompsByPostcode(comps, postcode) {
  const code = String(postcode ?? "").trim();
  const all = comps || [];
  if (!code) return { kept: [...all], excluded: [] };
  const kept = [];
  const excluded = [];
  for (const c of all) (compPostcode(c.address) === code ? kept : excluded).push(c);
  return { kept, excluded };
}
