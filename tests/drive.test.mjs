// Google Drive sync against an in-memory fake of the Drive API (no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createDrive, syncRound, isClientId, DriveError, PHONE_FILE, DESKTOP_FILE, FOLDER_MIME } from "../js/drive.js";

function fakeDrive() {
  const files = new Map();
  let n = 0;
  const calls = [];
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const meta = (f) => ({ id: f.id, name: f.name, md5Checksum: f.md5, modifiedTime: f.modified, createdTime: f.created });
  const store = (id, name, parents, mimeType, content) => {
    const f = files.get(id) || { id, created: `2026-12-10T10:00:${String(files.size).padStart(2, "0")}Z` };
    Object.assign(f, { name, parents, mimeType, content, trashed: false,
      md5: createHash("md5").update(content).digest("hex"), modified: `2026-12-10T11:${String(calls.length).padStart(2, "0")}:00Z` });
    files.set(id, f);
    return f;
  };
  async function fetchImpl(url, opts = {}) {
    const u = new URL(url);
    const method = opts.method || "GET";
    calls.push(`${method} ${u.pathname}`);
    assert.equal(opts.headers.Authorization, "Bearer tok");
    if (u.pathname === "/drive/v3/files" && method === "GET") {
      const q = u.searchParams.get("q");
      const name = q.match(/name = '([^']+)'/)[1];
      const parent = q.match(/'([^']+)' in parents/);
      const hits = [...files.values()].filter((f) => f.name === name && !f.trashed
        && (!parent || f.parents.includes(parent[1])) && (!q.includes("mimeType =") || f.mimeType === FOLDER_MIME));
      hits.sort((a, b) => b.modified.localeCompare(a.modified));
      return json(200, { files: hits.map(meta) });
    }
    if (u.pathname === "/drive/v3/files" && method === "POST") {
      const body = JSON.parse(opts.body);
      return json(200, { id: store(`id${++n}`, body.name, [], body.mimeType, "").id });
    }
    const id = u.pathname.split("/").pop();
    if (u.pathname.startsWith("/drive/v3/files/")) {
      const f = files.get(id);
      if (!f) return json(404, { error: { message: "File not found" } });
      if (u.searchParams.get("alt") === "media") return new Response(f.content);
      return json(200, { id: f.id, trashed: f.trashed });
    }
    if (u.pathname === "/upload/drive/v3/files" && method === "POST") {
      const boundary = opts.headers["Content-Type"].split("boundary=")[1];
      const parts = opts.body.split(`--${boundary}`);
      const m = JSON.parse(parts[1].split("\r\n\r\n")[1]);
      const content = parts[2].split("\r\n\r\n")[1].slice(0, -2);
      return json(200, meta(store(`id${++n}`, m.name, m.parents, m.mimeType, content)));
    }
    if (u.pathname.startsWith("/upload/drive/v3/files/") && method === "PATCH") {
      const f = files.get(id);
      if (!f) return json(404, { error: { message: "File not found" } });
      return json(200, meta(store(id, f.name, f.parents, f.mimeType, opts.body)));
    }
    throw new Error(`unexpected ${method} ${url}`);
  }
  return { files, calls, fetchImpl };
}

test("a round imports the desktop's file only when it changed, and updates the phone's file in place", async () => {
  const fake = fakeDrive();
  const d = createDrive("tok", fake.fetchImpl);
  const imports = [];
  const hooks = (text) => ({ importText: async (t) => (imports.push(t), "summary"), makeText: async () => text });

  // First round: no desktop file yet; the folder and the phone's file are created.
  let r = await syncRound(d, {}, hooks("phone-1"));
  assert.equal(r.imported, null);
  const folder = r.state.folderId;
  const phone = [...fake.files.values()].filter((f) => f.name === PHONE_FILE);
  assert.equal(phone.length, 1);
  assert.deepEqual(phone[0].parents, [folder]);

  // The desktop uploads into the same folder.
  const desk = await d.uploadText(folder, DESKTOP_FILE, "desktop-1");
  r = await syncRound(d, r.state, hooks("phone-2"));
  assert.equal(r.imported, "summary");
  assert.deepEqual(imports, ["desktop-1"]);
  assert.equal(r.state.lastImportedMd5, desk.md5Checksum);

  // Same desktop file: not imported again. Phone file is still a single file.
  r = await syncRound(d, r.state, hooks("phone-3"));
  assert.equal(r.imported, null);
  const phoneNow = [...fake.files.values()].filter((f) => f.name === PHONE_FILE);
  assert.equal(phoneNow.length, 1);
  assert.equal(phoneNow[0].content, "phone-3");
  assert.equal(r.state.folderId, folder);

  // A changed desktop file is imported once more.
  await d.uploadText(folder, DESKTOP_FILE, "desktop-2", desk.id);
  r = await syncRound(d, r.state, hooks("phone-4"));
  assert.deepEqual(imports, ["desktop-1", "desktop-2"]);
});

test("a failed import leaves the saved state alone and uploads nothing", async () => {
  const fake = fakeDrive();
  const d = createDrive("tok", fake.fetchImpl);
  const folder = await d.ensureFolder();
  await d.uploadText(folder, DESKTOP_FILE, "desktop");
  await assert.rejects(
    syncRound(d, { folderId: folder }, { importText: async () => { throw new Error("Wrong password"); }, makeText: async () => "x" }),
    /Wrong password/,
  );
  assert.equal([...fake.files.values()].filter((f) => f.name === PHONE_FILE).length, 0);
});

test("a deleted phone file or trashed folder is recreated", async () => {
  const fake = fakeDrive();
  const d = createDrive("tok", fake.fetchImpl);
  let r = await syncRound(d, {}, { importText: async () => "", makeText: async () => "a" });
  fake.files.delete(r.state.phoneFileId);
  r = await syncRound(d, r.state, { importText: async () => "", makeText: async () => "b" });
  assert.equal(fake.files.get(r.state.phoneFileId).content, "b");
  const oldFolder = r.state.folderId;
  fake.files.get(oldFolder).trashed = true;
  r = await syncRound(d, r.state, { importText: async () => "", makeText: async () => "c" });
  assert.notEqual(r.state.folderId, oldFolder);
});

test("errors carry the status, and client IDs are recognised", async () => {
  const d = createDrive("tok", async () => new Response(JSON.stringify({ error: { message: "Access not configured" } }), { status: 403 }));
  await assert.rejects(d.ensureFolder(), (err) => err instanceof DriveError && err.status === 403 && /Access not configured/.test(err.message));
  assert.ok(isClientId("1234567-abcdef123.apps.googleusercontent.com"));
  assert.ok(!isClientId("https://drive.google.com/drive/folders/abc"));
  assert.ok(!isClientId(""));
});
