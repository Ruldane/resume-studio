/**
 * Pure assembly of the offer advisor's prompt context (no database, no provider). The host passes in data that was
 * already scoped to one candidate and one application; this module only orders, bounds and labels it. All limits are
 * fixed constants and every cut leaves an explicit note, so the same input always yields the same prompt.
 */
import { untrustedBlock } from '@resume-studio/domain';

export const ADVISOR_LIMITS = {
  confirmedClaims: 120,
  proposedClaims: 30,
  claimValueChars: 400,
  excerptChars: 220,
  postingChars: 8_000,
  requirements: 60,
  requirementChars: 300,
  rationaleChars: 200,
  research: 6,
  researchChars: 400,
  questions: 40,
  questionChars: 500,
  answerChars: 400,
  resumeBlocks: 120,
  blockChars: 300,
  letterChars: 3_000,
  historyChars: 3_000,
} as const;

export type AdvisorSourceGroup = 'cv' | 'linkedin' | 'github' | 'other';

export const ADVISOR_GROUP_LABEL: Record<AdvisorSourceGroup, string> = {
  cv: 'CV',
  linkedin: 'LinkedIn',
  github: 'GitHub',
  other: 'Other sources',
};
const GROUP_ORDER: AdvisorSourceGroup[] = ['cv', 'linkedin', 'github', 'other'];

/** Typed sources map directly; any other source is grouped by what its title says it is (CV, LinkedIn, GitHub). */
export function sourceGroupOf(kind: string | null | undefined, title?: string | null): AdvisorSourceGroup {
  if (!kind) return 'other';
  if (kind.startsWith('resume_')) return 'cv';
  if (kind.startsWith('linkedin_')) return 'linkedin';
  if (kind === 'github_repository') return 'github';
  if (title) {
    if (/linkedin/i.test(title)) return 'linkedin';
    if (/github/i.test(title)) return 'github';
    if (/(?<![a-z])(?:cv|resume|résumé)(?![a-z])/i.test(title)) return 'cv';
  }
  return 'other';
}

export interface AdvisorClaim {
  id: string;
  entityLabel: string;
  predicate: string;
  valueText: string;
  confirmed: boolean;
  sourceKind: string | null;
  sourceTitle: string | null;
  excerpt: string | null;
}

export interface AdvisorRequirement {
  id: string;
  phrase: string;
  priority: string;
  weight: number;
  grade: string;
  rationale: string;
}

export interface AdvisorQuestion {
  id: string;
  position: number;
  text: string;
  type: string;
  required: boolean;
  limit: string | null;
  sensitive: boolean;
  answerStatus: string;
  answerPreview: string | null;
}

export interface AdvisorContextInput {
  job: { title: string; company: string; postingText: string };
  requirements: AdvisorRequirement[];
  matchesRan: boolean;
  claims: AdvisorClaim[];
  research: string[];
  questions: AdvisorQuestion[];
  resume: {
    title: string;
    /** False when only the candidate's master resume is available: wording edits are not offered. */
    editable: boolean;
    blocks: Array<{ ref: string; kind: string; text: string; locked: boolean }>;
  } | null;
  letterText: string | null;
  history: string;
}

export interface AdvisorContext {
  /** Prompt blocks in order, ready to join. */
  blocks: string[];
  /** Section names present in the prompt, for tests and diagnostics. */
  sections: string[];
  /** Human-readable truncation notes (also embedded in the prompt). */
  truncations: string[];
}

