import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createSecretBox, maskSecret, parseEnvelope, SecretBoxError, secretBoxFromEnv } from './secrets';

const k1 = randomBytes(32).toString('base64');
const k2 = randomBytes(32).toString('base64');

describe('createSecretBox', () => {
  it('round-trips plaintext through a versioned envelope', () => {
    const box = createSecretBox({ keys: { k1 }, activeKeyId: 'k1' });
    const env = box.encrypt('sk-test-123', 'provider:abc');
    expect(env.startsWith('v1:k1:')).toBe(true);
    expect(env.split(':')).toHaveLength(5);
    expect(env).not.toContain('sk-test-123');
    expect(box.decrypt(env, 'provider:abc')).toBe('sk-test-123');
  });

  it('uses a fresh 12-byte nonce for every record', () => {
    const box = createSecretBox({ keys: { k1 }, activeKeyId: 'k1' });
    const a = parseEnvelope(box.encrypt('same'));
    const b = parseEnvelope(box.encrypt('same'));
    expect(a.nonce).toHaveLength(12);
    expect(Buffer.from(a.nonce).equals(Buffer.from(b.nonce))).toBe(false);
    expect(Buffer.from(a.ciphertext).equals(Buffer.from(b.ciphertext))).toBe(false);
  });

  it('handles empty and unicode plaintext', () => {
    const box = createSecretBox({ keys: { k1 }, activeKeyId: 'k1' });
    expect(box.decrypt(box.encrypt(''))).toBe('');
    expect(box.decrypt(box.encrypt('clé – ключ – 鍵'))).toBe('clé – ключ – 鍵');
  });

  it('rejects tampered ciphertext', () => {
    const box = createSecretBox({ keys: { k1 }, activeKeyId: 'k1' });
    const env = box.encrypt('secret-value');
    const parts = env.split(':');
    const ct = Buffer.from(parts[3]!, 'base64');
    ct[0] = ct[0]! ^ 0x01;
    parts[3] = ct.toString('base64');
    expect(() => box.decrypt(parts.join(':'))).toThrow(SecretBoxError);
  });

  it('rejects tampered auth tag and nonce', () => {
    const box = createSecretBox({ keys: { k1 }, activeKeyId: 'k1' });
    const parts = box.encrypt('secret-value').split(':');
    const tag = Buffer.from(parts[4]!, 'base64');
    tag[3] = tag[3]! ^ 0xff;
    expect(() => box.decrypt([...parts.slice(0, 4), tag.toString('base64')].join(':'))).toThrow(
      SecretBoxError,
    );
    const nonce = Buffer.from(parts[2]!, 'base64');
    nonce[0] = nonce[0]! ^ 0x01;
    expect(() =>
      box.decrypt([parts[0], parts[1], nonce.toString('base64'), parts[3], parts[4]].join(':')),
    ).toThrow(SecretBoxError);
  });

  it('binds ciphertext to its AAD so it cannot be swapped between rows', () => {
    const box = createSecretBox({ keys: { k1 }, activeKeyId: 'k1' });
    const rowA = box.encrypt('key-for-A', 'provider_credential:row-a');
    expect(() => box.decrypt(rowA, 'provider_credential:row-b')).toThrow(SecretBoxError);
    expect(() => box.decrypt(rowA)).toThrow(SecretBoxError);
    const noAad = box.encrypt('no-aad');
    expect(() => box.decrypt(noAad, 'provider_credential:row-a')).toThrow(SecretBoxError);
  });

  it('fails for unknown key id and for a key-id header swap', () => {
    const box = createSecretBox({ keys: { k1, k2 }, activeKeyId: 'k1' });
    const env = box.encrypt('value');
    expect(() => box.decrypt(env.replace(/^v1:k1:/, 'v1:k9:'))).toThrow(/unknown key id/i);
    // Header claims k2 although sealed with k1: authentication must fail.
    expect(() => box.decrypt(env.replace(/^v1:k1:/, 'v1:k2:'))).toThrow(SecretBoxError);
    const other = createSecretBox({ keys: { k2 }, activeKeyId: 'k2' });
    expect(() => other.decrypt(env)).toThrow(SecretBoxError);
  });

  it('rejects malformed envelopes without leaking content', () => {
    const box = createSecretBox({ keys: { k1 }, activeKeyId: 'k1' });
    for (const bad of ['', 'v2:k1:a:b:c', 'v1:k1:a:b', 'plain-text-secret', 'v1:k1:!!:b:c']) {
      try {
        box.decrypt(bad);
        expect.unreachable();
      } catch (err) {
        expect(err).toBeInstanceOf(SecretBoxError);
        expect((err as Error).message).not.toContain('plain-text-secret');
      }
    }
  });

  it('rotates envelopes to the active key and keeps decrypting old ones', () => {
    const old = createSecretBox({ keys: { k1 }, activeKeyId: 'k1' });
    const env = old.encrypt('rotate-me', 'row-1');
    const box = createSecretBox({ keys: { k1, k2 }, activeKeyId: 'k2' });
    expect(box.needsRotation(env)).toBe(true);
    expect(box.decrypt(env, 'row-1')).toBe('rotate-me');
    const rotated = box.rotate(env, 'row-1');
    expect(rotated.startsWith('v1:k2:')).toBe(true);
    expect(box.needsRotation(rotated)).toBe(false);
    expect(box.decrypt(rotated, 'row-1')).toBe('rotate-me');
    expect(() => box.rotate(env, 'row-2')).toThrow(SecretBoxError);
    const onlyNew = createSecretBox({ keys: { k2 }, activeKeyId: 'k2' });
    expect(onlyNew.decrypt(rotated, 'row-1')).toBe('rotate-me');
  });

  it('validates key material and key ids', () => {
    expect(() =>
      createSecretBox({ keys: { k1: randomBytes(16).toString('base64') }, activeKeyId: 'k1' }),
    ).toThrow(/32 bytes/);
    expect(() => createSecretBox({ keys: { k1: 'change-me' }, activeKeyId: 'k1' })).toThrow(SecretBoxError);
    expect(() => createSecretBox({ keys: { k1 }, activeKeyId: 'k2' })).toThrow(/active key/i);
    expect(() => createSecretBox({ keys: { 'bad:id': k1 }, activeKeyId: 'bad:id' })).toThrow(/key id/i);
  });

  it('does not expose key material through the box object', () => {
    const box = createSecretBox({ keys: { k1 }, activeKeyId: 'k1' });
    expect(JSON.stringify(box)).not.toContain(k1);
    expect(box.activeKeyId).toBe('k1');
  });
});

