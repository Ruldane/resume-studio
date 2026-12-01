/**
 * Packet export enhancements (SPEC 12.3, 13.3, A25): file-naming preview, an optional combined resume + letter PDF
 * and an INTERNAL checklist (Markdown or PDF) that is only ever offered to the signed-in user. The checklist is
 * never added to the employer ZIP and carries no evidence or source ids.
 */

import { createHash } from 'node:crypto';
import { applicationPackets, type Db, documentVersions } from '@resume-studio/db';
import { DomainError } from '@resume-studio/domain';
import {
  artifactFilename,
  type Checklist,
  checklistMarkdown,
  mergePdfs,
  renderChecklistPdf,
} from '@resume-studio/renderer';
import { desc, eq, max } from 'drizzle-orm';
import type { Actor } from './actor';
import { requireWriteOrScope } from './actor';
import { loadCandidate } from './candidates';
import type { CopilotService } from './copilot';
import type { DocumentService } from './documents';
import type { JobService } from './jobs';

export interface PlannedFile {
  name: string;
  kind: 'resume' | 'letter' | 'answers' | 'combined' | 'packet';
  format: string;
  note?: string;
}

export interface PacketExtrasDeps {
  db: Db;
  jobs: JobService;
  documents: DocumentService;
  copilot: Pick<CopilotService, 'packet' | 'questions' | 'tracker'>;
}

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

