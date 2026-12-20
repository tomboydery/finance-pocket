// On-device storage (IndexedDB). Nothing here talks to the network.

const DB_NAME = "finance-pocket";
const DB_VERSION = 1;

let dbPromise = null;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("transactions")) db.createObjectStore("transactions", { keyPath: "id" });
        if (!db.objectStoreNames.contains("settings")) db.createObjectStore("settings");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return dbPromise;
}

async function run(storeNames, mode, work) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeNames, mode);
    let result;
    Promise.resolve(work(tx)).then((value) => {
      result = value;
    });
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("Storage transaction aborted"));
  });
}

const asPromise = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

export const DEFAULT_SETTINGS = {
  accounts: ["Personal", "Common", "Offset"],
  budgets: {},
  bills: [],
  theme: "auto",
};

export async function loadAll() {
  return run(["transactions", "settings"], "readonly", async (tx) => {
    // Issue both requests before awaiting, so the transaction stays active.
    const transactionsRequest = asPromise(tx.objectStore("transactions").getAll());
    const settingsRequest = asPromise(tx.objectStore("settings").get("app"));
    const compsRequest = asPromise(tx.objectStore("settings").get("comps"));
    const [transactions, saved, comps] = await Promise.all([transactionsRequest, settingsRequest, compsRequest]);
    return { transactions, settings: { ...DEFAULT_SETTINGS, ...(saved || {}) }, comps: comps || [] };
  });
}

export function putTransactions(rows) {
  return run(["transactions"], "readwrite", (tx) => {
    const store = tx.objectStore("transactions");
    for (const row of rows) store.put(row);
  });
}

export function deleteTransactions(ids) {
  return run(["transactions"], "readwrite", (tx) => {
    const store = tx.objectStore("transactions");
    for (const id of ids) store.delete(id);
  });
}

export function saveSettings(settings) {
  return run(["settings"], "readwrite", (tx) => {
    tx.objectStore("settings").put(settings, "app");
  });
}

/** Comparable home sales, kept beside the settings. */
export function saveComps(comps) {
  return run(["settings"], "readwrite", (tx) => {
    tx.objectStore("settings").put(comps, "comps");
  });
}

/** The app lock (Face ID / fingerprint passkey id and hashed backup PIN), or null. Never synced. */
export function loadLock() {
  return run(["settings"], "readonly", (tx) => asPromise(tx.objectStore("settings").get("lock"))).then((v) => v || null);
}

export function saveLock(config) {
  return run(["settings"], "readwrite", (tx) => {
    if (config) tx.objectStore("settings").put(config, "lock");
    else tx.objectStore("settings").delete("lock");
  });
}

/**
 * The Datafordeler API key for the offentlig vurdering lookup and when it was saved:
 * {key, updatedAt}, key "" when none. It travels in the encrypted sync and backup files.
 */
export function loadDatafordelerKey() {
  return run(["settings"], "readonly", (tx) => asPromise(tx.objectStore("settings").get("datafordelerKey"))).then((v) =>
    typeof v === "string" ? { key: v, updatedAt: "" } : { key: (v && v.key) || "", updatedAt: (v && v.updatedAt) || "" });
}

export function saveDatafordelerKey(key, updatedAt = new Date().toISOString()) {
  return run(["settings"], "readwrite", (tx) => {
    if (key) tx.objectStore("settings").put({ key, updatedAt }, "datafordelerKey");
    else tx.objectStore("settings").delete("datafordelerKey");
  });
}

/** Replace everything (used by backup restore and delete-all). */
export function replaceAll(transactions, settings, comps = []) {
  return run(["transactions", "settings"], "readwrite", (tx) => {
    const store = tx.objectStore("transactions");
    store.clear();
    for (const row of transactions) store.put(row);
    tx.objectStore("settings").put(settings, "app");
    tx.objectStore("settings").put(comps, "comps");
  });
}

/** Ask the browser not to evict the data under storage pressure. */
export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      if (await navigator.storage.persisted()) return true;
      return await navigator.storage.persist();
    }
  } catch {
    // Not supported; data still persists, just without the guarantee.
  }
  return false;
}
