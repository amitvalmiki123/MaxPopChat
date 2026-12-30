// End-to-end encryption helpers (Web Crypto API).
//
// Model (v1):
// - Each user has one ECDH P-256 identity keypair per user-id on this device.
// - The private key stays on-device (IndexedDB CryptoKey, with a localStorage
//   JWK fallback for environments where IndexedDB is unavailable). It is
//   NEVER sent to the server.
// - The public key (JWK) is published to the server so peers can wrap keys.
// - Every message payload {kind,text,media,duration,quote,forwarded} is
//   encrypted with a fresh random AES-GCM key; that key is wrapped
//   (AES-GCM) for every chat member using a key derived via ECDH+HKDF from
//   the sender's private key and the member's public key.
// - The server only stores the resulting ciphertext blob in `text`, plus
//   non-content metadata (type/duration/timestamps).
//
// Limitation (v1): a message can only be decrypted on a device that holds
// the private key it was wrapped for (e.g. the device used when it arrived).

const IDB_NAME = 'maxpopchat-keys';
const IDB_STORE = 'identity';
const HKDF_INFO = new TextEncoder().encode('maxpopchat-e2ee-v1');
const E2EE_MARKER = 'MPC_E2EE_V1';

function b64encode(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function b64decode(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function isE2eeText(text) {
  return typeof text === 'string' && text.includes(`"${E2EE_MARKER}"`);
}

// ---------- Identity storage ----------

function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(IDB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function idbSet(key, value) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function lsKey(userId) {
  return `mpc_id_priv_${userId}`;
}

// Returns { privateKey, publicKeyJwk } for this user on this device,
// generating and persisting a fresh keypair on first use.
export async function ensureIdentity(userId) {
  if (!userId) return null;
  const storeKey = `user:${userId}`;

  // 1) IndexedDB (preferred — CryptoKey objects stored non-exported in practice)
  try {
    const stored = await idbGet(storeKey);
    if (stored?.privateKey && stored?.publicKeyJwk) return stored;
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits']
    );
    const publicKeyJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const value = { privateKey: pair.privateKey, publicKeyJwk };
    await idbSet(storeKey, value);
    return value;
  } catch {
    // 2) localStorage JWK fallback (e.g. sandboxed iframes blocking IDB)
    try {
      const raw = localStorage.getItem(lsKey(userId));
      if (raw) {
        const jwk = JSON.parse(raw);
        const privateKey = await crypto.subtle.importKey(
          'jwk',
          jwk.privateKey,
          { name: 'ECDH', namedCurve: 'P-256' },
          true,
          ['deriveBits']
        );
        return { privateKey, publicKeyJwk: jwk.publicKey };
      }
      const pair = await crypto.subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        true,
        ['deriveBits']
      );
      const publicKeyJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
      const privateKeyJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
      localStorage.setItem(lsKey(userId), JSON.stringify({ privateKey: privateKeyJwk, publicKey: publicKeyJwk }));
      return { privateKey: pair.privateKey, publicKeyJwk };
    } catch {
      return null;
    }
  }
}

async function deriveWrapKey(privateKey, publicKeyJwk) {
  const publicKey = await crypto.subtle.importKey(
    'jwk',
    publicKeyJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: publicKey },
    privateKey,
    256
  );
  const hkdfKey = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: HKDF_INFO },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

// Encrypt payload for the given recipients. Returns a JSON string blob, or
// null when E2EE is not possible (any recipient has no public key yet, or
// Web Crypto is unavailable) — callers then fall back to plaintext.
export async function encryptPayload(payload, senderIdentity, recipients) {
  try {
    if (!senderIdentity?.privateKey || !Array.isArray(recipients) || recipients.length === 0) return null;
    if (recipients.some((r) => !r.public_key)) return null;

    const aesKey = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      true,
      ['encrypt', 'decrypt']
    );
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(JSON.stringify(payload));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, encoded);
    const rawKey = await crypto.subtle.exportKey('raw', aesKey);

    const keys = [];
    for (const recipient of recipients) {
      const pubJwk = JSON.parse(recipient.public_key);
      const wrapKey = await deriveWrapKey(senderIdentity.privateKey, pubJwk);
      const wiv = crypto.getRandomValues(new Uint8Array(12));
      const wrapped = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: wiv }, wrapKey, rawKey);
      keys.push({ u: recipient.id, iv: b64encode(wiv), ct: b64encode(new Uint8Array(wrapped)) });
    }

    return JSON.stringify({
      m: E2EE_MARKER,
      iv: b64encode(iv),
      ct: b64encode(new Uint8Array(ct)),
      keys,
    });
  } catch {
    return null;
  }
}

// Decrypt a blob produced by encryptPayload. ECDH is symmetric, so deriving
// with (myPrivateKey, senderPublicKey) reproduces the sender-side wrap key.
// `identity.myUserId` (attached by the app) selects my wrapped entry.
export async function decryptPayloadForSender(blobText, identity, senderPublicKeyJwk) {
  const blob = JSON.parse(blobText);
  const myUserId = identity?.myUserId;
  const entry = (blob.keys || []).find((k) => k.u === myUserId);
  if (!entry || !identity?.privateKey || !senderPublicKeyJwk) {
    throw new Error('Cannot decrypt for this device');
  }
  const wrapKey = await deriveWrapKey(identity.privateKey, senderPublicKeyJwk);
  const rawKey = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b64decode(entry.iv) },
    wrapKey,
    b64decode(entry.ct)
  );
  const aesKey = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['decrypt']);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b64decode(blob.iv) },
    aesKey,
    b64decode(blob.ct)
  );
  return JSON.parse(new TextDecoder().decode(plain));
}
