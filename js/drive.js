// Sync through Google Drive by signing in to Google.
//
// Both apps use the narrow drive.file permission, so they only see files they
// created. They share one "Finance Sync" folder holding two encrypted files: the
// phone writes finance-pocket-sync.json, the desktop finance-desktop-sync.json.
// Nothing here runs unless Google Drive is connected in Settings.

export const SCOPE = "https://www.googleapis.com/auth/drive.file";
export const FOLDER_NAME = "Finance Sync";
export const FOLDER_MIME = "application/vnd.google-apps.folder";
export const PHONE_FILE = "finance-pocket-sync.json";
export const DESKTOP_FILE = "finance-desktop-sync.json";
export const GIS_URL = "https://accounts.google.com/gsi/client";

const API = "https://www.googleapis.com/drive/v3/files";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const FILE_FIELDS = "id,name,md5Checksum,modifiedTime";

/** A Google client ID looks like 1234-abc.apps.googleusercontent.com. */
export function isClientId(value) {
  return /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(String(value || "").trim());
}

export class DriveError extends Error {
  constructor(status, message) {
    super(`Google Drive answered ${status}: ${message}`);
    this.status = status;
  }
}

/** The Drive calls the sync needs. fetchImpl is window.fetch, or a fake in tests. */
export function createDrive(token, fetchImpl = fetch) {
  async function call(url, options = {}) {
    const resp = await fetchImpl(url, {
      ...options,
      headers: { Authorization: `Bearer ${token}`, ...(options.headers || {}) },
    });
    if (!resp.ok) {
      let message = resp.statusText || "error";
      try {
        message = (await resp.json()).error.message;
      } catch {
        /* keep the status text */
      }
      throw new DriveError(resp.status, message);
    }
    return resp;
  }

  const list = async (q) => {
    const params = new URLSearchParams({
      q,
      spaces: "drive",
      fields: `files(${FILE_FIELDS},createdTime)`,
      orderBy: "modifiedTime desc",
      pageSize: "50",
    });
    return (await (await call(`${API}?${params}`)).json()).files || [];
  };

  async function ensureFolder(knownId) {
    if (knownId) {
      try {
        const f = await (await call(`${API}/${knownId}?fields=id,trashed`)).json();
        if (!f.trashed) return knownId;
      } catch (err) {
        if (!(err instanceof DriveError) || err.status !== 404) throw err;
      }
    }
    const folders = await list(`name = '${FOLDER_NAME}' and mimeType = '${FOLDER_MIME}' and trashed = false`);
    if (folders.length) {
      // If both apps ever created one, always use the oldest.
      folders.sort((a, b) => (a.createdTime || "").localeCompare(b.createdTime || "") || a.id.localeCompare(b.id));
      return folders[0].id;
    }
    const resp = await call(`${API}?fields=id`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: FOLDER_NAME, mimeType: FOLDER_MIME }),
    });
    return (await resp.json()).id;
  }

  async function findFile(folderId, name) {
    const files = await list(`name = '${name}' and '${folderId}' in parents and trashed = false`);
    return files[0] || null;
  }

  async function downloadText(fileId) {
    return (await call(`${API}/${fileId}?alt=media`)).text();
  }

  async function uploadText(folderId, name, text, fileId) {
    if (fileId) {
      try {
        const resp = await call(`${UPLOAD}/${fileId}?uploadType=media&fields=${FILE_FIELDS}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: text,
        });
        return resp.json();
      } catch (err) {
        if (!(err instanceof DriveError) || err.status !== 404) throw err;
      }
    }
    const boundary = `finance-sync-${Math.random().toString(36).slice(2)}${Date.now()}`;
    const meta = JSON.stringify({ name, parents: [folderId], mimeType: "application/json" });
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n` +
      `--${boundary}\r\nContent-Type: application/json\r\n\r\n${text}\r\n--${boundary}--\r\n`;
    const resp = await call(`${UPLOAD}?uploadType=multipart&fields=${FILE_FIELDS}`, {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body,
    });
    return resp.json();
  }

  return { ensureFolder, findFile, downloadText, uploadText };
}

/**
 * One sync round. `drive` is from createDrive; `state` holds folderId,
 * phoneFileId and lastImportedMd5 from the previous round (it is not changed).
 * importText(text) imports the desktop's file and returns a summary; it runs only
 * when that file changed. makeText() returns the phone's encrypted file, made
 * after the import so it includes what came from the desktop.
 * Resolves to { state, imported } with the state to save.
 */
export async function syncRound(drive, state, { importText, makeText }) {
  const next = { ...state };
  next.folderId = await drive.ensureFolder(state.folderId);
  let imported = null;
  const desktop = await drive.findFile(next.folderId, DESKTOP_FILE);
  if (desktop && desktop.md5Checksum !== state.lastImportedMd5) {
    imported = await importText(await drive.downloadText(desktop.id));
    next.lastImportedMd5 = desktop.md5Checksum;
    next.lastImportedAt = new Date().toISOString();
  }
  let fileId = state.phoneFileId;
  if (!fileId) fileId = (await drive.findFile(next.folderId, PHONE_FILE))?.id;
  const meta = await drive.uploadText(next.folderId, PHONE_FILE, await makeText(), fileId);
  next.phoneFileId = meta.id;
  next.lastUploadedAt = new Date().toISOString();
  return { state: next, imported };
}

// ---------- Google sign-in (Google Identity Services, loaded only when connected) ----------

let gisPromise = null;

/** Load Google's sign-in script once. */
export function loadGoogleSignIn(doc = document) {
  if (globalThis.google?.accounts?.oauth2) return Promise.resolve();
  if (!gisPromise) {
    gisPromise = new Promise((resolve, reject) => {
      const s = doc.createElement("script");
      s.src = GIS_URL;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        gisPromise = null;
        reject(new Error("could not reach Google's sign-in"));
      };
      doc.head.append(s);
    });
  }
  return gisPromise;
}

let cachedToken = null; // { value, expires } in memory only

/** An access token for Drive, from memory or from Google's sign-in popup. */
export function getToken(clientId) {
  if (cachedToken && cachedToken.expires > Date.now() + 60_000) return Promise.resolve(cachedToken.value);
  return new Promise((resolve, reject) => {
    const client = globalThis.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: (resp) => {
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error_description || resp.error || "sign-in was not completed"));
          return;
        }
        cachedToken = { value: resp.access_token, expires: Date.now() + Number(resp.expires_in || 3600) * 1000 };
        resolve(resp.access_token);
      },
      error_callback: (err) => reject(new Error(err?.type === "popup_closed" ? "sign-in was closed" : (err?.message || "sign-in failed"))),
    });
    client.requestAccessToken({ prompt: "" });
  });
}

export function forgetToken() {
  const token = cachedToken?.value;
  cachedToken = null;
  if (token && globalThis.google?.accounts?.oauth2) globalThis.google.accounts.oauth2.revoke(token, () => {});
}
