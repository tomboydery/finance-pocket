// Datafordeler valuation lookup against a fake API (synthetic addresses and values; no network).
// Same cases and values as the desktop's tests/test_vur_lookup.py.
import test from "node:test";
import assert from "node:assert/strict";
import * as v from "../js/vurlookup.js";

const KEY = "synthetic-key-123";
const NOW = new Date(Date.UTC(2026, 11, 20, 12));
const ADDRESSES = [
  { id_lokalId: "a-house", adressebetegnelse: "Eksempelvej 3, 2100 København Ø", status: "3" },
  { id_lokalId: "a-flat-1tv", adressebetegnelse: "Prøvegade 10, 1. tv, 2100 København Ø", status: "3" },
  { id_lokalId: "a-flat-1th", adressebetegnelse: "Prøvegade 10, 1. th, 2100 København Ø", status: "3" },
  { id_lokalId: "a-other-town", adressebetegnelse: "Eksempelvej 3, 8000 Aarhus C", status: "3" },
];
const BFE = { "a-house": "500001", "a-flat-1tv": "500002", "a-flat-1th": "500003" };
const VALUATIONS = {
  500001: [ // old-system 2020 (updated 2021) and new-system 2020 (updated 2025): the newer wins
    { id: 1, aar: 2019, ejendomvaerdiBeloeb: 2000000, ajourfoeringDato: "2020-03-01T00:00:00Z" },
    { id: 2, aar: 2020, ejendomvaerdiBeloeb: 2100000, ajourfoeringDato: "2021-02-13T00:00:00Z" },
    { id: 3, aar: 2020, ejendomvaerdiBeloeb: 3900000, ajourfoeringDato: "2025-08-19T00:00:00Z" },
    { id: 4, aar: 2018, ejendomvaerdiBeloeb: 0, ajourfoeringDato: "2019-01-01T00:00:00Z" },
  ],
  500002: [
    { id: 5, aar: 2022, ejendomvaerdiBeloeb: 2400000, ajourfoeringDato: "2025-05-01T00:00:00Z" },
    { id: 6, aar: 2024, ejendomvaerdiBeloeb: 2600000, ajourfoeringDato: "2026-05-01T00:00:00Z" },
  ],
  500003: [],
};

function fakeApi() {
  const calls = [];
  const reply = (data) => ({ ok: true, status: 200, json: async () => ({ data }) });
  const api = async (url, options) => {
    assert.ok(url.includes(`apikey=${KEY}`));
    const query = JSON.parse(options.body).query;
    calls.push([url.split("?")[0], query]);
    if (query.includes("DAR_Adresse")) {
      assert.ok(query.includes('virkningstid: "2026-12-20T12:00:00Z"'));
      const prefix = JSON.parse(query.split("startsWith: ")[1].split(" }")[0]);
      return reply({ DAR_Adresse: { nodes: ADDRESSES.filter((a) => a.adressebetegnelse.startsWith(prefix)) } });
    }
    if (query.includes("EBR_Ejendomsbeliggenhed")) {
      const id = JSON.parse(query.split("eq: ")[1].split(" }")[0]);
      return reply({ EBR_Ejendomsbeliggenhed: { nodes: BFE[id] ? [{ bestemtFastEjendomBFENr: BFE[id], status: "gældende" }] : [] } });
    }
    if (query.includes("VUR_BFEKrydsreference")) {
      const bfe = Number(query.split("eq: ")[1].split(" ")[0]);
      return reply({ VUR_BFEKrydsreference: { nodes: (VALUATIONS[bfe] || []).map((r) => ({ fkEjendomsvurderingID: r.id })) } });
    }
    if (query.includes("VUR_Ejendomsvurdering")) {
      const ids = new Set(query.split("in: [")[1].split("]")[0].split(",").map(Number));
      return reply({ VUR_Ejendomsvurdering: { nodes: Object.values(VALUATIONS).flat().filter((r) => ids.has(r.id)) } });
    }
    throw new Error(query);
  };
  api.calls = calls;
  return api;
}

