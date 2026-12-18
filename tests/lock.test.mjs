import test from "node:test";
import assert from "node:assert/strict";
import * as lock from "../js/lock.js";

const ORIGIN = "https://example.test";
const enc = (obj) => new TextEncoder().encode(JSON.stringify(obj));
const authData = (flags) => {
  const data = new Uint8Array(37);
  data[32] = flags;
  return data;
};

test("base64url round trip", () => {
  const bytes = Uint8Array.from([0, 251, 255, 62, 63, 1]);
  const text = lock.toBase64Url(bytes);
  assert.ok(!/[+/=]/.test(text));
  assert.deepEqual(lock.fromBase64Url(text), bytes);
});

test("passkey answers are checked for type, challenge, origin and a verified user", () => {
  const challenge = Uint8Array.from([1, 2, 3, 4]);
  const client = { type: "webauthn.get", challenge: lock.toBase64Url(challenge), origin: ORIGIN };
  assert.equal(lock.checkAssertion(enc(client), authData(0x05), challenge, ORIGIN), true);
  assert.equal(lock.checkAssertion(enc(client), authData(0x01), challenge, ORIGIN), false, "user not verified");
  assert.equal(lock.checkAssertion(enc(client), authData(0x04), challenge, ORIGIN), false, "user not present");
  assert.equal(lock.checkAssertion(enc({ ...client, type: "webauthn.create" }), authData(0x05), challenge, ORIGIN), false);
  assert.equal(lock.checkAssertion(enc({ ...client, origin: "https://other.test" }), authData(0x05), challenge, ORIGIN), false);
  assert.equal(lock.checkAssertion(enc(client), authData(0x05), Uint8Array.from([9]), ORIGIN), false, "other challenge");
  assert.equal(lock.checkAssertion(new TextEncoder().encode("not json"), authData(0x05), challenge, ORIGIN), false);
  assert.equal(lock.checkAssertion(enc(client), new Uint8Array(10), challenge, ORIGIN), false, "too short");
});

test("unlock with a passkey uses the saved one and checks the answer", async () => {
  const rawId = Uint8Array.from([7, 7, 7]);
  let asked;
  const credentials = {
    async get(options) {
      asked = options.publicKey;
      const client = { type: "webauthn.get", challenge: lock.toBase64Url(options.publicKey.challenge), origin: ORIGIN };
      return { rawId, response: { clientDataJSON: enc(client), authenticatorData: authData(0x05) } };
    },
  };
  const id = lock.toBase64Url(rawId);
  assert.equal(await lock.unlockWithPasskey(credentials, id, { rpId: "example.test", origin: ORIGIN }), true);
  assert.equal(asked.userVerification, "required");
  assert.deepEqual(asked.allowCredentials[0].id, rawId);
  assert.equal(await lock.unlockWithPasskey(credentials, lock.toBase64Url([1]), { rpId: "example.test", origin: ORIGIN }), false);
});

test("backup PIN is stored hashed and checked", async () => {
  const record = await lock.makePinRecord("482916", 1000);
  assert.ok(!JSON.stringify(record).includes("482916"));
  assert.equal(await lock.checkPin("482916", record), true);
  assert.equal(await lock.checkPin("482917", record), false);
  assert.equal(await lock.checkPin("482916", null), false);
  await assert.rejects(lock.makePinRecord("12345"), /at least 6 digits/);
  await assert.rejects(lock.makePinRecord("abcdef"), /digits/);
});

test("relock after 5 minutes away; wait after 5 wrong PINs", () => {
  assert.equal(lock.shouldRelock(null, 1e9), false);
  assert.equal(lock.shouldRelock(0, 4 * 60000), false);
  assert.equal(lock.shouldRelock(0, 5 * 60000), true);
  assert.equal(lock.pinWaitSeconds(4, 0, 1000), 0);
  assert.equal(lock.pinWaitSeconds(5, 0, 1000), 29);
  assert.equal(lock.pinWaitSeconds(5, 0, 31000), 0);
});
