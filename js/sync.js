// Password-encrypted sync files and merging, shared with Finance-App
// (finance_core/sync.py implements the same scheme and rules).
//
// Encryption: AES-256-GCM with a key derived from the password by
// PBKDF2-SHA256 (600,000 iterations, random 16-byte salt, random 12-byte IV),
// using the browser's built-in Web Crypto. Without the password the file is
// unreadable, and any change to it makes decryption fail.

import { keyTransactions } from "./ledger.js";

export const ENCRYPTED_FORMAT = "finance-pocket-encrypted";
export const PBKDF2_ITERATIONS = 600000;
export const MIN_PASSWORD_LENGTH = 8;

const subtle = () => globalThis.crypto.subtle;

function toBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromBase64(text) {
  const binary = atob(String(text));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function deriveKey(password, salt, iterations, usage) {
  const material = await subtle().importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return subtle().deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  );
}

export function isEncrypted(data) {
  return Boolean(data) && data.format === ENCRYPTED_FORMAT;
}

export async function encryptBackup(backup, password, iterations = PBKDF2_ITERATIONS) {
  if (String(password).length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, iterations, "encrypt");
  const plaintext = new TextEncoder().encode(JSON.stringify(backup));
  const data = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv }, key, plaintext));
  return {
    format: ENCRYPTED_FORMAT,
    version: 1,
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations, salt: toBase64(salt) },
    cipher: { name: "AES-GCM", iv: toBase64(iv) },
    data: toBase64(data),
  };
}

export async function decryptBackup(envelope, password) {
  if (!isEncrypted(envelope) || envelope.version !== 1) throw new Error("This is not an encrypted Finance Pocket file.");
  const { kdf = {}, cipher = {} } = envelope;
  const iterations = Number(kdf.iterations);
  if (kdf.name !== "PBKDF2" || kdf.hash !== "SHA-256" || cipher.name !== "AES-GCM" || !(iterations >= 100000 && iterations <= 10000000)) {
    throw new Error("Unsupported encryption settings in this file.");
  }
  const key = await deriveKey(String(password), fromBase64(kdf.salt), iterations, "decrypt");
  let plaintext;
  try {
    plaintext = await subtle().decrypt({ name: "AES-GCM", iv: fromBase64(cipher.iv) }, key, fromBase64(envelope.data));
  } catch {
    throw new Error("Wrong password, or the file has been changed.");
  }
  return JSON.parse(new TextDecoder().decode(plaintext));
}

/** Whether an incoming version of a transaction should replace the stored one. */
function incomingWins(local, incoming) {
  const localReviewed = Boolean(local.reviewed);
  const incomingReviewed = Boolean(incoming.reviewed);
  if (incomingReviewed !== localReviewed) return incomingReviewed;
  return String(incoming.updatedAt || "") > String(local.updatedAt || "");
}

/**
 * Merge transactions from a sync file into the stored ones.
 * New keys are added. For a key already stored, the incoming category and type
 * replace the stored ones when the incoming row was reviewed and the stored one
 * was not, or both are equally reviewed and the incoming one was edited later.
 * Nothing is deleted. Returns { changed: rows to save, added, updated, unchanged }.
 */
export function mergeTransactions(localRows, incomingRows) {
  const byKey = new Map(keyTransactions(localRows).map((row) => [row.key, row]));
  const ids = new Set(localRows.map((row) => row.id));
  const changed = [];
  let added = 0;
  let updated = 0;
  let unchanged = 0;
  for (const incoming of keyTransactions(incomingRows)) {
    const local = byKey.get(incoming.key);
    if (!local) {
      let id = String(incoming.id || incoming.key);
      while (ids.has(id)) id += "+";
      ids.add(id);
      const row = { ...incoming, id, currency: incoming.currency || "DKK", balance: incoming.balance ?? null };
      byKey.set(row.key, row);
      changed.push(row);
      added++;
    } else if (incomingWins(local, incoming) && (local.category !== incoming.category || local.type !== incoming.type || !local.reviewed)) {
      const row = { ...local, category: incoming.category, type: incoming.type, reviewed: Boolean(incoming.reviewed), updatedAt: incoming.updatedAt || "" };
      byKey.set(row.key, row);
      changed.push(row);
      updated++;
    } else {
      unchanged++;
    }
  }
  return { changed, added, updated, unchanged };
}
