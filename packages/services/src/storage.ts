import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';

/** Object storage interface (§4.1). Local volume by default; S3-compatible adapter can implement the same. */
export interface ObjectStorage {
  put(key: string, data: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array>;
  delete(key: string): Promise<void>;
  deletePrefix(prefix: string): Promise<void>;
}

const KEY_RE = /^[A-Za-z0-9/_.-]{1,512}$/;

export function createLocalStorage(root: string): ObjectStorage {
  const base = resolve(root);
  const pathFor = (key: string) => {
    if (!KEY_RE.test(key) || key.includes('..') || key.startsWith('/'))
      throw new Error('Invalid storage key');
    const p = resolve(base, key);
    if (!p.startsWith(base + sep)) throw new Error('Storage key escapes root');
    return p;
  };
  return {
    async put(key, data) {
      const p = pathFor(key);
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, data);
    },
    async get(key) {
      return new Uint8Array(await readFile(pathFor(key)));
    },
    async delete(key) {
      await rm(pathFor(key), { force: true });
    },
    async deletePrefix(prefix) {
      await rm(pathFor(prefix.replace(/\/$/, '')), { recursive: true, force: true });
    },
  };
}

export function createMemoryStorage(): ObjectStorage & { keys(): string[] } {
  const m = new Map<string, Uint8Array>();
  return {
    async put(k, d) {
      m.set(k, d);
    },
    async get(k) {
      const v = m.get(k);
      if (!v) throw new Error('Object not found');
      return v;
    },
    async delete(k) {
      m.delete(k);
    },
    async deletePrefix(p) {
      for (const k of [...m.keys()]) if (k.startsWith(p)) m.delete(k);
    },
    keys: () => [...m.keys()],
  };
}

export const storageKeys = {
  candidatePrefix: (ws: string, cand: string) => `ws/${ws}/cand/${cand}/`,
  artifact: (ws: string, cand: string, artifactId: string, ext: string) =>
    `ws/${ws}/cand/${cand}/artifacts/${artifactId}.${ext}`,
  source: (ws: string, cand: string, sourceId: string) => `ws/${ws}/cand/${cand}/sources/${sourceId}`,
};
