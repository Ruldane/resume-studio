import type { Db } from '@resume-studio/db';
import { DomainError, type ProfileDocument } from '@resume-studio/domain';
import { z } from 'zod';
import { type Actor, requireWriteOrScope } from './actor';
import { audit } from './audit';
import type { EvidenceService } from './evidence';
import type { JobService } from './jobs';
import type { ProfileService } from './profile';

/**
 * Offer overview card for one application: facts from the posting, a deterministic summary and a skills matrix built
 * from the stored requirement matching. Nothing here calls a model, and nothing is inferred beyond the matching grades.
 */

export type OfferSkillStatus =
  | 'have_confirmed'
  | 'have_unconfirmed'
  | 'transferable'
  | 'partial'
  | 'conflicting'
  | 'missing'
  | 'not_matched';

export const OFFER_SKILL_STATUS_LABEL: Record<OfferSkillStatus, string> = {
  have_confirmed: 'Have — confirmed evidence',
  have_unconfirmed: 'Have — unconfirmed',
  transferable: 'Transferable',
  partial: 'Partial',
  conflicting: 'Sources disagree',
  missing: 'Missing',
  not_matched: 'Not matched yet',
};

export interface OfferSkillRow {
  requirementId: string;
  phrase: string;
  canonical: string;
  priority: 'must' | 'nice';
  type: string;
  status: OfferSkillStatus;
  statusLabel: string;
  /** Why this status, from the matching result. */
  rationale: string;
  /** For `missing`: whether the candidate confirmed the absence or there is simply no evidence yet. */
  missingKind: 'confirmed_absent' | 'no_evidence' | null;
  evidence: Array<{
    claimId: string;
    label: string;
    assertionStatus: string;
    verification: string;
    sources: Array<{ title: string; kind: string }>;
  }>;
  /** What the user can do next, if anything. */
  action:
    | { kind: 'confirm'; claimId: string; href: string }
    | { kind: 'add_skill'; suggestedName: string }
    | { kind: 'run_matching' }
    | null;
}

export interface OfferCard {
  applicationId: string;
  candidateId: string;
  company: string;
  title: string;
  status: string;
  posting: {
    kind: 'link' | 'pasted';
    url: string | null;
    host: string | null;
    fetchedAt: Date;
  };
  facts: {
    location: string | null;
    workMode: string | null;
    contract: string | null;
    seniority: string | null;
    salary: string | null;
  };
  summary: {
    /** Always "From the posting text": nothing here is generated. */
    label: string;
    responsibilities: string[];
    moreResponsibilities: number;
    counts: { total: number; must: number; nice: number };
  };
  matrix: {
    ran: boolean;
    stale: boolean;
    rows: OfferSkillRow[];
    counts: Record<OfferSkillStatus, number>;
  };
}

const SHOWN_RESPONSIBILITIES = 5;
const MATRIX_TYPES = new Set(['skill', 'experience', 'credential']);
const WORK_MODE_LABEL: Record<string, string> = { remote: 'Remote', hybrid: 'Hybrid', onsite: 'On-site' };

type Fields = {
  location?: { value: string } | null;
  workMode?: { value: string } | null;
  seniority?: { value: string } | null;
  employmentType?: { value: string } | null;
  salary?: { value: { text: string } } | null;
};

