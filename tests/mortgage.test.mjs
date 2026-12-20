// Hand-checked loan, valuation and LTV results (synthetic numbers).
import test from "node:test";
import assert from "node:assert/strict";
import * as m from "../js/mortgage.js";
import { makeBackup, readBackup } from "../js/ledger.js";

const near = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);

test("annuity: 1,000,000 at 6% over 30 years is 5,995.51 a month", () => {
  near(m.monthlyAnnuityPayment(1000000, 6, 30), 5995.51);
  near(m.monthlyAnnuityPayment(120000, 0, 10), 1000);
  assert.equal(m.monthlyAnnuityPayment(0, 5, 30), 0);
});

test("erf matches tabulated values", () => {
  near(m.erf(0), 0, 1e-15);
  near(m.erf(0.5), 0.5204998778130465, 1e-14);
  near(m.erf(1), 0.8427007929497149, 1e-14);
  near(m.erf(-2), -0.9953222650189527, 1e-14);
  near(m.erf(3), 0.9999779095030014, 1e-14);
});

test("projection: interest-only on balance minus offset until the cutoff", () => {
  const rows = m.buildMortgageProjection({
    tkBalance: 120000, tkRatePct: 0, tkYears: 10,
    bpBalance: 100000, bpRatePct: 6, bpYears: 10, bpInterestOnlyUntil: "2026-03-01",
    offsetBalance: 20000, months: 3, today: "2026-01-15",
  });
  assert.deepEqual(rows.map((r) => r.month), ["2026-01", "2026-02", "2026-03"]);
  // 80,000 × 6% / 12 = 400 interest, no principal, in January and February.
  near(rows[0].bpPayment, 400);
  near(rows[1].bpBalance, 100000);
  near(rows[0].tkPayment, 1000);
  near(rows[1].tkBalance, 118000);
  // From March: annuity on 100,000 over 10 − (45 days / 30.44)/12 years.
  near(rows[2].bpPayment, m.monthlyAnnuityPayment(100000, 6, 10 - 45 / 30.44 / 12), 1e-9);
});

test("valuation: two comps at 50k and 60k kr/m² give 5.5M and P(LTV≤80%) = 50%", () => {
  const comps = [
    { address: "A", saleDate: "2026-12-10", salePrice: 5000000, areaSqm: 100, distanceKm: 0, matchScore: 1 },
    { address: "B", saleDate: "2026-12-10", salePrice: 6000000, areaSqm: 100, distanceKm: 0, matchScore: 1 },
  ];
  const v = m.estimateValueFromComps(comps, 100, 4400000, 5000000, "2026-12-10");
  near(v.estimatedValue, 5500000);
  near(v.lowValue, 5000000); // std 5,000 kr/m² × 100 m² beats 5% of value
  near(v.highValue, 6000000);
  near(v.calibratedValue, 5100000); // 2 comps → 20% weight on the comps value
  near(v.ltvOnCalibrated, 4.4 / 5.1, 1e-12);
  near(v.valueNeededFor80, 5500000);
  near(v.probabilityLtv80, 0.5, 1e-12);
  assert.equal(m.estimateValueFromComps([], 100, 1, 1).available, false);
});