const clip = (text: string, max: number) => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)} [clipped]` : t;
};

export function buildAdvisorContext(input: AdvisorContextInput): AdvisorContext {
  const L = ADVISOR_LIMITS;
  const blocks: string[] = [];
  const sections: string[] = [];
  const truncations: string[] = [];
  const add = (section: string, label: string, body: string) => {
    sections.push(section);
    blocks.push(untrustedBlock(label, body));
  };
  const note = (text: string) => {
    truncations.push(text);
    return `\n[${text}]`;
  };
  const more = (what: string, shown: number, total: number) =>
    total > shown ? note(`${total - shown} more ${what} not shown`) : '';
  const clipText = (text: string, max: number, what: string) =>
    text.length > max
      ? `${text.slice(0, max)}${note(`${what} clipped: ${text.length - max} more characters not shown`)}`
      : text;

  // Confirmed claims grouped by source kind. Order within a group follows the order supplied (already ranked).
  const confirmed = input.claims.filter((c) => c.confirmed);
  const shownConfirmed = confirmed.slice(0, L.confirmedClaims);
  const claimLine = (c: AdvisorClaim, withId: boolean) => {
    const src = c.excerpt
      ? ` | source${c.sourceTitle ? ` "${clip(c.sourceTitle, 60)}"` : ''}: "${clip(c.excerpt, L.excerptChars)}"`
      : '';
    return `- ${withId ? `[${c.id}] ` : ''}${c.predicate} | ${clip(c.entityLabel, 120)}: ${clip(c.valueText, L.claimValueChars)}${src}`;
  };
  const grouped = GROUP_ORDER.map((g) => {
    const items = shownConfirmed.filter((c) => sourceGroupOf(c.sourceKind, c.sourceTitle) === g);
    return items.length
      ? `## ${ADVISOR_GROUP_LABEL[g]}\n${items.map((c) => claimLine(c, true)).join('\n')}`
      : '';
  }).filter(Boolean);
  add(
    'confirmed_claims',
    'confirmed candidate claims',
    `${grouped.length ? grouped.join('\n\n') : 'No confirmed claims are available for this candidate. Say so and ask the candidate to confirm facts before advising on fit.'}${more('confirmed claims', shownConfirmed.length, confirmed.length)}`,
  );

  const proposed = input.claims.filter((c) => !c.confirmed);
  if (proposed.length > 0) {
    const shown = proposed.slice(0, L.proposedClaims);
    add(
      'proposed_claims',
      'not confirmed - ask before using',
      `These items were extracted from the candidate's sources but are NOT confirmed. Do not state them as facts and do not cite them. Ask the candidate to confirm them if they matter.\n${shown
        .map(
          (c) =>
            `- (${ADVISOR_GROUP_LABEL[sourceGroupOf(c.sourceKind, c.sourceTitle)]}) ${claimLine(c, false).slice(2)}`,
        )
        .join('\n')}${more('unconfirmed claims', shown.length, proposed.length)}`,
    );
  }

  // Job posting, requirements with grades, research.
  const reqs = input.requirements.slice(0, L.requirements);
  const reqLines = reqs.map(
    (r) =>
      `- [${r.id}] (${r.priority}, weight ${r.weight}) ${clip(r.phrase, L.requirementChars)} => ${input.matchesRan ? r.grade : 'not graded yet'}${r.rationale && input.matchesRan ? ` - ${clip(r.rationale, L.rationaleChars)}` : ''}`,
  );
  add(
    'job_posting',
    'job posting',
    `Title: ${input.job.title}\nCompany: ${input.job.company}\nRequirements with match grades${input.matchesRan ? '' : ' (matching has not been run)'}:\n${reqLines.join('\n') || '(none extracted)'}${more('requirements', reqs.length, input.requirements.length)}\n\nPosting text:\n${clipText(input.job.postingText, L.postingChars, 'posting text')}`,
  );

  const research = input.research.slice(0, L.research);
  add(
    'company_research',
    'company research',
    research.length
      ? `${research.map((r) => `- ${clip(r, L.researchChars)}`).join('\n')}${more('research notes', research.length, input.research.length)}`
      : 'No company research is stored for this job.',
  );

  // Employer questions with limits, sensitivity and answer status.
  const qs = input.questions.slice(0, L.questions);
  add(
    'employer_questions',
    'employer application questions',
    qs.length
      ? `${qs
          .map(
            (q) =>
              `- Question ${q.position + 1} [${q.id}] (${q.type}${q.required ? ', required' : ''}${q.limit ? `, limit: ${q.limit}` : ''}${q.sensitive ? ', PERSONAL/SENSITIVE: the candidate answers this personally' : ''}) ${clip(q.text, L.questionChars)}\n  Answer status: ${q.answerStatus}${q.answerPreview ? ` - current answer: "${clip(q.answerPreview, L.answerChars)}"` : ''}`,
          )
          .join('\n')}${more('questions', qs.length, input.questions.length)}`
      : 'No employer questions have been added to this application yet.',
  );

  // Resume (employer-facing text with short block refs) and letter.
  if (input.resume) {
    const shown = input.resume.blocks.slice(0, L.resumeBlocks);
    add(
      'resume',
      'current resume text',
      `Resume: ${input.resume.title}\n${
        input.resume.editable
          ? 'Edits are available: reference blocks by their ref in documentEdits.'
          : 'This is the candidate master resume, shown read-only. Edits are NOT available here: do not output documentEdits.'
      }\n${shown
        .map((b) => `[${b.ref}]${b.locked ? ' (locked)' : ''} ${b.kind}: ${clip(b.text, L.blockChars)}`)
        .join('\n')}${more('resume blocks', shown.length, input.resume.blocks.length)}`,
    );
  } else {
    add(
      'resume',
      'current resume text',
      'No resume exists for this application yet. Edits are NOT available.',
    );
  }
  add(
    'letter',
    'current cover letter text',
    input.letterText?.trim()
      ? clipText(input.letterText.trim(), L.letterChars, 'letter')
      : 'No cover letter text exists yet.',
  );

  if (input.history.trim()) {
    add('history', 'recent conversation', input.history.slice(-L.historyChars));
  }
  return { blocks, sections, truncations };
}
