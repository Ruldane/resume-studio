import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createDb, migrateDb } from '@resume-studio/db';
import { seedDemo } from '../seed';

for (const dir of [process.cwd(), resolve(process.cwd(), '../..')]) {
  if (existsSync(resolve(dir, '.env'))) {
    process.loadEnvFile(resolve(dir, '.env'));
    break;
  }
}
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set.');
  process.exit(1);
}
const handle = await createDb(url, { max: 2 });
try {
  await migrateDb(handle);
  const r = await seedDemo(handle.db, { reset: process.argv.includes('--reset') });
  console.log(
    r.created
      ? `Demo workspace seeded (${r.workspaceId}).`
      : 'Demo workspace already exists (use --reset to recreate).',
  );
} finally {
  await handle.close();
}
