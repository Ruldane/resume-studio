import { describe, expect, it } from 'vitest';
import { generateSessionToken, generateToken, hashToken, tokenPrefix, verifyToken } from './tokens';

describe('tokens', () => {
  it('generates prefixed base64url tokens with 32 random bytes', () => {
    const t = generateToken('rs_mcp_');
    expect(t.startsWith('rs_mcp_')).toBe(true);
    const body = t.slice('rs_mcp_'.length);
    expect(body).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(body, 'base64url')).toHaveLength(32);
    expect(generateToken('rs_mcp_')).not.toBe(t);
  });

  it('rejects unsafe prefixes', () => {
    expect(() => generateToken('bad prefix')).toThrow();
    expect(() => generateToken('a:b')).toThrow();
  });

  it('hashes with sha256 hex and verifies in constant time', () => {
    const t = generateToken('rs_mcp_');
    const h = hashToken(t);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).toBe(hashToken(t));
    expect(verifyToken(t, h)).toBe(true);
    expect(verifyToken(`${t}x`, h)).toBe(false);
    expect(verifyToken(t, 'not-a-hash')).toBe(false);
    expect(verifyToken('', h)).toBe(false);
    expect(verifyToken(t, h.toUpperCase())).toBe(true);
  });

  it('creates session tokens with their hash for at-rest storage', () => {
    const s = generateSessionToken();
    expect(s.token.startsWith('rs_sess_')).toBe(true);
    expect(s.hash).toBe(hashToken(s.token));
    expect(verifyToken(s.token, s.hash)).toBe(true);
  });

  it('exposes a non-secret display prefix', () => {
    const t = generateToken('rs_mcp_');
    expect(tokenPrefix(t)).toBe(t.slice(0, 'rs_mcp_'.length + 4));
  });
});
