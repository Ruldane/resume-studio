import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from './client';
import { candidates, documents, documentVersions, workspaces } from './schema';
import { createTestDb } from './testing';

let h: DbHandle;
let wsA: string;
let wsB: string;
let candA: string;
let candB: string;
let candOtherWs: string;

beforeAll(async () => {
  h = await createTestDb();
  const [a, b] = await h.db
    .insert(workspaces)
    .values([
      { slug: 'a', name: 'A' },
      { slug: 'b', name: 'B' },
    ])
    .returning();
  wsA = a!.id;
  wsB = b!.id;
  const rows = await h.db
    .insert(candidates)
    .values([
      { workspaceId: wsA, displayName: 'Candidate A' },
      { workspaceId: wsA, displayName: 'Candidate A.' },
      { workspaceId: wsB, displayName: 'Other workspace' },
    ])
    .returning();
  candA = rows[0]!.id;
  candB = rows[1]!.id;
  candOtherWs = rows[2]!.id;
});
afterAll(() => h.close());

const doc = (workspaceId: string, candidateId: string) => ({
  workspaceId,
  candidateId,
  kind: 'resume' as const,
  title: 'Resume',
  draft: {},
  draftHash: 'x'.repeat(16),
});

describe('composite ownership constraints', () => {
  it('rejects a document whose candidate belongs to another workspace', async () => {
    await expect(h.db.insert(documents).values(doc(wsA, candOtherWs))).rejects.toThrow();
  });

  it('rejects a document version attributed to a different candidate than its document', async () => {
    const [d] = await h.db.insert(documents).values(doc(wsA, candA)).returning();
    await expect(
      h.db.insert(documentVersions).values({
        workspaceId: wsA,
        candidateId: candB,
        documentId: d!.id,
        versionNumber: 1,
        reason: 'test',
        content: {},
        contentHash: 'h',
        policyVersion: 'p',
      }),
    ).rejects.toThrow();
  });

  it('accepts a correctly owned version', async () => {
    const [d] = await h.db.insert(documents).values(doc(wsA, candA)).returning();
    const [v] = await h.db
      .insert(documentVersions)
      .values({
        workspaceId: wsA,
        candidateId: candA,
        documentId: d!.id,
        versionNumber: 1,
        reason: 'test',
        content: {},
        contentHash: 'h',
        policyVersion: 'p',
      })
      .returning();
    expect(v!.documentId).toBe(d!.id);
  });
});
