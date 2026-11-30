import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import * as schema from './schema';

export type Schema = typeof schema;
export type Db = PgDatabase<PgQueryResultHKT, Schema>;
/** A transaction handle has the same query surface as Db. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type DbOrTx = Db | Tx;

/**
 * SQL migrations folder. Computed lazily (and overridable with MIGRATIONS_FOLDER) so bundlers that statically
 * analyse `new URL(…, import.meta.url)` do not try to bundle the folder; only CLIs and tests run migrations.
 */
export function migrationsFolder(): string {
  return process.env.MIGRATIONS_FOLDER ?? resolve(dirname(fileURLToPath(import.meta.url)), '..', 'drizzle');
}

export interface DbHandle {
  db: Db;
  close(): Promise<void>;
  driver: 'node-postgres' | 'pglite';
}

/**
 * Create a database handle.
 * - `postgres://…` → node-postgres pool (application runtime, Docker Compose).
 * - `pglite://memory` → in-process PGlite (isolated tests). See ADR-0003.
 */
export async function createDb(url: string, opts: { max?: number } = {}): Promise<DbHandle> {
  if (url.startsWith('pglite:')) {
    const { PGlite } = await import('@electric-sql/pglite');
    const { drizzle } = await import('drizzle-orm/pglite');
    const dir = url.slice('pglite:'.length).replace(/^\/\//, '');
    const client = dir === 'memory' || dir === '' ? new PGlite() : new PGlite(dir);
    const db = drizzle(client, { schema }) as unknown as Db;
    return { db, driver: 'pglite', close: () => client.close() };
  }
  const pg = await import('pg');
  const { drizzle } = await import('drizzle-orm/node-postgres');
  const pool = new pg.default.Pool({ connectionString: url, max: opts.max ?? 10 });
  const db = drizzle(pool, { schema }) as unknown as Db;
  return { db, driver: 'node-postgres', close: () => pool.end() };
}

export async function migrateDb(handle: DbHandle): Promise<void> {
  if (handle.driver === 'pglite') {
    const { migrate } = await import('drizzle-orm/pglite/migrator');
    await migrate(handle.db as never, { migrationsFolder: migrationsFolder() });
  } else {
    const { migrate } = await import('drizzle-orm/node-postgres/migrator');
    await migrate(handle.db as never, { migrationsFolder: migrationsFolder() });
  }
}

let shared: Promise<DbHandle> | undefined;

/** Process-wide handle from DATABASE_URL (web + worker). */
export function getDb(): Promise<DbHandle> {
  if (!shared) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set. Copy .env.example to .env.');
    shared = createDb(url);
  }
  return shared;
}