test("valuation: your offentlig vurdering × the sales' sale price / valuation, mixed with kr/m²", () => {
  // Three sales today at 1.25 × their valuation; ours is valued at 4,000,000 → 5,000,000.
  const sale = (address, salePrice, assessment, assessmentYear) =>
    ({ address, saleDate: "2026-06-01", salePrice, areaSqm: 100, distanceKm: 0, matchScore: 1, assessment, assessmentYear });
  const comps = [sale("A", 5000000, 4000000, 2024), sale("B", 6000000, 4800000, 2024), sale("C", 5500000, 4400000, null)];
  const v = m.estimateValueFromComps(comps, 100, 4400000, 0, "2026-06-01", 4000000, 2024);
  assert.equal(v.assessmentUsed, true);
  assert.equal(v.assessmentCount, 3);
  near(v.assessmentRatio, 1.25, 1e-12);
  near(v.assessmentValue, 5000000);
  near(v.assessmentStd, 250000); // all ratios agree: the 5% floor
  // kr/m²: 50,000 / 60,000 / 55,000 → 5,500,000, spread √((5000² + 5000²) / 3) × 100 = 408,248.
  const ppm2Std = Math.sqrt((2 * 5000 ** 2) / 3) * 100;
  near(v.ppm2Value, 5500000);
  near(v.ppm2Std, ppm2Std);
  // Inverse-variance mix: 72.7% on the valuation method.
  const share = 1 / 250000 ** 2 / (1 / 250000 ** 2 + 1 / ppm2Std ** 2);
  near(share, 0.72727, 1e-5);
  near(v.assessmentShare, share, 1e-12);
  near(v.estimatedValue, share * 5000000 + (1 - share) * 5500000); // 5,136,364
  near(v.stdValue, share * 250000 + (1 - share) * ppm2Std);
  // A valuation from another round leaves too few sales; without our year, all count.
  comps[1].assessmentYear = 2020;
  const fewer = m.estimateValueFromComps(comps, 100, 0, 0, "2026-06-01", 4000000, 2024);
  assert.equal(fewer.assessmentUsed, false);
  assert.match(fewer.assessmentReason, /2 of the sales/);
  near(fewer.estimatedValue, 5500000);
  assert.equal(m.estimateValueFromComps(comps, 100, 0, 0, "2026-06-01", 4000000).assessmentUsed, true);
  // Weighted median: the middle of the two middle values with equal weights.
  near(m.weightedMedian([1.4, 1.0, 1.2, 1.3], [1, 1, 1, 1]), 1.25, 1e-12);
  near(m.weightedMedian([1.0, 2.0], [3, 1]), 1.0, 1e-12);
});

test("LTV forecast: month the loan reaches 80%, flat and with 12% growth", () => {
  const projection = m.buildMortgageProjection({
    tkBalance: 900000, tkRatePct: 0, tkYears: 10, bpBalance: 0, bpRatePct: 0, bpYears: 10,
    bpInterestOnlyUntil: "", offsetBalance: 0, months: 24, today: "2026-12-10",
  });
  // 7,500 a month off 900,000: 800,000 (80% of 1M) after 13⅓ months, so the 14th month.
  const flat = m.ltvForecast(projection, 1000000, 0);
  assert.equal(flat.reaches80, "2028-01");
  near(flat.points[0].ltv, 0.8925, 1e-12);
  // 12% a year: after 7 months 847,500 ≤ 0.8 × 1.12^(7/12) M = 854,674; after 6, 855,000 > 846,641.
  const growing = m.ltvForecast(projection, 1000000, 12);
  assert.equal(growing.reaches80, "2027-06");
  near(growing.points[11].value, 1120000, 1e-6);
  // With comps: balance / 0.8 equal to the comps value gives 50%.
  const v = { available: true, estimatedValue: 5500000, stdValue: 500000 };
  near(m.ltvForecast([{ month: "2027-01", totalBalance: 4400000 }], 5000000, 0, v).points[0].probability, 0.5, 1e-12);
  assert.equal(m.ltvForecast(projection.slice(0, 3), 1000000, 0).reaches80, null);
});

test("Boliga paste reads Danish thousands correctly", () => {
  const out = m.parseBoligaText("Eksempelvej 9, 2100 København Ø\nSalgsdato 01-02-2026 Købesum 850.000 kr", "", 0.8, 40);
  assert.ok(out.ok);
  assert.equal(out.comps[0].salePrice, 850000); // the desktop's clean_amount reads 850
  assert.equal(out.comps[0].areaSqm, 40);
  near(out.comps[0].matchScore, 0.7, 1e-12);
  assert.equal(m.parseBoligaText("nothing here", "").ok, false);
});

