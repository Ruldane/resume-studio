import { loadEnv } from './env';
import { createDb, migrateDb } from '../client';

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