export function createPacketExtrasService(deps: PacketExtrasDeps) {
  const { db } = deps;

  async function base(actor: Actor, applicationId: string, includeLetter?: boolean) {
    const app = await deps.jobs.getApplication(actor, applicationId);
    const view = await deps.jobs.get(
      actor,
      app.jobId,
      app.jobSnapshotId ? { snapshotId: app.jobSnapshotId } : {},
    );
    const pre = await deps.copilot.packet.preflight(actor, applicationId, { includeLetter });
    const docs = await deps.documents.list(actor, { applicationId: app.id });
    const all = docs.find((d) => d.kind === 'resume')
      ? docs
      : [
          ...docs,
          ...(await deps.documents.list(actor, { candidateId: app.candidateId })).filter(
            (d) => d.kind === 'resume' && d.isMaster,
          ),
        ];
    const candidate = await loadCandidate(db, actor, app.candidateId);
    return {
      app,
      view,
      pre,
      resumeId: all.find((d) => d.kind === 'resume')?.id,
      name: candidate.displayName,
    };
  }

  async function nextVersion(documentId: string): Promise<number> {
    const [m] = await db
      .select({ n: max(documentVersions.versionNumber) })
      .from(documentVersions)
      .where(eq(documentVersions.documentId, documentId));
    return m?.n ?? 1;
  }

  return {
    /**
     * Names every file the employer ZIP would contain (and the optional combined PDF) before anything is built,
     * using the same sanitiser as the real export. The internal checklist is listed separately: it is not in the ZIP.
     */
    async namingPreview(
      actor: Actor,
      applicationId: string,
      opts: { includeLetter?: boolean; combinedPdf?: boolean } = {},
    ) {
      const { app, view, pre, resumeId, name } = await base(actor, applicationId, opts.includeLetter);
      const company = view.job.company || undefined;
      const role = view.job.title || undefined;
      const files: PlannedFile[] = [];
      if (resumeId) {
        const v = await nextVersion(resumeId);
        for (const ext of ['pdf', 'docx'] as const)
          files.push({
            name: artifactFilename({ candidateName: name, company, role, kind: 'Resume', version: v, ext }),
            kind: 'resume',
            format: ext,
          });
      }
      const letter = pre.items.find((i) => i.kind === 'letter' && i.documentId);
      if (letter?.documentId) {
        const v = await nextVersion(letter.documentId);
        for (const ext of ['pdf', 'docx'] as const)
          files.push({
            name: artifactFilename({
              candidateName: name,
              company,
              role,
              kind: 'Cover_Letter',
              version: v,
              ext,
            }),
            kind: 'letter',
            format: ext,
          });
      }
      const answers = (await deps.copilot.questions.list(actor, applicationId)).filter(
        (q) => q.includeInPacket && q.answer && q.answer.value !== null && q.answer.value !== '',
      );
      if (answers.length)
        for (const ext of ['txt', 'md'] as const)
          files.push({
            name: artifactFilename({ candidateName: name, company, role, kind: 'answers', version: 1, ext }),
            kind: 'answers',
            format: ext,
          });
      if (opts.combinedPdf && letter?.documentId && resumeId)
        files.push({
          name: artifactFilename({
            candidateName: name,
            company,
            role,
            kind: 'Application',
            version: await nextVersion(resumeId),
            ext: 'pdf',
          }),
          kind: 'combined',
          format: 'pdf',
          note: 'Resume followed by the cover letter in one PDF.',
        });
      const [m] = await db
        .select({ n: max(applicationPackets.version) })
        .from(applicationPackets)
        .where(eq(applicationPackets.applicationId, app.id));
      const zipName = artifactFilename({
        candidateName: name,
        company,
        role,
        kind: 'packet',
        version: (m?.n ?? 0) + 1,
        ext: 'zip',
      });
      return {
        zipName,
        files,
        internalOnly: [
          {
            name: artifactFilename({
              candidateName: name,
              company,
              role,
              kind: 'INTERNAL_checklist',
              version: 1,
              ext: 'md',
            }),
            note: 'For you only. Never added to the employer ZIP.',
          },
        ],
        combinedAvailable: !!(letter?.documentId && resumeId),
      };
    },

    /**
     * One PDF with the approved resume followed by the approved letter. Both parts come from final exports, so the
     * same gates apply (exact approved hash, passing parse check). The merged file's text is the two parts' text.
     */
    async combinedPdf(actor: Actor, applicationId: string) {
      requireWriteOrScope(actor, 'export:final');
      const { view, pre, resumeId, name } = await base(actor, applicationId, true);
      const letter = pre.items.find((i) => i.kind === 'letter' && i.documentId);
      if (!resumeId || !letter?.documentId)
        throw new DomainError('policy_blocked', 'A combined PDF needs both a resume and a cover letter.');
      if (pre.blocked)
        throw new DomainError('policy_blocked', 'Approve the resume and the letter first.', {
          reasons: pre.reasons,
        });
      const company = view.job.company || undefined;
      const role = view.job.title || undefined;
      const parts: Uint8Array[] = [];
      for (const id of [resumeId, letter.documentId]) {
        const out = await deps.documents.export(actor, id, { format: 'pdf', final: true, company, role });
        parts.push((await deps.documents.downloadArtifact(actor, out.artifact.id)).bytes);
      }
      const merged = await mergePdfs(parts, `${name} application`);
      const filename = artifactFilename({
        candidateName: name,
        company,
        role,
        kind: 'Application',
        version: await nextVersion(resumeId),
        ext: 'pdf',
      });
      return { filename, bytes: merged.bytes, pages: merged.pages, sha256: sha256(merged.bytes) };
    },

    /** The user-only checklist. `md` or `pdf`; the file name starts with the candidate and says INTERNAL. */
    async internalChecklist(actor: Actor, applicationId: string, format: 'md' | 'pdf') {
      const { app, view, pre, name } = await base(actor, applicationId);
      const tracker = await deps.copilot.tracker.get(actor, applicationId);
      const [last] = await db
        .select()
        .from(applicationPackets)
        .where(eq(applicationPackets.applicationId, app.id))
        .orderBy(desc(applicationPackets.version))
        .limit(1);
      const stateOf = (s: string) =>
        s === 'approved' ? ('ok' as const) : s === 'missing' ? ('blocked' as const) : ('todo' as const);
      const sections: Checklist['sections'] = [
        {
          heading: 'Approvals',
          items: pre.items.map((i) => ({ text: `${i.label}: ${i.detail}`, state: stateOf(i.state) })),
        },
        {
          heading: 'Consistency checks',
          items: pre.findings.length
            ? pre.findings.slice(0, 30).map((f) => ({
                text: `${f.subject ? `${f.subject}: ` : ''}${f.message}`,
                state: f.severity === 'blocker' ? ('blocked' as const) : ('todo' as const),
              }))
            : [{ text: 'No consistency findings.', state: 'ok' as const }],
        },
        {
          heading: 'Before you submit',
          items: [
            { text: 'Read the PDF once more in the viewer you will upload from.', state: 'todo' },
            {
              text: 'Copy answers into the employer form yourself; check limits shown on the form.',
              state: 'todo',
            },
            { text: 'Answer work-authorization and personal questions yourself.', state: 'todo' },
            {
              text: 'Resume Studio never submits for you. Mark the application as applied only after you did.',
              state: 'info',
            },
          ],
        },
        {
          heading: 'Status',
          items: [
            { text: `Application status: ${tracker.status}`, state: 'info' },
            {
              text: last
                ? `Latest packet: v${last.version}, built ${last.createdAt.toISOString().slice(0, 10)}`
                : 'No packet built yet.',
              state: last ? 'ok' : 'todo',
            },
            { text: 'Follow-up date: set one in the tracker if you want a reminder.', state: 'info' },
          ],
        },
      ];
      const checklist: Checklist = {
        title: `Packet checklist: ${view.job.title}${view.job.company ? ` at ${view.job.company}` : ''}`,
        subtitle: 'Generated from the current state of this application.',
        sections,
      };
      const filename = artifactFilename({
        candidateName: name,
        company: view.job.company || undefined,
        role: view.job.title || undefined,
        kind: 'INTERNAL_checklist',
        version: 1,
        ext: format,
      });
      if (format === 'md')
        return {
          filename,
          bytes: new TextEncoder().encode(checklistMarkdown(checklist)),
          contentType: 'text/markdown; charset=utf-8',
        };
      return { filename, bytes: await renderChecklistPdf(checklist), contentType: 'application/pdf' };
    },
  };
}

export type PacketExtrasService = ReturnType<typeof createPacketExtrasService>;