test("comps merge by address, date and price; backups carry them", () => {
  const a = m.normalizeComp({ address: "Eksempelvej 3", saleDate: "2026-09-05", salePrice: 3450000, areaSqm: 90 });
  assert.equal(a.key, "eksempelvej 3|2026-09-05|3450000");
  assert.equal(m.normalizeComp({ address: "x", saleDate: "2026-02-30", salePrice: 1, areaSqm: 1 }), null);
  const { comps, added } = m.mergeComps([a], [
    { address: " EKSEMPELVEJ 3 ", saleDate: "2026-09-05", salePrice: 3450000, areaSqm: 95 },
    { address: "Prøvegade 10", saleDate: "2026-06-20", salePrice: 2995000, areaSqm: 85, distanceKm: 1.2 },
    { address: "Bad", saleDate: "", salePrice: 1, areaSqm: 1 },
  ]);
  assert.equal(added, 1);
  assert.equal(comps.length, 2);
  assert.equal(comps[0].areaSqm, 90); // the stored one is kept
  assert.equal(comps[1].matchScore, 0.8);

  const backup = makeBackup([], {}, "2026-12-10T00:00:00Z", comps);
  assert.equal(readBackup(backup).comps.length, 2);
  assert.deepEqual(readBackup(makeBackup([], {})).comps, []);
});

test("offset estimate and personal_settings import", () => {
  const rows = [
    { date: "2026-03-01", amount: 5000, balance: 45000, account: "Offset" },
    { date: "2026-04-01", amount: 5000, balance: 52000, account: "Offset" },
  ];
  assert.equal(m.estimateOffsetBalance(rows).suggestedBalance, 52000);
  assert.equal(m.estimateOffsetBalance(rows.map((r) => ({ ...r, balance: null }))).suggestedBalance, 10000);
  assert.equal(m.estimateOffsetBalance([{ date: "2026-03-01", amount: 1, account: "Personal" }]).available, false);

  const home = m.homeFromSettingsFile({
    property: { size_sqm: 100 },
    totalkredit: { balance: 2500000, interest_pct: 3, years: 30 },
    boligprioritet: { balance: 500000, interest_pct: 4.5, years: 30, interest_only_until: "2035-01-01" },
  });
  assert.deepEqual(home, {
    sizeSqm: 100,
    tk: { balance: 2500000, ratePct: 3, bidragPct: 0, years: 30, originalBalance: 0, firstPayment: "", paymentsPerYear: 12 },
    bp: { balance: 500000, ratePct: 4.5, feePct: 0, years: 30, interestOnlyUntil: "2035-01-01" },
  });
  const loans = m.homeFromSettingsFile({
    totalkredit: { balance: 1, interest_pct: 2.5, bidrag_pct: 0.85, years: 30, original_balance: 2000000,
                   first_payment: "2026-03-31", payments_per_year: 4 },
    boligprioritet: { balance: 400000, interest_pct: 5.25, fee_pct: 0.5, years: 28.5, interest_only_until: "2034-06-30" },
  });
  assert.deepEqual(loans.tk, { balance: 1, ratePct: 2.5, bidragPct: 0.85, years: 30, originalBalance: 2000000,
                               firstPayment: "2026-03-31", paymentsPerYear: 4 });
  assert.equal(loans.bp.feePct, 0.5);
  const valued = m.homeFromSettingsFile({ property: { size_sqm: 80, offentlig_vurdering: 2400000, vurderingsaar: 2024,
                                                      address: "Eksempelvej 1, 2. th", city: "2100 København Ø" } });
  assert.equal(valued.address, "Eksempelvej 1, 2. th, 2100 København Ø");
  assert.equal(valued.assessment, 2400000);
  assert.equal(valued.assessmentYear, 2024);
  assert.throws(() => m.homeFromSettingsFile({ fixed_bills: [] }));
});

