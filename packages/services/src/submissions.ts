/**
 * Frozen record of what the user sent for an application (resume, letter, answers), taken when they mark it applied.
 * Later edits to the documents or answers never change a record: it holds the text as it was at that moment.
 */
import { applicationSubmissions, type Db, documentVersions } from '@resume-studio/db';
import { renderPlainText } from '@resume-studio/renderer';
import { and, desc, eq } from 'drizzle-orm';
import type { Actor } from './actor';
import { formatAnswerValue, letterText } from './copilot-support';

export interface SubmittedDocument {
  documentId: string;
  title: string;
  /** Approved version when there is one, else null (the draft at that moment was recorded). */
  versionId: string | null;
  text: string;
}

export interface SubmissionView {
  id: string;
  submittedAt: string;
  resume: SubmittedDocument | null;
  letter: SubmittedDocument | null;
  answers: Array<{ question: string; answer: string }>;
}

interface DocRef {
  id: string;
  kind: string;
}

interface LoadedDoc {
  title: string;
  approvedVersionId: string | null;
  /** Working draft, recorded when nothing is approved yet. */
  content: unknown;
}

interface SubmissionSources {
  documents: readonly DocRef[];
  load: (id: string) => Promise<LoadedDoc>;
  questions: ReadonlyArray<{
    originalText: string;
    options: Array<{ id: string; label: string }> | null;
    answer: { value: unknown } | null;
  }>;
}

async function snapshotDocument(
  db: Db,
  actor: Actor,
  ref: DocRef | undefined,
  src: SubmissionSources,
): Promise<SubmittedDocument | null> {
  if (!ref) return null;
  const loaded = await src.load(ref.id);
  let content: unknown = null;
  if (loaded.approvedVersionId) {
    const [v] = await db
      .select({ content: documentVersions.content })
      .from(documentVersions)
      .where(
        and(
          eq(documentVersions.id, loaded.approvedVersionId),
          eq(documentVersions.workspaceId, actor.workspaceId),
        ),
      );
    content = v?.content ?? null;
  }
  if (content === null) content = loaded.content;
  const doc = content as Parameters<typeof renderPlainText>[0];
  const text = ref.kind === 'letter' ? letterText(doc) : renderPlainText(doc);
  return { documentId: ref.id, title: loaded.title, versionId: loaded.approvedVersionId, text };
}

export async function recordSubmission(
  db: Db,
  actor: Actor,
  app: { id: string; candidateId: string; appliedAt: Date | null },
  src: SubmissionSources,
): Promise<void> {
  const resume = await snapshotDocument(
    db,
    actor,
    src.documents.find((d) => d.kind === 'resume'),
    src,
  );
  const letter = await snapshotDocument(
    db,
    actor,
    src.documents.find((d) => d.kind === 'letter'),
    src,
  );
  const answers = src.questions
    .map((q) => ({
      question: q.originalText,
      answer: q.answer ? formatAnswerValue(q.answer.value, q.options) : '',
    }))
    .filter((a) => a.answer.trim() !== '');
  await db.insert(applicationSubmissions).values({
    workspaceId: actor.workspaceId,
    candidateId: app.candidateId,
    applicationId: app.id,
    submittedAt: app.appliedAt ?? new Date(),
    snapshot: { resume, letter, answers },
  });
}

export async function listSubmissions(
  db: Db,
  actor: Actor,
  app: { id: string; candidateId: string },
): Promise<SubmissionView[]> {
  const rows = await db
    .select()
    .from(applicationSubmissions)
    .where(
      and(
        eq(applicationSubmissions.workspaceId, actor.workspaceId),
        eq(applicationSubmissions.candidateId, app.candidateId),
        eq(applicationSubmissions.applicationId, app.id),
      ),
    )
    .orderBy(desc(applicationSubmissions.submittedAt));
  return rows.map((r) => {
    const s = r.snapshot as Omit<SubmissionView, 'id' | 'submittedAt'>;
    return {
      id: r.id,
      submittedAt: r.submittedAt.toISOString(),
      resume: s.resume ?? null,
      letter: s.letter ?? null,
      answers: s.answers ?? [],
    };
  });
}
