import test from "node:test";
import assert from "node:assert/strict";
import { parseAmount, parseDate, parseBankExport, splitCsv } from "../js/csv.js";

test("parseAmount reads Danish and plain formats", () => {
  assert.equal(parseAmount("-1.234,56"), -1234.56);
  assert.equal(parseAmount("1 234,5"), 1234.5);
  assert.equal(parseAmount("-440,53 kr."), -440.53);
  assert.equal(parseAmount("12.50"), 12.5); // the Python loader reads 1250 here
  assert.equal(parseAmount("1.234.567"), 1234567);
  assert.equal(parseAmount("-1.234"), -1234); // a single dot group is read as thousands, as in Danish
  assert.ok(Number.isNaN(parseAmount("")));
  assert.ok(Number.isNaN(parseAmount("abc")));
});

test("parseDate is day-first and rejects impossible dates", () => {
  assert.equal(parseDate("31-12-2026"), "2026-12-31");
  assert.equal(parseDate("1.2.2026"), "2026-02-01");
  assert.equal(parseDate("05/10/26"), "2026-10-05");
  assert.equal(parseDate("2026-10-05"), "2026-10-05");
  assert.equal(parseDate("31-02-2026"), "");
  assert.equal(parseDate("hello"), "");
});

test("splitCsv handles quotes, escaped quotes and CRLF", () => {
  assert.deepEqual(splitCsv('a;"b;c";"say ""hi"""\r\n1;2;3\r\n\r\n', ";"), [
    ["a", "b;c", 'say "hi"'],
    ["1", "2", "3"],
  ]);
});

test("parseBankExport reports missing columns", () => {
  assert.throws(() => parseBankExport("Date;Text\n01-10-2026;Netto\n"), /Missing required columns/);
});

test("parseBankExport accepts mixed date styles within a file", () => {
  const rows = parseBankExport("Dato;Tekst;Beløb;Saldo;Valuta\n01-10-2026;Netto;-10,00;0;DKK\n02.10.2026;Lidl;-5,00;0;DKK\n");
  assert.deepEqual(rows.map((r) => r.date), ["2026-10-01", "2026-10-02"]);
});