test("comps pasted as a table: own size per sale, family sales left out", () => {
  const text = [
    "address,sale_date,rooms,sqm,price_dkk,price_per_sqm_dkk,monthly_ejerudgift_dkk,trade_type,build_year",
    '"Prøvevej 1, st. th., 9999 Eksempelby",2026-10-22,3,101,8300000,82178,null,Alm. Salg,1982',
    '"Prøvevej 2, 2., 9999 Eksempelby",2026-09-23,3,109,7905000,72523,null,Fam. Salg,1897',
    '"Prøvevej 3, 1. tv., 9999 Eksempelby",2026-09-22,3,null,2600000,36620,null,Alm. Salg,1937',
    '"Prøvevej 4, 4. tv., 9999 Eksempelby",2026-09-18,3,105,6595000,62810,null,Alm. Salg,1938',
  ].join("\n");
  const out = m.parseCompsTable(text);
  assert.ok(out.ok);
  assert.deepEqual(out.comps.map((c) => [c.address, c.saleDate, c.areaSqm, c.salePrice]), [
    ["Prøvevej 1, st. th., 9999 Eksempelby", "2026-10-22", 101, 8300000],
    ["Prøvevej 4, 4. tv., 9999 Eksempelby", "2026-09-18", 105, 6595000],
  ]);
  assert.equal(out.skippedFamily, 1);
  assert.equal(out.skippedInvalid, 1);
  assert.equal(out.comps[0].key, "prøvevej 1, st. th., 9999 eksempelby|2026-10-22|8300000");
  assert.equal(m.parseCompsTable(text, { includeFamilySales: true }).comps.length, 3);

  // Danish headers, semicolons, day-first dates and Danish numbers.
  const dk = "Adresse;Salgsdato;Boligareal;Købesum;Salgstype\nEksempelgade 9;05-09-2026;90 m²;3.450.000 kr.;Fri handel\n";
  const d = m.parseCompsTable(dk);
  assert.deepEqual(d.comps.map((c) => [c.saleDate, c.areaSqm, c.salePrice]), [["2026-09-05", 90, 3450000]]);

  // Boliga page text and tables without the needed columns are not tables.
  assert.equal(m.parseCompsTable("Eksempelvej 3 Salgsdato 05-09-2026 Købesum 3.450.000 kr").columns, null);
  assert.equal(m.parseCompsTable("address,price\nA,1").columns, null);
});

test("compPostcode reads the last stand-alone four-digit number, like Finance-App postcode_of", () => {
  assert.equal(m.compPostcode("Eksempelvej 12, 2. th, 2100 København Ø"), "2100");
  assert.equal(m.compPostcode("Eksempelvej 1234, 2100 København Ø"), "2100");
  assert.equal(m.compPostcode("Eksempelvej 12, st."), "");
  assert.equal(m.compPostcode(null), "");
  assert.equal(m.compPostcode("Eksempelvej 12, 21000"), "");
});

test("filterCompsByPostcode keeps only sales in that postcode", () => {
  const comps = [
    { address: "Eksempelvej 1, 2100 København Ø", salePrice: 3000000 },
    { address: "Prøvegade 2, 1. tv, 2200 København N", salePrice: 2500000 },
    { address: "Testvej 3", salePrice: 2000000 },
    { address: "Eksempelvej 9, 2100 København Ø", salePrice: 3100000 },
  ];
  const { kept, excluded } = m.filterCompsByPostcode(comps, "2100");
  assert.deepEqual(kept.map((c) => c.salePrice), [3000000, 3100000]);
  assert.deepEqual(excluded.map((c) => c.salePrice), [2500000, 2000000]);
  assert.equal(m.filterCompsByPostcode(comps, "").kept.length, 4);
  assert.equal(m.filterCompsByPostcode(comps, " 9999 ").kept.length, 0);
});

test("a pasted postcode column is added to the address when missing", () => {
  const text = "Adresse;Postnr;Salgsdato;Boligareal;Købesum\nEksempelvej 1;2100;01-03-2026;80;3.000.000\nPrøvegade 2, 2200 København N;2200;02-03-2026;90;2.700.000";
  const out = m.parseCompsTable(text);
  assert.deepEqual(out.comps.map((c) => c.address), ["Eksempelvej 1, 2100", "Prøvegade 2, 2200 København N"]);
});

test("the settings file postcode becomes the comparable-sales postcode", () => {
  assert.equal(m.homeFromSettingsFile({ property: { postcode: "2100", size_sqm: 80 } }).compPostcode, "2100");
  assert.equal(m.homeFromSettingsFile({ property: { size_sqm: 80 } }).compPostcode, undefined);
});

