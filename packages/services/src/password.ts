import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Argon2id password hashing using Node's built-in implementation (Node ≥ 24.7), so no native addon is needed
 * (native addons can be blocked by OS application-control policies). Parameters follow the OWASP minimum
 * recommendation: m = 19 MiB, t = 2, p = 1. Encoded in the standard PHC string format.
 */
const PARAMS = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 } as const;
const MAX_MEMORY = 262144; // refuse hashes demanding more than 256 MiB (DoS guard)

function derive(
  password: string,
  salt: Buffer,
  p: { memory: number; passes: number; parallelism: number; tagLength: number },
) {
  return new Promise<Buffer>((resolve, reject) =>
    argon2('argon2id', { message: password, nonce: salt, ...p }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );
}

const b64 = (b: Buffer) => b.toString('base64').replace(/=+$/, '');

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, PARAMS);
  return `$argon2id$v=19$m=${PARAMS.memory},t=${PARAMS.passes},p=${PARAMS.parallelism}$${b64(salt)}$${b64(key)}`;
}

const PHC = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

export async function verifyPassword(encoded: string, password: string): Promise<boolean> {
  const m = PHC.exec(encoded);
  if (!m) return false;
  const memory = Number(m[1]);
  const passes = Number(m[2]);
  const parallelism = Number(m[3]);
  const salt = Buffer.from(m[4]!, 'base64');
  const expected = Buffer.from(m[5]!, 'base64');
  if (
    memory < 8 * parallelism ||
    memory > MAX_MEMORY ||
    passes < 1 ||
    passes > 10 ||
    parallelism < 1 ||
    parallelism > 16
  )
    return false;
  if (salt.length < 8 || expected.length < 16) return false;
  try {
    const key = await derive(password, salt, { memory, passes, parallelism, tagLength: expected.length });
    return timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}
