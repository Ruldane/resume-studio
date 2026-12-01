import {
  answerVersions,
  applicationPackets,
  applications,
  artifacts,
  type Db,
  documents,
  documentVersions,
  jobs,
  questions,
} from '@resume-studio/db';
import { AnyDocument } from '@resume-studio/domain';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Actor } from './actor';
import { loadCandidate } from './candidates';
import { formatAnswerValue, letterText } from './copilot-support';
import { detectContradictions, type LedgerAlert, type RoleFact, type Statement } from './ledger-checks';

/**
 * Employer story ledger: for one company, exactly what was prepared to send (approved resume and letter versions,
 * approved answers, built packets) and deterministic alerts when the candidate said different things to different
 * employers. Built only from existing tables; the app never sends anything to employers, so "sent" means "approved,
 * exported or packaged here". Read-only.
 */

export const companyKey = (c: string) => c.trim().toLowerCase().replace(/\s+/g, ' ');

export interface LedgerApplication {
  id: string;
  jobTitle: string;
  status: string;
  createdAt: Date;
  appliedAt: Date | null;
  href: string;
}

export interface LedgerDocument {
  applicationId: string;
  jobTitle: string;
  documentId: string;
  kind: 'resume' | 'letter';
  title: string;
  state: 'approved' | 'draft';
  versionId: string | null;
  versionNumber: number | null;
  approvedAt: Date | null;
  contentHash: string | null;
  /** The working draft differs from the approved version. */
  editedSinceApproval: boolean;
  /** Final exports of the approved version. */
  exports: Array<{ filename: string; fileType: string; createdAt: Date }>;
  /** Full text for letters (what was approved); resumes are identified by version, not reprinted. */
  letterText: string | null;
  href: string;
}

export interface LedgerAnswer {
  applicationId: string;
  jobTitle: string;
  questionId: string;
  question: string;
  answer: string;
  revision: number;
  approvedAt: Date | null;
  href: string;
}

export interface LedgerPacket {
  applicationId: string;
  jobTitle: string;
  id: string;
  version: number;
  filename: string;
  createdAt: Date;
  sizeBytes: number;
  checksumShort: string;
  href: string;
}

export interface EmployerLedger {
  candidateId: string;
  company: string;
  key: string;
  basis: string;
  applications: LedgerApplication[];
  documents: LedgerDocument[];
  answers: LedgerAnswer[];
  packets: LedgerPacket[];
  alerts: LedgerAlert[];
  generatedAt: Date;
}

const BASIS =
  'Resume Studio never sends anything to an employer. This page lists what was approved, exported or packaged here for this employer, from the saved records.';

function rolesOf(doc: AnyDocument): RoleFact[] {
  if (doc.kind !== 'resume') return [];
  const roles: RoleFact[] = [];
  for (const s of doc.sections) {
    for (const e of s.entries) {
      if (e.kind !== 'experience' || !e.organization) continue;
      const pick = (d: typeof e.start) =>
        d?.year ? { year: d.year, ...(d.month && { month: d.month }) } : null;
      roles.push({
        organization: e.organization,
        title: e.title,
        start: pick(e.start),
        end: pick(e.end ?? undefined),
      });
    }
  }
  return roles;
}

