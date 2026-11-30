/**
 * Authenticated encryption for provider / MCP credentials (SPEC §18.1 "Secrets").
 *
 * AES-256-GCM, random 96-bit nonce per record, 128-bit tag, key id carried in a versioned envelope so keys can be
 * rotated. The envelope header (version + key id) and caller-supplied AAD (e.g. table + row id) are both
 * authenticated, so a ciphertext cannot be moved between rows or re-labelled with another key id.
 *
 * Envelope format: `v1:<keyId>:<nonceB64>:<ciphertextB64>:<tagB64>` (standard base64).
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 'v1';
const ALGORITHM = 'aes-256-gcm';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const KEY_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export type SecretBoxErrorCode = 'invalid_key' | 'invalid_envelope' | 'unknown_key_id' | 'decrypt_failed';

/** Error with a safe message: never contains key material, plaintext or the envelope. */
export class SecretBoxError extends Error {
  override readonly name = 'SecretBoxError';
  constructor(
    readonly code: SecretBoxErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface SecretBoxOptions {
  /** Map of key id -> base64-encoded 32-byte key. Include previous keys to keep decrypting old envelopes. */
  keys: Record<string, string>;
  /** Key id used for new encryptions and rotation target. */
  activeKeyId: string;
}

export interface SecretBox {
  readonly activeKeyId: string;
  encrypt(plaintext: string, aad?: string): string;
  decrypt(envelope: string, aad?: string): string;
  /** Re-encrypts an envelope under the active key (fresh nonce). AAD must match the original. */
  rotate(envelope: string, aad?: string): string;
  /** True when the envelope was sealed with a key other than the active one. */
  needsRotation(envelope: string): boolean;
}

export interface ParsedEnvelope {
  version: 'v1';
  keyId: string;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
  tag: Uint8Array;
}

function decodeB64(value: string): Buffer | null {
  if (!B64_RE.test(value) || value.length % 4 !== 0) return null;
  return Buffer.from(value, 'base64');
}

/** Decodes a base64 (or base64url) key and requires exactly 32 bytes. */
export function decodeKey(base64Key: string, label = 'encryption key'): Buffer {
  const trimmed = (base64Key ?? '').trim();
  const normalized = trimmed.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const buf = decodeB64(padded);
  if (!buf || trimmed.length === 0) {
    throw new SecretBoxError('invalid_key', `The ${label} is not valid base64.`);
  }
  if (buf.length !== KEY_BYTES) {
    throw new SecretBoxError(
      'invalid_key',
      `The ${label} must decode to exactly 32 bytes (got ${buf.length}).`,
    );
  }
  return buf;
}

export function parseEnvelope(envelope: string): ParsedEnvelope {
  if (typeof envelope !== 'string')
    throw new SecretBoxError('invalid_envelope', 'Malformed secret envelope.');
  const parts = envelope.split(':');
  if (parts.length !== 5 || parts[0] !== VERSION) {
    throw new SecretBoxError('invalid_envelope', 'Malformed or unsupported secret envelope.');
  }
  const [, keyId, n, c, t] = parts as [string, string, string, string, string];
  if (!KEY_ID_RE.test(keyId))
    throw new SecretBoxError('invalid_envelope', 'Malformed secret envelope key id.');
  const nonce = decodeB64(n);
  const ciphertext = decodeB64(c);
  const tag = decodeB64(t);
  if (!nonce || !ciphertext || !tag || nonce.length !== NONCE_BYTES || tag.length !== TAG_BYTES) {
    throw new SecretBoxError('invalid_envelope', 'Malformed secret envelope.');
  }
  return { version: VERSION, keyId, nonce, ciphertext, tag };
}

function headerAad(keyId: string, aad: string | undefined): Buffer {
  // Length-prefix the caller AAD so "a" + "" can never collide with "" + "a"; distinguish absent vs empty.
  const caller = aad === undefined ? '-' : `+${Buffer.byteLength(aad, 'utf8')}:${aad}`;
  return Buffer.from(`${VERSION}:${keyId}:${caller}`, 'utf8');
}

export function createSecretBox(options: SecretBoxOptions): SecretBox {
  const keyMap = new Map<string, Buffer>();
  for (const [id, b64] of Object.entries(options.keys ?? {})) {
    if (!KEY_ID_RE.test(id)) {
      throw new SecretBoxError('invalid_key', 'Key id must be 1-64 characters of [A-Za-z0-9_-].');
    }
    keyMap.set(id, decodeKey(b64, `encryption key "${id}"`));
  }
  const activeKeyId = options.activeKeyId;
  if (!keyMap.has(activeKeyId)) {
    throw new SecretBoxError('invalid_key', 'The active key id is not present in the configured keys.');
  }

  const encryptWith = (keyId: string, plaintext: string, aad?: string): string => {
    const key = keyMap.get(keyId)!;
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
    cipher.setAAD(headerAad(keyId, aad));
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [VERSION, keyId, nonce.toString('base64'), ct.toString('base64'), tag.toString('base64')].join(
      ':',
    );
  };

  const decrypt = (envelope: string, aad?: string): string => {
    const env = parseEnvelope(envelope);
    const key = keyMap.get(env.keyId);
    if (!key) throw new SecretBoxError('unknown_key_id', 'Unknown key id for secret envelope.');
    try {
      const decipher = createDecipheriv(ALGORITHM, key, env.nonce, { authTagLength: TAG_BYTES });
      decipher.setAAD(headerAad(env.keyId, aad));
      decipher.setAuthTag(env.tag);
      return Buffer.concat([decipher.update(env.ciphertext), decipher.final()]).toString('utf8');
    } catch {
      throw new SecretBoxError(
        'decrypt_failed',
        'Secret could not be decrypted (tampered data, wrong key or AAD).',
      );
    }
  };

  const box: SecretBox = {
    activeKeyId,
    encrypt: (plaintext, aad) => {
      if (typeof plaintext !== 'string') throw new TypeError('plaintext must be a string');
      return encryptWith(activeKeyId, plaintext, aad);
    },
    decrypt,
    rotate: (envelope, aad) => encryptWith(activeKeyId, decrypt(envelope, aad), aad),
    needsRotation: (envelope) => parseEnvelope(envelope).keyId !== activeKeyId,
  };
  // Keep key material out of enumerable state / JSON.
  return Object.freeze(box);
}

const PLACEHOLDERS = new Set(['', 'change-me', 'changeme', 'replace-me']);

/**
 * Builds a SecretBox from environment variables:
 * - ENCRYPTION_KEY (required, base64 32 bytes)
 * - ENCRYPTION_KEY_ID (default "k1")
 * - ENCRYPTION_KEYS_PREVIOUS (optional, "id:base64key,id:base64key") for decrypting/rotating old envelopes
 */
export function secretBoxFromEnv(env: Record<string, string | undefined> = process.env): SecretBox {
  const raw = (env.ENCRYPTION_KEY ?? '').trim();
  if (PLACEHOLDERS.has(raw.toLowerCase())) {
    throw new SecretBoxError(
      'invalid_key',
      "ENCRYPTION_KEY is not set. Generate one with: node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\"",
    );
  }
  const activeKeyId = (env.ENCRYPTION_KEY_ID ?? '').trim() || 'k1';
  const keys: Record<string, string> = {};
  const previous = (env.ENCRYPTION_KEYS_PREVIOUS ?? '').trim();
  if (previous) {
    for (const entry of previous.split(',')) {
      const item = entry.trim();
      if (!item) continue;
      const idx = item.indexOf(':');
      if (idx <= 0 || idx === item.length - 1) {
        throw new SecretBoxError(
          'invalid_key',
          'ENCRYPTION_KEYS_PREVIOUS must be a comma-separated list of id:key.',
        );
      }
      keys[item.slice(0, idx)] = item.slice(idx + 1);
    }
  }
  try {
    decodeKey(raw, 'ENCRYPTION_KEY');
  } catch (err) {
    throw new SecretBoxError('invalid_key', `ENCRYPTION_KEY is invalid: ${(err as Error).message}`);
  }
  keys[activeKeyId] = raw;
  return createSecretBox({ keys, activeKeyId });
}

/** UI/log hint for a stored secret: "••••abcd" (last 4 only when the secret is at least 12 chars), else "••••". */
export function maskSecret(secret: string | null | undefined): string {
  const s = secret ?? '';
  return s.length >= 12 ? `••••${s.slice(-4)}` : '••••';
}