test("BoligPrioritet interest from daily Offset balances (hand-checked)", () => {
  const rows = [
    { date: "2026-09-30", amount: -1000, balance: -400000, account: "Offset" },
    // Same day, newest first: +50,000 took it to -350,000, then -5,000 to -355,000.
    { date: "2026-10-10", amount: -5000, balance: -355000, account: "Offset" },
    { date: "2026-10-10", amount: 50000, balance: -350000, account: "Offset" },
    { date: "2026-10-12", amount: -99, balance: 1234, account: "Personal" },
  ];
  assert.deepEqual(m.latestCreditBalance(rows), { date: "2026-10-10", balance: -355000 });
  assert.equal(m.offsetFromBalance(-123400, 500000), 376600);
  assert.equal(m.offsetFromBalance(1000, 500000), 500000);
  const [sep, oct, nov] = m.monthlyCreditInterest(rows, 500000, 5, 0.4, 365, "2026-11-15");
  assert.deepEqual([sep.status, sep.days, sep.total], ["Partial", 1, 60.27]);
  // (400,000 x 9 + 355,000 x 22) x 5% / 365 and 500,000 x 0.4% x 31 / 365
  assert.deepEqual([oct.status, oct.interest, oct.fee, oct.total], ["Complete", 1563.01, 169.86, 1732.88]);
  assert.deepEqual([nov.status, nov.days, nov.total, nov.estimate], ["In progress", 15, 811.64, 1623.29]);
});

const VURDERING_TEXT = `Adresse;Offentlig vurdering;År
Eksempelvej 3, 2. tv; 2.400.000 kr; 2024
Prøvegade 10\t1.950.000
not a valuation
Testallé 7, 1. mf | 3.100.000 kr. | vurdering 2022
Eksempelvej 3, 2. th; 2.500.000; 2024
Ukendtvej 9; 1.000.000; 2024
Prøvegade 10; 2.000.000 kr; 2024
`;

test("offentlig vurdering paste: address keys, lines and matching (as Finance-App)", () => {
  assert.equal(m.addressKey("Eksempelvej 3, 2. tv, 2100 København Ø"), "eksempelvej 3 2 tv");
  assert.equal(m.addressKey("EKSEMPELVEJ 3, 2.TV."), "eksempelvej 3 2 tv");
  assert.equal(m.addressKey("Søgade 12 st, 8000 Aarhus C"), "soegade 12 st");
  assert.equal(m.addressKey("Prøvegade 10 2100 København Ø"), "proevegade 10");
  assert.equal(m.addressKey("Testallé 7, 1. mf"), "testalle 7 1 mf");
  assert.equal(m.addressKey("Strandvejen 1234"), "strandvejen 1234");

  const parsed = m.parseVurderingLines(VURDERING_TEXT);
  assert.equal(parsed.skipped, 2);
  assert.deepEqual(parsed.rows.map((r) => [r.key, r.assessment, r.year]), [
    ["eksempelvej 3 2 tv", 2400000, 2024], ["proevegade 10", 1950000, null], ["testalle 7 1 mf", 3100000, 2022],
    ["eksempelvej 3 2 th", 2500000, 2024], ["ukendtvej 9", 1000000, 2024], ["proevegade 10", 2000000, 2024],
  ]);

  const sales = [
    { address: "Eksempelvej 3, 2. tv, 2100 København Ø", salePrice: 3000000, assessment: null },
    { address: "Eksempelvej 3, 1. tv, 2100 København Ø", salePrice: 2900000, assessment: 1 },
    { address: "Prøvegade 10, 2100 København Ø", salePrice: 2500000, assessment: null },
    { address: "Testallé 7, 1. mf, 2100 København Ø", salePrice: 3800000, assessment: null },
  ];
  const out = m.applyVurderinger(sales, parsed.rows);
  assert.equal(out.updated, 3);
  assert.deepEqual(out.comps.map((c) => [c.assessment, c.assessmentYear ?? null]), [[2400000, 2024], [1, null], [2000000, 2024], [3100000, 2022]]);
  assert.deepEqual(out.unmatched, ["Eksempelvej 3, 2. th", "Ukendtvej 9"]);
  assert.equal(sales[0].assessment, null); // the input is not changed
});
