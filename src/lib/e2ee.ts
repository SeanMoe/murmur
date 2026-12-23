// End-to-End Encryption (E2EE) primitives using the built-in Web Crypto API.
// - Per-user identity keypair: ECDH P-256 (public key on profiles/{uid}, private key in IndexedDB)
// - PIN-encrypted backup: PBKDF2-SHA256 (600,000 iterations) + AES-256-GCM stored in users_private/{uid}
// - Per-group/DM symmetric key: AES-256-GCM (256-bit), wrapped per member via Ephemeral-Static ECDH + HKDF-SHA256
// - Messages & sidebar previews: AES-256-GCM with fresh 12-byte IVs and context-bound AAD

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

export const E2EE_MESSAGE_PREFIX = 'e2ee:v1:';
export const E2EE_WRAPPED_KEY_PREFIX = 'e2ee-gk:v1:';

const PBKDF2_ITERATIONS = 600_000;
const IDB_NAME = 'murmur_e2ee_v1';
const IDB_STORE = 'identity_keys';
const HKDF_SALT = TEXT_ENCODER.encode('murmur-e2ee-v1');

export interface IdentityKeyRecord {
  uid: string;
  publicKeySpkiB64: string;
  publicKeyFingerprint: string;
  privateKey: CryptoKey;
}

export interface PinBackupPayload {
  v: 1;
  alg: 'PBKDF2-SHA256-AES256GCM';
  iter: number;
  salt: string;
  iv: string;
  ct: string;
  pub: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function isEncryptedText(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(E2EE_MESSAGE_PREFIX);
}

export function validatePinFormat(pin: string): string | null {
  const trimmed = pin.trim();
  if (!/^\d{6,12}$/.test(trimmed)) {
    return 'PIN must be 6 to 12 digits (numbers only).';
  }
  return null;
}

export async function computePublicKeyFingerprint(publicKeySpkiB64: string): Promise<string> {
  const bytes = base64ToBytes(publicKeySpkiB64);
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return bytesToHex(new Uint8Array(digest).subarray(0, 8));
}

export function extractWrappedKeyFingerprint(wrappedKey: string | null | undefined): string | null {
  if (!wrappedKey || !wrappedKey.startsWith(E2EE_WRAPPED_KEY_PREFIX)) return null;
  const parts = wrappedKey.slice(E2EE_WRAPPED_KEY_PREFIX.length).split(':');
  if (parts.length !== 4) return null;
  return parts[0] || null;
}

export async function generateIdentityKeyPair(uid: string): Promise<IdentityKeyRecord> {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', keyPair.publicKey));
  const publicKeySpkiB64 = bytesToBase64(spki);
  const publicKeyFingerprint = await computePublicKeyFingerprint(publicKeySpkiB64);
  return {
    uid,
    publicKeySpkiB64,
    publicKeyFingerprint,
    privateKey: keyPair.privateKey,
  };
}

async function derivePinWrappingKey(
  pin: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(pin.trim()),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptIdentityBackupWithPin(
  identity: IdentityKeyRecord,
  pin: string,
): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrappingKey = await derivePinWrappingKey(pin, salt, PBKDF2_ITERATIONS);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', identity.privateKey));
  const aad = TEXT_ENCODER.encode(`murmur-pin-backup-v1:${identity.uid}`);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource },
      wrappingKey,
      pkcs8 as BufferSource,
    ),
  );
  const payload: PinBackupPayload = {
    v: 1,
    alg: 'PBKDF2-SHA256-AES256GCM',
    iter: PBKDF2_ITERATIONS,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ct: bytesToBase64(ciphertext),
    pub: identity.publicKeySpkiB64,
  };
  return JSON.stringify(payload);
}