describe('secretBoxFromEnv', () => {
  it('reads ENCRYPTION_KEY, ENCRYPTION_KEY_ID and previous keys', () => {
    const prev = createSecretBox({ keys: { k0: k2 }, activeKeyId: 'k0' });
    const env = prev.encrypt('legacy', 'r');
    const box = secretBoxFromEnv({
      ENCRYPTION_KEY: k1,
      ENCRYPTION_KEY_ID: 'k1',
      ENCRYPTION_KEYS_PREVIOUS: `k0:${k2}`,
    });
    expect(box.activeKeyId).toBe('k1');
    expect(box.decrypt(env, 'r')).toBe('legacy');
    expect(box.rotate(env, 'r').startsWith('v1:k1:')).toBe(true);
  });

  it('defaults key id to k1 and refuses missing or placeholder keys', () => {
    expect(secretBoxFromEnv({ ENCRYPTION_KEY: k1 }).activeKeyId).toBe('k1');
    expect(() => secretBoxFromEnv({})).toThrow(/ENCRYPTION_KEY/);
    expect(() => secretBoxFromEnv({ ENCRYPTION_KEY: 'change-me' })).toThrow(/ENCRYPTION_KEY/);
    expect(() => secretBoxFromEnv({ ENCRYPTION_KEY: k1, ENCRYPTION_KEYS_PREVIOUS: 'nocolon' })).toThrow(
      /ENCRYPTION_KEYS_PREVIOUS/,
    );
  });
});

describe('maskSecret', () => {
  it('shows only the last four characters of long secrets', () => {
    expect(maskSecret('sk-abcdefghijklmnop1234')).toBe('••••1234');
    expect(maskSecret('123456789012')).toBe('••••9012');
  });
  it('fully masks short or empty values', () => {
    expect(maskSecret('short')).toBe('••••');
    expect(maskSecret('12345678901')).toBe('••••');
    expect(maskSecret('')).toBe('••••');
  });
});
