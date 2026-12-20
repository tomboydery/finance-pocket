// Offentlig ejendomsvurdering for an address, from Datafordeler's GraphQL services.
// Port of the desktop app's finance_core/vur_lookup.py; keep the two and their tests in step.
//
// 1. DAR v2 DAR_Adresse: the address, found by street and house number and matched on
//    street, number, floor and door (mortgage.addressKey) and postcode.
// 2. EBR v1 EBR_Ejendomsbeliggenhed: the property (BFE number) at that address.
// 3. VUR v2 VUR_BFEKrydsreference and VUR_Ejendomsvurdering: its valuations.
//
// Nothing here runs unless the person saves a Datafordeler key and asks for a lookup.
// The key is sent as the apikey query parameter and kept out of every error message.

import { addressKey, compPostcode } from "./mortgage.js";

export const GRAPHQL_BASE = "https://graphql.datafordeler.dk";
export const SERVICES = { DAR: "DAR/v2", EBR: "EBR/v1", VUR: "VUR/v2" };
const DAR_CURRENT_STATUS = "3"; // gældende

const isoSeconds = (date) => date.toISOString().replace(/\.\d{3}Z$/, "Z");

/** A client for the three services. fetchImpl is window.fetch, or a fake in tests. */
export function createClient(apiKey, fetchImpl = (...args) => fetch(...args), now = new Date()) {
  const key = String(apiKey ?? "").trim();
  const moment = isoSeconds(now);
  const clean = (text) => (key ? String(text).split(encodeURIComponent(key)).join("<key>").split(key).join("<key>") : String(text));
  async function query(service, gql) {
    if (!key) return { ok: false, error: "Missing Datafordeler API key." };
    const url = `${GRAPHQL_BASE}/${SERVICES[service]}?apikey=${encodeURIComponent(key)}`;
    let reply;
    try {
      const resp = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: gql }),
      });
      try {
        reply = await resp.json();
      } catch {
        reply = {};
      }
      if (!resp.ok && !(reply && reply.errors)) {
        const code = reply.errorCode || `HTTP ${resp.status}`;
        reply = { errors: [{ message: reply.detail || reply.title || `HTTP ${resp.status}`, extensions: { code } }] };
      }
    } catch (err) {
      return { ok: false, error: clean(`Datafordeler request failed: ${err && err.message ? err.message : err}`) };
    }
    const errors = (reply && reply.errors) || [];
    if (errors.length) {
      const first = errors[0];
      const code = (first.extensions || {}).code || "";
      return { ok: false, error: clean(`${first.message || "Datafordeler error"}${code ? ` (${code})` : ""}`) };
    }
    return { ok: true, data: (reply && reply.data) || {} };
  }
  return { query, at: () => `virkningstid: "${moment}", registreringstid: "${moment}"` };
}

const stampTime = (stamp) => {
  if (typeof stamp !== "string" || !stamp) return null;
  const t = Date.parse(stamp);
  return Number.isFinite(t) && /(Z|[+-]\d{2}:?\d{2})$/.test(stamp) ? t : null;
};

/**
 * The key's block in the encrypted sync file ({key, updatedAt}); null when no key is saved,
 * so forgetting the key on one device never removes it from the other.
 * Same as the desktop's finance_core/vur_lookup.py key_sync_block.
 */
export function keySyncBlock(key, savedAt) {
  const k = String(key ?? "").trim();
  return k ? { key: k, updatedAt: savedAt || "" } : null;
}

/**
 * The {key, updatedAt} from a decrypted sync file that should replace this device's key, or null:
 * taken when this device has none, or when it differs and was saved later (a key with a time
 * beats one without). Same as the desktop's incoming_key.
 */
export function incomingKey(localKey, localSavedAt, data) {
  const block = data && typeof data === "object" ? data.datafordeler : null;
  if (!block || typeof block !== "object" || typeof block.key !== "string" || !block.key.trim()) return null;
  const key = block.key.trim();
  const stamp = typeof block.updatedAt === "string" ? block.updatedAt : "";
  const local = String(localKey ?? "").trim();
  if (key === local) return null;
  if (!local) return { key, updatedAt: stamp };
  const incomingTime = stampTime(stamp);
  const localTime = stampTime(localSavedAt);
  if (incomingTime !== null && (localTime === null || incomingTime > localTime)) return { key, updatedAt: stamp };
  return null;
}

/** The street and house number an address starts with ("Elstarvej 20, 1. 104" -> "Elstarvej 20"). */
export function streetAndNumber(address) {
  const first = String(address ?? "").split(",")[0].trim();
  const match = first.match(/^(.*?\d+\s?[A-Za-z]?)(?=$|\s|,)/);
  return (match ? match[1] : first).replace(/\s+/g, " ").trim();
}

const nodesOf = (data, name) => ((data[name] || {}).nodes || []);

