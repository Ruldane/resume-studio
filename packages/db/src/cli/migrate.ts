import { createDb, migrateDb } from '../client';
import { loadEnv } from './env';

loadEnv();
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set.');
  process.exit(1);
}
const handle = await createDb(url, { max: 1 });
try {
  await migrateDb(handle);
  console.log('Migrations applied.');
} finally {
  await handle.close();
}