export async function decryptIdentityBackupWithPin(
  backupJson: string,
  uid: string,
  pin: string,
): Promise<IdentityKeyRecord> {
  let payload: PinBackupPayload;
  try {
    payload = JSON.parse(backupJson) as PinBackupPayload;
  } catch {
    throw new Error('Encrypted key backup is corrupted.');
  }
  if (
    !payload ||
    payload.v !== 1 ||
    typeof payload.salt !== 'string' ||
    typeof payload.iv !== 'string' ||
    typeof payload.ct !== 'string' ||
    typeof payload.pub !== 'string'
  ) {
    throw new Error('Unsupported key backup format.');
  }
  const iterations =
    typeof payload.iter === 'number' && payload.iter >= 100_000 && payload.iter <= 2_000_000
      ? payload.iter
      : PBKDF2_ITERATIONS;

  const salt = base64ToBytes(payload.salt);
  const iv = base64ToBytes(payload.iv);
  const ciphertext = base64ToBytes(payload.ct);
  const wrappingKey = await derivePinWrappingKey(pin, salt, iterations);
  const aad = TEXT_ENCODER.encode(`murmur-pin-backup-v1:${uid}`);

  let pkcs8Buf: ArrayBuffer;
  try {
    pkcs8Buf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource },
      wrappingKey,
      ciphertext as BufferSource,
    );
  } catch {
    throw new Error('Incorrect PIN. Please try again.');
  }

  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    pkcs8Buf,
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  );
  const publicKeyFingerprint = await computePublicKeyFingerprint(payload.pub);
  return {
    uid,
    publicKeySpkiB64: payload.pub,
    publicKeyFingerprint,
    privateKey,
  };
}

// ---- Per-group / per-DM AES-256-GCM key generation and ECIES wrapping ----

export async function generateGroupKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
}

async function deriveEciesWrappingKey(
  privateKey: CryptoKey,
  peerPublicKey: CryptoKey,
  groupId: string,
  recipientUid: string,
): Promise<CryptoKey> {
  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: peerPublicKey },
    privateKey,
    256,
  );
  const hkdfKey = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  const info = TEXT_ENCODER.encode(`murmur-gk-v1:${groupId}:${recipientUid}`);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: HKDF_SALT as BufferSource,
      info: info as BufferSource,
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function wrapGroupKeyForMember(
  groupKey: CryptoKey,
  recipientPublicKeySpkiB64: string,
  groupId: string,
  recipientUid: string,
): Promise<string> {
  const recipientPubBytes = base64ToBytes(recipientPublicKeySpkiB64);
  const recipientPubKey = await crypto.subtle.importKey(
    'spki',
    recipientPubBytes as BufferSource,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const recipientFp = await computePublicKeyFingerprint(recipientPublicKeySpkiB64);

  const ephemeral = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  );
  const epkSpki = new Uint8Array(await crypto.subtle.exportKey('spki', ephemeral.publicKey));
  const wrappingKey = await deriveEciesWrappingKey(
    ephemeral.privateKey,
    recipientPubKey,
    groupId,
    recipientUid,
  );

  const rawGroupKey = new Uint8Array(await crypto.subtle.exportKey('raw', groupKey));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = TEXT_ENCODER.encode(`murmur-gk-v1:${groupId}:${recipientUid}`);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource },
      wrappingKey,
      rawGroupKey as BufferSource,
    ),
  );

  return `${E2EE_WRAPPED_KEY_PREFIX}${recipientFp}:${bytesToBase64(epkSpki)}:${bytesToBase64(iv)}:${bytesToBase64(ct)}`;
}

export async function unwrapGroupKey(
  wrappedEnvelope: string,
  myPrivateKey: CryptoKey,
  groupId: string,
  myUid: string,
): Promise<CryptoKey> {
  if (!wrappedEnvelope.startsWith(E2EE_WRAPPED_KEY_PREFIX)) {
    throw new Error('Invalid wrapped group key format.');
  }
  const parts = wrappedEnvelope.slice(E2EE_WRAPPED_KEY_PREFIX.length).split(':');
  if (parts.length !== 4) {
    throw new Error('Malformed wrapped group key.');
  }
  const [, epkB64, ivB64, ctB64] = parts;
  const epkBytes = base64ToBytes(epkB64);
  const ephemeralPublicKey = await crypto.subtle.importKey(
    'spki',
    epkBytes as BufferSource,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );

  const wrappingKey = await deriveEciesWrappingKey(
    myPrivateKey,
    ephemeralPublicKey,
    groupId,
    myUid,
  );
  const iv = base64ToBytes(ivB64);
  const ct = base64ToBytes(ctB64);
  const aad = TEXT_ENCODER.encode(`murmur-gk-v1:${groupId}:${myUid}`);
  const rawGroupKey = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource },
    wrappingKey,
    ct as BufferSource,
  );

  return crypto.subtle.importKey(
    'raw',
    rawGroupKey,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
}

