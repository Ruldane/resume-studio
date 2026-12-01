/**
 * Local password reset for a self-hosted install (no e-mail involved).
 *
 *   pnpm --filter @resume-studio/services reset-password -- --email you@example.com
 *
 * The new password comes from RS_NEW_PASSWORD when set; otherwise a random one is generated and printed once.
 * Every session of the account is signed out. Change the password afterwards in Settings → Account.
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createDb } from '@resume-studio/db';
import { createAuthService } from '../auth';

for (const dir of [process.cwd(), resolve(process.cwd(), '../..')]) {
  if (existsSync(resolve(dir, '.env'))) {
    process.loadEnvFile(resolve(dir, '.env'));
    break;
  }
}
const args = process.argv.slice(2);
const i = args.indexOf('--email');
const email = i >= 0 ? args[i + 1] : undefined;
if (!email) {
  console.error('Usage: reset-password --email <account email>');
  process.exit(1);
}
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set.');
  process.exit(1);
}
const given = process.env.RS_NEW_PASSWORD;
const password = given || randomBytes(12).toString('base64url');
const handle = await createDb(url, { max: 2 });
try {
  await createAuthService(handle.db, { demoMode: false }).resetPassword({ email, password });
  console.log('Password reset. All sessions of this account were signed out.');
  if (!given) console.log(`Temporary password (shown once): ${password}`);
  console.log('Sign in, then change it in Settings → Account.');
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
} finally {
  await handle.close();
}