export async function findAddress(client, address) {
  const prefix = streetAndNumber(address);
  if (!prefix || !/\d/.test(prefix)) return { ok: false, error: "No street and house number in the address." };
  const gql = `query { DAR_Adresse(first: 200, ${client.at()}, where: { adressebetegnelse: { startsWith: ${JSON.stringify(`${prefix},`)} } }) { nodes { id_lokalId adressebetegnelse status } } }`;
  const result = await client.query("DAR", gql);
  if (!result.ok) return result;
  const nodes = nodesOf(result.data, "DAR_Adresse");
  const wantKey = addressKey(address);
  const wantPostcode = compPostcode(address);
  const hits = nodes
    .filter((n) => addressKey(n.adressebetegnelse) === wantKey && (!wantPostcode || compPostcode(n.adressebetegnelse) === wantPostcode))
    .sort((a, b) => (String(a.status) !== DAR_CURRENT_STATUS) - (String(b.status) !== DAR_CURRENT_STATUS));
  if (!hits.length) {
    const flats = nodes.filter((n) => addressKey(n.adressebetegnelse).startsWith(`${wantKey} `)).length;
    if (flats) return { ok: false, error: `${flats} flats at ${prefix}: the address needs its floor and door.` };
    return { ok: false, error: "Address not found in DAR." };
  }
  return { ok: true, id: hits[0].id_lokalId, address: hits[0].adressebetegnelse };
}

export async function bfeForAddress(client, addressId) {
  const gql = `query { EBR_Ejendomsbeliggenhed(first: 20, ${client.at()}, where: { adresseLokalId: { eq: ${JSON.stringify(String(addressId))} } }) { nodes { bestemtFastEjendomBFENr status } } }`;
  const result = await client.query("EBR", gql);
  if (!result.ok) return result;
  const numbers = nodesOf(result.data, "EBR_Ejendomsbeliggenhed")
    .map((n) => Number.parseInt(n.bestemtFastEjendomBFENr, 10))
    .filter(Number.isFinite);
  if (!numbers.length) return { ok: false, error: "No property (BFE) registered at this address; for a flat, add its floor and door." };
  return { ok: true, bfe: numbers[0] };
}

export async function valuationsForBfe(client, bfe) {
  const refs = await client.query("VUR", `query { VUR_BFEKrydsreference(first: 500, where: { BFEnummer: { eq: ${Math.trunc(bfe)} } }) { nodes { fkEjendomsvurderingID } } }`);
  if (!refs.ok) return refs;
  const ids = [...new Set(nodesOf(refs.data, "VUR_BFEKrydsreference")
    .map((n) => Number.parseInt(n.fkEjendomsvurderingID, 10)).filter(Number.isFinite))].sort((a, b) => a - b);
  const rows = [];
  for (let start = 0; start < ids.length; start += 100) {
    const chunk = ids.slice(start, start + 100).join(",");
    const result = await client.query("VUR", `query { VUR_Ejendomsvurdering(first: 500, where: { id: { in: [${chunk}] } }) { nodes { id aar ejendomvaerdiBeloeb ajourfoeringDato } } }`);
    if (!result.ok) return result;
    for (const node of nodesOf(result.data, "VUR_Ejendomsvurdering")) {
      const year = Number.parseInt(node.aar, 10);
      const value = Number(node.ejendomvaerdiBeloeb);
      if (Number.isFinite(year) && Number.isFinite(value) && value > 0) rows.push({ year, value, updated: String(node.ajourfoeringDato || "") });
    }
  }
  return { ok: true, rows };
}

/** The valuation for `year` when there is one, else the newest year; within a year the latest update. */
export function pickValuation(rows, year = null) {
  if (!rows || !rows.length) return null;
  const same = year ? rows.filter((r) => r.year === Number(year)) : [];
  const pool = same.length ? same : rows;
  return pool.reduce((best, r) => (r.year > best.year || (r.year === best.year && r.updated > best.updated) ? r : best));
}

/** {ok, value, year, updated, bfe, matchedAddress} or {ok: false, error, bfe?}. */
export async function lookupVurdering(client, address, year = null) {
  const found = await findAddress(client, address);
  if (!found.ok) return found;
  const bfe = await bfeForAddress(client, found.id);
  if (!bfe.ok) return { ...bfe, matchedAddress: found.address };
  const vals = await valuationsForBfe(client, bfe.bfe);
  if (!vals.ok) return { ...vals, bfe: bfe.bfe, matchedAddress: found.address };
  const best = pickValuation(vals.rows, year);
  if (!best) return { ok: false, error: "No offentlig vurdering for this property.", bfe: bfe.bfe, matchedAddress: found.address };
  return { ok: true, value: best.value, year: best.year, updated: best.updated, bfe: bfe.bfe, matchedAddress: found.address };
}

/**
 * Looks up the sales that have no offentlig vurdering yet, one at a time.
 * {comps, updated, failed: [{address, error}], stopped}. A refused key or no connection stops
 * at once (stopped: the error); a browser shows a wrong key as a failed request, since
 * Datafordeler answers its pre-check without the cross-site header then.
 */
export async function fillMissing(client, comps, year = null, onProgress = () => {}) {
  const missing = comps.filter((c) => !(Number(c.assessment) > 0) && String(c.address || "").trim());
  const found = new Map();
  const failed = [];
  let stopped = "";
  for (let i = 0; i < missing.length; i += 1) {
    onProgress(i, missing.length);
    const out = await lookupVurdering(client, missing[i].address, year);
    if (out.ok) found.set(missing[i], out);
    else {
      failed.push({ address: missing[i].address, error: out.error });
      if (/DAF-AUTH|Missing Datafordeler API key|request failed/.test(out.error)) {
        stopped = out.error;
        break;
      }
    }
  }
  onProgress(missing.length, missing.length);
  const next = comps.map((c) => (found.has(c) ? { ...c, assessment: found.get(c).value, assessmentYear: found.get(c).year } : c));
  return { comps: next, updated: found.size, failed, stopped };
}
