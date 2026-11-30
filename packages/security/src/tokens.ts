/**
 * Opaque bearer tokens for MCP clients and sessions (SPEC §15.1): random, prefixed for secret scanners,
 * hashed (SHA-256) at rest and compared in constant time.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const PREFIX_RE = /^[a-z][a-z0-9_]{0,23}$/i;
const TOKEN_BYTES = 32;

export const MCP_TOKEN_PREFIX = 'rs_mcp_';
export const SESSION_TOKEN_PREFIX = 'rs_sess_';

/** Returns `<prefix><43 chars base64url of 32 random bytes>`. */
export function generateToken(prefix: string): string {
  if (!PREFIX_RE.test(prefix)) throw new Error('Token prefix must match /^[a-z][a-z0-9_]{0,23}$/i');
  return prefix + randomBytes(TOKEN_BYTES).toString('base64url');
}

/** SHA-256 hex digest of the token. Tokens carry 256 bits of entropy, so an unsalted fast hash is appropriate. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Constant-time check of a presented token against a stored SHA-256 hex hash. */
export function verifyToken(token: string, storedHashHex: string): boolean {
  if (typeof token !== 'string' || token.length === 0 || typeof storedHashHex !== 'string') return false;
  if (!/^[0-9a-f]{64}$/i.test(storedHashHex)) return false;
  const expected = Buffer.from(storedHashHex.toLowerCase(), 'hex');
  const actual = createHash('sha256').update(token, 'utf8').digest();
  return timingSafeEqual(actual, expected);
}

export interface IssuedToken {
  /** Show once to the user / set in a cookie; never persist. */
  token: string;
  /** Persist this. */
  hash: string;
}

export function generateMcpToken(): IssuedToken {
  const token = generateToken(MCP_TOKEN_PREFIX);
  return { token, hash: hashToken(token) };
}

export function generateSessionToken(): IssuedToken {
  const token = generateToken(SESSION_TOKEN_PREFIX);
  return { token, hash: hashToken(token) };
}

/** Non-secret identifier for UI lists: prefix plus first 4 random characters. */
export function tokenPrefix(token: string, prefix?: string): string {
  const known = [prefix, MCP_TOKEN_PREFIX, SESSION_TOKEN_PREFIX].find(
    (p): p is string => !!p && token.startsWith(p),
  );
  return token.slice(0, (known?.length ?? 0) + 4);
}