export function createEmployerLedgerOps(deps: { db: Db }) {
  const { db } = deps;

  async function employerLedger(actor: Actor, candidateId: string, company: string): Promise<EmployerLedger> {
    await loadCandidate(db, actor, candidateId);
    const wanted = companyKey(company);
    const apps = await db
      .select({
        id: applications.id,
        status: applications.status,
        createdAt: applications.createdAt,
        appliedAt: applications.appliedAt,
        title: jobs.title,
        company: jobs.company,
      })
      .from(applications)
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .where(and(eq(applications.candidateId, candidateId), eq(applications.workspaceId, actor.workspaceId)))
      .orderBy(desc(applications.createdAt));
    const appIds = apps.map((a) => a.id);
    const byApp = new Map(apps.map((a) => [a.id, a]));
    const mine = apps.filter((a) => companyKey(a.company) === wanted);
    // Display spelling: the most used one, the oldest application winning a tie.
    const spelling = new Map<string, { n: number; oldest: number }>();
    for (const a of mine) {
      const k = a.company.trim();
      if (!k) continue;
      const cur = spelling.get(k) ?? { n: 0, oldest: Number.POSITIVE_INFINITY };
      spelling.set(k, { n: cur.n + 1, oldest: Math.min(cur.oldest, a.createdAt.getTime()) });
    }
    const display =
      [...spelling.entries()].sort((x, y) => y[1].n - x[1].n || x[1].oldest - y[1].oldest)[0]?.[0] ??
      company.trim();
    const shortRole = (id: string) => byApp.get(id)?.title || 'Untitled role';
    const label = (what: string, id: string) =>
      `${what} · ${byApp.get(id)?.company || 'Unknown company'} (${shortRole(id)})`;

    // Documents of every application (alerts compare across employers), approved versions only count as "sent".
    const docs = appIds.length
      ? await db
          .select()
          .from(documents)
          .where(
            and(
              eq(documents.candidateId, candidateId),
              eq(documents.workspaceId, actor.workspaceId),
              inArray(documents.applicationId, appIds),
              inArray(documents.status, ['draft', 'approved']),
            ),
          )
      : [];
    const versionIds = docs.map((d) => d.approvedVersionId).filter((v): v is string => !!v);
    const versions = versionIds.length
      ? await db.select().from(documentVersions).where(inArray(documentVersions.id, versionIds))
      : [];
    const versionById = new Map(versions.map((v) => [v.id, v]));
    const exportsRows = versionIds.length
      ? await db
          .select()
          .from(artifacts)
          .where(and(inArray(artifacts.documentVersionId, versionIds), eq(artifacts.approval, 'final')))
          .orderBy(desc(artifacts.createdAt))
      : [];

    const statements: Statement[] = [];
    const ledgerDocs: LedgerDocument[] = [];
    for (const d of docs) {
      if (!d.applicationId) continue;
      const v = d.approvedVersionId ? versionById.get(d.approvedVersionId) : undefined;
      const approved = d.status === 'approved' && v;
      const parsed = approved ? AnyDocument.safeParse(v.content) : null;
      const doc = parsed?.success ? parsed.data : null;
      const text = doc ? (doc.kind === 'letter' ? letterText(doc) : '') : '';
      if (approved && doc) {
        const what = `${d.kind === 'letter' ? 'Letter' : 'Resume'} v${v.versionNumber}`;
        statements.push({
          kind: d.kind === 'letter' ? 'letter' : 'resume',
          applicationId: d.applicationId,
          company: byApp.get(d.applicationId)?.company ?? '',
          jobTitle: shortRole(d.applicationId),
          label: label(what, d.applicationId),
          href: `/documents/${d.id}`,
          text:
            d.kind === 'letter'
              ? text
              : doc.kind === 'resume'
                ? doc.summary.map((b) => b.text).join(' ')
                : '',
          roles: rolesOf(doc),
        });
      }
      if (companyKey(byApp.get(d.applicationId)?.company ?? '') !== wanted) continue;
      ledgerDocs.push({
        applicationId: d.applicationId,
        jobTitle: shortRole(d.applicationId),
        documentId: d.id,
        kind: d.kind,
        title: d.title,
        state: approved ? 'approved' : 'draft',
        versionId: approved ? v.id : null,
        versionNumber: approved ? v.versionNumber : null,
        approvedAt: approved ? v.createdAt : null,
        contentHash: approved ? v.contentHash : null,
        editedSinceApproval: approved ? d.draftHash !== v.contentHash : false,
        exports: approved
          ? exportsRows
              .filter((a) => a.documentVersionId === v.id)
              .map((a) => ({ filename: a.filename, fileType: a.fileType, createdAt: a.createdAt }))
          : [],
        letterText: approved && d.kind === 'letter' ? text : null,
        href: `/documents/${d.id}`,
      });
    }

    // Approved answers: the latest approved revision of each question.
    const answerRows = appIds.length
      ? await db
          .select({
            questionId: questions.id,
            applicationId: questions.applicationId,
            question: questions.originalText,
            options: questions.options,
            position: questions.position,
            value: answerVersions.value,
            revision: answerVersions.revision,
            approvedAt: answerVersions.approvedAt,
          })
          .from(answerVersions)
          .innerJoin(questions, eq(questions.id, answerVersions.questionId))
          .where(
            and(
              eq(answerVersions.candidateId, candidateId),
              eq(answerVersions.workspaceId, actor.workspaceId),
              eq(answerVersions.status, 'approved'),
              inArray(questions.applicationId, appIds),
            ),
          )
          .orderBy(desc(answerVersions.revision))
      : [];
    const latest = new Map<string, (typeof answerRows)[number]>();
    for (const r of answerRows) if (!latest.has(r.questionId)) latest.set(r.questionId, r);
    const ledgerAnswers: LedgerAnswer[] = [];
    for (const r of [...latest.values()].sort((a, b) => a.position - b.position)) {
      const answer = formatAnswerValue(r.value, r.options as Array<{ id: string; label: string }> | null);
      if (!answer.trim()) continue;
      statements.push({
        kind: 'answer',
        applicationId: r.applicationId,
        company: byApp.get(r.applicationId)?.company ?? '',
        jobTitle: shortRole(r.applicationId),
        label: label('Answer', r.applicationId),
        href: `/applications/${r.applicationId}#questions`,
        text: answer,
        question: r.question,
      });
      if (companyKey(byApp.get(r.applicationId)?.company ?? '') === wanted) {
        ledgerAnswers.push({
          applicationId: r.applicationId,
          jobTitle: shortRole(r.applicationId),
          questionId: r.questionId,
          question: r.question,
          answer,
          revision: r.revision,
          approvedAt: r.approvedAt,
          href: `/applications/${r.applicationId}#questions`,
        });
      }
    }

    const mineIds = mine.map((a) => a.id);
    const packetRows = mineIds.length
      ? await db
          .select()
          .from(applicationPackets)
          .where(
            and(
              eq(applicationPackets.candidateId, candidateId),
              eq(applicationPackets.workspaceId, actor.workspaceId),
              inArray(applicationPackets.applicationId, mineIds),
            ),
          )
          .orderBy(desc(applicationPackets.createdAt))
      : [];

    // Alerts: anything where at least one side belongs to this employer.
    const mineSet = new Set(mineIds);
    const alerts = detectContradictions(statements).filter((a) =>
      a.quotes.some((q) => mineSet.has(q.applicationId)),
    );

    return {
      candidateId,
      company: display,
      key: wanted,
      basis: BASIS,
      applications: mine.map((a) => ({
        id: a.id,
        jobTitle: a.title || 'Untitled role',
        status: a.status,
        createdAt: a.createdAt,
        appliedAt: a.appliedAt,
        href: `/applications/${a.id}`,
      })),
      documents: ledgerDocs.sort(
        (a, b) =>
          Number(b.state === 'approved') - Number(a.state === 'approved') ||
          (b.approvedAt?.getTime() ?? 0) - (a.approvedAt?.getTime() ?? 0),
      ),
      answers: ledgerAnswers,
      packets: packetRows.map((p) => ({
        applicationId: p.applicationId,
        jobTitle: shortRole(p.applicationId),
        id: p.id,
        version: p.version,
        filename: p.filename,
        createdAt: p.createdAt,
        sizeBytes: p.sizeBytes,
        checksumShort: p.checksum.slice(0, 12),
        href: `/applications/${p.applicationId}#packet`,
      })),
      alerts,
      generatedAt: new Date(),
    };
  }

  return { employerLedger };
}