const client = (api = fakeApi()) => v.createClient(KEY, api, NOW);

test("street and number", () => {
  assert.equal(v.streetAndNumber("Prøvegade 10, 1. tv, 2100 København Ø"), "Prøvegade 10");
  assert.equal(v.streetAndNumber("Malmøgade 5A, 2100 København Ø"), "Malmøgade 5A");
  assert.equal(v.streetAndNumber("Ny Østergade 3 kl, 1101 København K"), "Ny Østergade 3");
});

test("a house gets its newest valuation, and the newer of two for one year", async () => {
  const api = fakeApi();
  const out = await v.lookupVurdering(client(api), "Eksempelvej 3, 2100 København Ø");
  assert.deepEqual(out, { ok: true, value: 3900000, year: 2020, updated: "2025-08-19T00:00:00Z", bfe: 500001, matchedAddress: "Eksempelvej 3, 2100 København Ø" });
  assert.deepEqual(api.calls.map((c) => c[0]), [
    "https://graphql.datafordeler.dk/DAR/v2", "https://graphql.datafordeler.dk/EBR/v1",
    "https://graphql.datafordeler.dk/VUR/v2", "https://graphql.datafordeler.dk/VUR/v2",
  ]);
});

test("a flat matches floor and door, and a year can be asked for", async () => {
  let out = await v.lookupVurdering(client(), "Prøvegade 10, 1. tv, 2100 København Ø");
  assert.deepEqual([out.bfe, out.value, out.year], [500002, 2600000, 2024]);
  out = await v.lookupVurdering(client(), "Prøvegade 10, 1.TV", 2022);
  assert.deepEqual([out.value, out.year], [2400000, 2022]);
  // The town and postcode in either order, and without the floor's dot.
  out = await v.lookupVurdering(client(), "Prøvegade 10, 1.tv, København Ø, 2100");
  assert.deepEqual([out.bfe, out.matchedAddress], [500002, "Prøvegade 10, 1. tv, 2100 København Ø"]);
  assert.equal((await v.lookupVurdering(client(), "Eksempelvej 3, København Ø, 2100")).bfe, 500001);
  assert.match((await v.lookupVurdering(client(), "Eksempelvej 3, Aarhus C, 8000")).error, /^No property/);
  // A floor and door that don't exist never fall back to the building's other addresses.
  assert.match((await v.lookupVurdering(client(), "Prøvegade 10, 3. tv, 2100 København Ø")).error, /check the floor and door/);
  assert.match((await v.lookupVurdering(client(), "Prøvegade 10, st. tv, København Ø, 2100")).error, /check the floor and door/);
  assert.equal((await v.lookupVurdering(client(), "Prøvegade 10, 1. tv", 2010)).year, 2024);
});

test("lookup failures say why", async () => {
  assert.match((await v.lookupVurdering(client(), "Prøvegade 10, 2100 København Ø")).error, /check the floor and door/);
  assert.equal((await v.lookupVurdering(client(), "Ukendtvej 9, 2100 København Ø")).error, "Address not found in DAR.");
  assert.equal((await v.lookupVurdering(client(), "Eksempelvej 3, 2200 København N")).error, "Address not found in DAR.");
  const out = await v.lookupVurdering(client(), "Prøvegade 10, 1. th");
  assert.equal(out.ok, false);
  assert.equal(out.bfe, 500003);
  assert.match(out.error, /No offentlig vurdering/);
  assert.match((await v.lookupVurdering(client(), "Eksempelvej")).error, /No street and house number/);
});

test("errors never show the key", async () => {
  const failing = async (url) => { throw new Error(`connection to ${url} refused`); };
  const out = await v.createClient(KEY, failing, NOW).query("VUR", "{ __typename }");
  assert.equal(out.ok, false);
  assert.ok(!out.error.includes(KEY) && out.error.includes("<key>"));
  const denied = v.createClient(KEY, async () => ({ ok: false, status: 401, json: async () => ({ detail: "Access denied", errorCode: "DAF-AUTH-0005" }) }), NOW);
  assert.deepEqual(await denied.query("VUR", "{ x }"), { ok: false, error: "Access denied (DAF-AUTH-0005)" });
  assert.equal((await v.createClient("").query("VUR", "{ x }")).error, "Missing Datafordeler API key.");
});

