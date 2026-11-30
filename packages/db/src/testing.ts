import { createDb, type DbHandle, migrateDb } from './client';

/**
 * Fresh, migrated, isolated database for a test file.
 * Uses TEST_DATABASE_URL (real PostgreSQL) when set — caller is responsible for isolation there —
 * otherwise an in-memory PGlite instance.
 */
export async function createTestDb(): Promise<DbHandle> {
  const handle = await createDb(process.env.TEST_DATABASE_URL ?? 'pglite://memory');
  await migrateDb(handle);
  return handle;
}
