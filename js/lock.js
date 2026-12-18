// App lock: Face ID / fingerprint (a passkey on this phone) or a backup PIN
// before the app shows anything. It is a lock on opening the app, not
// encryption: the data stored on the phone is unchanged.
//
// The passkey never leaves the phone and nothing is sent anywhere. Unlocking
// asks the phone to confirm the person (userVerification "required") and checks
// the answer belongs to this app, this request and a verified user.
// The backup PIN is kept only as a PBKDF2-SHA256 hash with a random salt.

export const MIN_PIN_LENGTH = 6;
export const PIN_ITERATIONS = 210000;
export const RELOCK_MINUTES = 5;
export const MAX_PIN_TRIES = 5;
export const PIN_WAIT_SECONDS = 30;

const subtle = () => globalThis.crypto.subtle;

export function toBase64Url(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text = "";
  for (const b of view) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(text) {
  const plain = String(text).replace(/-/g, "+").replace(/_/g, "/");
  const padded = plain + "=".repeat((4 - (plain.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

export const randomBytes = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

/** Whether this browser can make a passkey with the phone's own Face ID / fingerprint / screen lock. */
export async function passkeyAvailable(win = globalThis) {
  const P = win.PublicKeyCredential;
  if (!P || typeof P.isUserVerifyingPlatformAuthenticatorAvailable !== "function") return false;
  try {
    return await P.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

/**
 * True when a passkey answer is for this app's unlock request: a "get" for this
 * challenge from this origin, with the user verified (UV flag, bit 2 of the flags).
 */
export function checkAssertion(clientDataJSON, authenticatorData, challenge, origin) {
  let client;
  try {
    client = JSON.parse(new TextDecoder().decode(clientDataJSON));
  } catch {
    return false;
  }
  if (client.type !== "webauthn.get" || client.origin !== origin) return false;
  if (client.challenge !== toBase64Url(challenge)) return false;
  const data = new Uint8Array(authenticatorData);
  if (data.length < 37) return false;
  const flags = data[32];
  return (flags & 0x01) !== 0 && (flags & 0x04) !== 0; // user present and user verified
}

/** Make the passkey; returns its id (base64url). */
export async function createPasskey(credentials, { rpId, rpName = "Finance Pocket" } = {}) {
  const created = await credentials.create({
    publicKey: {
      rp: { id: rpId, name: rpName },
      user: { id: randomBytes(16), name: "Finance Pocket", displayName: "Finance Pocket app lock" },
      challenge: randomBytes(32),
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "discouraged" },
      timeout: 60000,
      attestation: "none",
    },
  });
  if (!created) throw new Error("No passkey was made.");
  return toBase64Url(created.rawId);
}

/** Ask for Face ID / fingerprint with the saved passkey; true when it checks out. */
export async function unlockWithPasskey(credentials, credentialId, { rpId, origin }) {
  const challenge = randomBytes(32);
  const got = await credentials.get({
    publicKey: {
      rpId,
      challenge,
      allowCredentials: [{ type: "public-key", id: fromBase64Url(credentialId) }],
      userVerification: "required",
      timeout: 60000,
    },
  });
  if (!got || toBase64Url(got.rawId) !== credentialId) return false;
  return checkAssertion(got.response.clientDataJSON, got.response.authenticatorData, challenge, origin);
}

async function pinHash(pin, salt, iterations) {
  const material = await subtle().importKey("raw", new TextEncoder().encode(String(pin)), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await subtle().deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, material, 256));
}

/** The stored form of a backup PIN: { salt, hash, iterations }. */
export async function makePinRecord(pin, iterations = PIN_ITERATIONS) {
  if (!/^\d+$/.test(String(pin)) || String(pin).length < MIN_PIN_LENGTH) {
    throw new Error(`Use a PIN of at least ${MIN_PIN_LENGTH} digits.`);
  }
  const salt = randomBytes(16);
  return { salt: toBase64Url(salt), hash: toBase64Url(await pinHash(pin, salt, iterations)), iterations };
}

export async function checkPin(pin, record) {
  if (!record?.salt || !record?.hash) return false;
  const got = await pinHash(pin, fromBase64Url(record.salt), record.iterations || PIN_ITERATIONS);
  const want = fromBase64Url(record.hash);
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got[i] ^ want[i];
  return diff === 0;
}

/** Lock again when the app comes back after being away this long. */
export const shouldRelock = (hiddenAt, now, minutes = RELOCK_MINUTES) =>
  typeof hiddenAt === "number" && now - hiddenAt >= minutes * 60000;

/** Seconds to wait before the next PIN try, after too many wrong ones. */
export function pinWaitSeconds(failures, lastFailureAt, now) {
  if (failures < MAX_PIN_TRIES) return 0;
  return Math.max(0, Math.ceil((lastFailureAt + PIN_WAIT_SECONDS * 1000 - now) / 1000));
}