test("pick valuation", () => {
  const rows = [{ year: 2020, value: 1, updated: "2021" }, { year: 2020, value: 2, updated: "2025" }, { year: 2022, value: 3, updated: "2024" }];
  assert.equal(v.pickValuation(rows).value, 3);
  assert.equal(v.pickValuation(rows, 2020).value, 2);
  assert.equal(v.pickValuation([]), null);
});

test("fill missing: only sales without a vurdering, and a key error stops at once", async () => {
  const comps = [
    { id: "1", address: "Eksempelvej 3, 2100 København Ø", assessment: null },
    { id: "2", address: "Prøvegade 10, 1. tv", assessment: 2000000, assessmentYear: 2022 },
    { id: "3", address: "Ukendtvej 9", assessment: 0 },
  ];
  const seen = [];
  const out = await v.fillMissing(client(), comps, null, (i, n) => seen.push(`${i}/${n}`));
  assert.equal(out.updated, 1);
  assert.deepEqual(out.comps.map((c) => [c.assessment, c.assessmentYear ?? null]), [[3900000, 2020], [2000000, 2022], [0, null]]);
  assert.deepEqual(out.failed, [{ address: "Ukendtvej 9", error: "Address not found in DAR." }]);
  assert.deepEqual(seen, ["0/2", "1/2", "2/2"]);
  assert.equal(out.stopped, "");
  let calls = 0;
  const denied = v.createClient(KEY, async () => { calls += 1; return { ok: false, status: 401, json: async () => ({ detail: "Unrecognized Authentication key", errorCode: "DAF-AUTH-0005" }) }; }, NOW);
  const stopped = await v.fillMissing(denied, comps);
  assert.equal(calls, 1);
  assert.equal(stopped.failed.length, 1);
  assert.equal(stopped.stopped, "Unrecognized Authentication key (DAF-AUTH-0005)");
  // In a browser a wrong key shows as a failed request: that stops too.
  calls = 0;
  const blocked = v.createClient(KEY, async () => { calls += 1; throw new TypeError("Failed to fetch"); }, NOW);
  const out2 = await v.fillMissing(blocked, comps);
  assert.equal(calls, 1);
  assert.equal(out2.stopped, "Datafordeler request failed: Failed to fetch");
  assert.equal(out2.updated, 0);
});

test("the key travels in the sync file, and the one saved last wins", () => {
  assert.equal(v.keySyncBlock("", "2026-12-01T10:00:00.000Z"), null);
  const block = v.keySyncBlock(" key-a ", "2026-12-01T10:00:00.000Z");
  assert.deepEqual(block, { key: "key-a", updatedAt: "2026-12-01T10:00:00.000Z" });
  const data = { datafordeler: block };
  assert.deepEqual(v.incomingKey("", "", data), block);
  assert.deepEqual(v.incomingKey("", "", { datafordeler: { key: "key-a" } }), { key: "key-a", updatedAt: "" });
  assert.equal(v.incomingKey("key-a", "2026-11-01T00:00:00.000Z", data), null);
  assert.deepEqual(v.incomingKey("key-b", "2026-11-30T23:59:59.000Z", data), block);
  assert.equal(v.incomingKey("key-b", "2026-12-01T10:00:01.000Z", data), null);
  assert.deepEqual(v.incomingKey("key-b", "", data), block);
  assert.equal(v.incomingKey("key-b", "2026-11-01T00:00:00.000Z", { datafordeler: { key: "key-a" } }), null);
  for (const empty of [{}, { datafordeler: null }, { datafordeler: { key: "  " } }, { datafordeler: { key: 5 } }, null]) {
    assert.equal(v.incomingKey("key-b", "", empty), null);
  }
});