/** Only http(s) links are shown as links; anything else counts as pasted text. */
function postingLink(sourceUrl: string | null): { url: string; host: string } | null {
  if (!sourceUrl) return null;
  try {
    const u = new URL(sourceUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return { url: u.toString(), host: u.hostname.replace(/^www\./, '') };
  } catch {
    return null;
  }
}

const sentence = (s: string) => s.replace(/\s+/g, ' ').trim();

/** First readable lines of the posting body, used only when no responsibility lines were extracted. */
function fallbackLines(text: string): string[] {
  return text
    .split('\n')
    .map(sentence)
    .filter((l) => l.length >= 30 && l.length <= 220 && !/^[A-Za-z ]{2,30}:\s/.test(l))
    .slice(0, 3);
}

export const AddSkillInput = z.object({
  /** Skill name in the user's own spelling; prefilled from the requirement. */
  name: z.string().trim().min(1).max(80),
  /** Optional experience entry of the profile where it was used. */
  experienceId: z.string().trim().min(1).max(80).optional(),
  /** Optional: how it was used. Written as a bullet of the chosen experience entry, in the user's words. */
  how: z.string().trim().max(600).optional(),
  level: z.enum(['beginner', 'intermediate', 'advanced', 'expert']).optional(),
  years: z.number().min(0).max(60).optional(),
});

export function createOfferCardOps(deps: {
  db: Db;
  jobs: JobService;
  evidence: EvidenceService;
  profile: ProfileService;
}) {
  const { db, jobs, evidence, profile } = deps;

  async function offerCard(actor: Actor, applicationId: string): Promise<OfferCard> {
    const app = await jobs.getApplication(actor, applicationId);
    const [job, matchesView] = await Promise.all([
      jobs.get(actor, app.jobId, { snapshotId: app.jobSnapshotId ?? undefined }),
      jobs.getMatches(actor, applicationId),
    ]);
    const fields = ((job.snapshot.extracted ?? {}) as { fields?: Fields }).fields ?? {};
    const link = postingLink(job.snapshot.sourceUrl);

    const matrixItems = matchesView.items.filter(({ requirement: r }) => MATRIX_TYPES.has(r.type));
    const citedIds = [
      ...new Set(matrixItems.flatMap(({ match }) => (match?.evidence ?? []).map((e) => e.claimId))),
    ];
    const sources = citedIds.length
      ? await evidence.claimSources(actor, app.candidateId, citedIds)
      : new Map<string, Array<{ title: string; kind: string }>>();

    const rows: OfferSkillRow[] = matrixItems.map(({ requirement: r, match }) => {
      const ev = (match?.evidence ?? []).flatMap((e) =>
        e.claim
          ? [
              {
                claimId: e.claimId,
                label: `${e.claim.entityLabel && e.claim.entityLabel !== e.claim.valueText ? `${e.claim.entityLabel}: ` : ''}${e.claim.valueText}`,
                assertionStatus: e.claim.assertionStatus,
                verification: e.claim.verification,
                sources: sources.get(e.claimId) ?? [],
              },
            ]
          : [],
      );
      let status: OfferSkillStatus;
      let missingKind: OfferSkillRow['missingKind'] = null;
      if (!match) status = 'not_matched';
      else if (match.grade === 'direct') status = 'have_confirmed';
      else if (match.grade === 'transferable') status = 'transferable';
      else if (match.grade === 'partial') status = 'partial';
      else if (match.grade === 'conflicting') status = 'conflicting';
      else if (match.grade === 'missing') {
        status = 'missing';
        missingKind = 'confirmed_absent';
      } else if (ev.length > 0) status = 'have_unconfirmed';
      else {
        status = 'missing';
        missingKind = 'no_evidence';
      }
      const unconfirmed = ev.find((e) => e.assertionStatus !== 'confirmed');
      let action: OfferSkillRow['action'] = null;
      if (status === 'not_matched') action = { kind: 'run_matching' };
      else if (status === 'have_unconfirmed' || (status === 'partial' && unconfirmed)) {
        const target = unconfirmed ?? ev[0];
        if (target)
          action = {
            kind: 'confirm',
            claimId: target.claimId,
            href: `/candidates/${app.candidateId}/evidence?claim=${target.claimId}`,
          };
      } else if (status === 'missing') action = { kind: 'add_skill', suggestedName: r.canonical || r.phrase };
      return {
        requirementId: r.id,
        phrase: r.phrase,
        canonical: r.canonical,
        priority: r.priority === 'must' ? 'must' : 'nice',
        type: r.type,
        status,
        statusLabel: OFFER_SKILL_STATUS_LABEL[status],
        rationale: match?.rationale ?? 'Run matching to compare this requirement with your evidence.',
        missingKind,
        evidence: ev,
        action,
      };
    });
    // Must-haves first, then nice-to-have; posting order is kept inside each group.
    rows.sort((a, b) => Number(a.priority === 'nice') - Number(b.priority === 'nice'));

    const counts = Object.fromEntries(
      (Object.keys(OFFER_SKILL_STATUS_LABEL) as OfferSkillStatus[]).map((k) => [k, 0]),
    ) as Record<OfferSkillStatus, number>;
    for (const r of rows) counts[r.status]++;

    const respLines = matchesView.items
      .filter(({ requirement: r }) => r.type === 'responsibility')
      .map(({ requirement: r }) => sentence(r.phrase));
    const responsibilities = (
      respLines.length ? respLines : fallbackLines(job.snapshot.normalizedText)
    ).slice(0, SHOWN_RESPONSIBILITIES);
    return {
      applicationId: app.id,
      candidateId: app.candidateId,
      company: job.job.company,
      title: job.job.title,
      status: app.status,
      posting: {
        kind: link ? 'link' : 'pasted',
        url: link?.url ?? null,
        host: link?.host ?? null,
        fetchedAt: job.snapshot.fetchedAt,
      },
      facts: {
        location: fields.location?.value ?? job.job.location ?? null,
        workMode: fields.workMode?.value
          ? (WORK_MODE_LABEL[fields.workMode.value] ?? fields.workMode.value)
          : null,
        contract: fields.employmentType?.value ?? null,
        seniority: fields.seniority?.value ?? null,
        salary: fields.salary?.value.text ?? null,
      },
      summary: {
        label: 'From the posting text',
        responsibilities,
        moreResponsibilities: Math.max(0, respLines.length - SHOWN_RESPONSIBILITIES),
        counts: {
          total: rows.length,
          must: rows.filter((r) => r.priority === 'must').length,
          nice: rows.filter((r) => r.priority === 'nice').length,
        },
      },
      matrix: { ran: matchesView.ran, stale: matchesView.stale, rows, counts },
    };
  }

  /**
   * Adds a skill the user states they have to their own Profile (user-declared, so the claim is confirmed exactly like
   * any Profile edit), then re-runs matching. Never invents anything: the name, the place and the sentence come from
   * the user.
   */
  async function addSkill(
    actor: Actor,
    applicationId: string,
    requirementId: string,
    input: z.input<typeof AddSkillInput>,
  ) {
    requireWriteOrScope(actor, 'profile:write');
    const data = AddSkillInput.parse(input);
    const app = await jobs.getApplication(actor, applicationId);
    // The requirement must belong to this application's own posting snapshot.
    const view = await jobs.getMatches(actor, applicationId);
    const req = view.items.find((i) => i.requirement.id === requirementId)?.requirement;
    if (!req) throw new DomainError('not_found', 'Requirement not found for this application.');
    if (data.how && !data.experienceId) {
      throw new DomainError(
        'validation_failed',
        'Choose the experience entry where you did this, or leave the description empty.',
      );
    }

    const current = await profile.get(actor, app.candidateId);
    const doc: ProfileDocument = current.profile;
    const exp = data.experienceId ? doc.experience.find((e) => e.id === data.experienceId) : undefined;
    if (data.experienceId && !exp) {
      throw new DomainError('validation_failed', 'That experience entry does not exist in this profile.');
    }
    const existing = doc.skills.find((s) => s.name.toLowerCase() === data.name.toLowerCase());
    const usedIn = [...new Set([...(existing?.usedIn ?? []), ...(exp ? [exp.id] : [])])];
    const ops: Parameters<ProfileService['apply']>[2]['ops'] = [
      {
        op: 'upsert',
        section: 'skills',
        entry: {
          ...(existing?.id && { id: existing.id }),
          name: existing?.name ?? data.name,
          ...((data.level ?? existing?.level) && { level: data.level ?? existing?.level }),
          ...((data.years ?? existing?.years) !== undefined && { years: data.years ?? existing?.years }),
          usedIn,
        },
      },
    ];
    if (exp && data.how && !exp.bullets.some((b) => b.trim().toLowerCase() === data.how!.toLowerCase())) {
      ops.push({
        op: 'patch',
        section: 'experience',
        id: exp.id,
        patch: { bullets: [...exp.bullets, data.how] },
      });
    }
    const saved = await profile.apply(actor, app.candidateId, { revision: current.revision, ops });
    await audit(db, actor, 'application.add_skill', { type: 'application', id: app.id }, 'ok', {
      requirementId: req.id,
      skill: data.name,
      experienceId: exp?.id ?? null,
    });

    // Matching is stored per application; re-run it so the card shows the new evidence. A token without the
    // applications scope still keeps the profile change.
    let rematched = true;
    try {
      await jobs.matchApplication(actor, applicationId);
    } catch (e) {
      if (!(e instanceof DomainError) || e.code !== 'forbidden') throw e;
      rematched = false;
    }
    return { profileRevision: saved.revision, rematched, card: await offerCard(actor, applicationId) };
  }

  return { offerCard, addSkill };
}