// ---- Message body & sidebar preview encryption ----

async function encryptWithAad(
  plaintext: string,
  groupKey: CryptoKey,
  aadLabel: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = TEXT_ENCODER.encode(plaintext);
  const aad = TEXT_ENCODER.encode(aadLabel);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource },
      groupKey,
      data as BufferSource,
    ),
  );
  return `${E2EE_MESSAGE_PREFIX}${bytesToBase64(iv)}:${bytesToBase64(ct)}`;
}

async function decryptWithAad(
  encoded: string,
  groupKey: CryptoKey,
  aadLabel: string,
): Promise<string> {
  if (!isEncryptedText(encoded)) return encoded;
  const rest = encoded.slice(E2EE_MESSAGE_PREFIX.length);
  const sepIdx = rest.indexOf(':');
  if (sepIdx <= 0) throw new Error('Malformed encrypted message.');
  const iv = base64ToBytes(rest.slice(0, sepIdx));
  const ct = base64ToBytes(rest.slice(sepIdx + 1));
  const aad = TEXT_ENCODER.encode(aadLabel);
  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource },
    groupKey,
    ct as BufferSource,
  );
  return TEXT_DECODER.decode(plainBuf);
}

export async function encryptMessageBody(
  plaintext: string,
  groupKey: CryptoKey,
  groupId: string,
  messageId: string,
): Promise<string> {
  return encryptWithAad(plaintext, groupKey, `msg:${groupId}:${messageId}`);
}

export async function decryptMessageBody(
  encoded: string,
  groupKey: CryptoKey,
  groupId: string,
  messageId: string,
): Promise<string> {
  return decryptWithAad(encoded, groupKey, `msg:${groupId}:${messageId}`);
}

export async function encryptPreviewText(
  plaintext: string,
  groupKey: CryptoKey,
  groupId: string,
): Promise<string> {
  return encryptWithAad(plaintext.slice(0, 90), groupKey, `preview:${groupId}`);
}

export async function decryptPreviewText(
  encoded: string,
  groupKey: CryptoKey,
  groupId: string,
): Promise<string> {
  return decryptWithAad(encoded, groupKey, `preview:${groupId}`);
}

// ---- Local IndexedDB storage for unlocked identity keys ----

function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'uid' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open E2EE key database'));
  });
}

export async function loadLocalIdentityKey(uid: string): Promise<IdentityKeyRecord | null> {
  try {
    const db = await openKeyDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(uid);
      req.onsuccess = () => {
        const result = req.result as IdentityKeyRecord | undefined;
        db.close();
        if (
          result &&
          result.uid === uid &&
          result.privateKey &&
          typeof result.publicKeySpkiB64 === 'string' &&
          typeof result.publicKeyFingerprint === 'string'
        ) {
          resolve(result);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    });
  } catch {
    return null;
  }
}

export async function saveLocalIdentityKey(record: IdentityKeyRecord): Promise<void> {
  try {
    const db = await openKeyDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.put(record);
      req.onsuccess = () => {
        db.close();
        resolve();
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    });
  } catch {
    // Non-fatal: key stays in memory for this session
  }
}

export async function clearLocalIdentityKey(uid: string): Promise<void> {
  try {
    const db = await openKeyDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.delete(uid);
      req.onsuccess = () => {
        db.close();
        resolve();
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    });
  } catch {
    // Ignore cleanup errors
  }
}
