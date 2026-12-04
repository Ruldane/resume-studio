import {
  type ContactFields,
  DEFAULT_STYLE,
  type DocumentBlock,
  type LetterDocument,
  type Locale,
  type ResumeDocument,
  type ResumeStyle,
  type SectionKind,
} from '@resume-studio/domain';
import { newLocalId } from './ids';
import { validateDocument } from './traverse';

const STARTER_SECTIONS: Array<{ kind: SectionKind; label: string }> = [
  { kind: 'experience', label: 'Experience' },
  { kind: 'projects', label: 'Projects' },
  { kind: 'skills', label: 'Skills' },
  { kind: 'education', label: 'Education' },
];

/**
 * A new resume with the candidate's contact header and empty starter sections
 * (Experience, Projects, Skills, Education). No content is invented.
 */
export function createEmptyResume(
  candidateId: string,
  header: ContactFields,
  options: { locale?: Locale; style?: ResumeStyle } = {},
): ResumeDocument {
  return validateDocument<ResumeDocument>({
    schemaVersion: 1,
    kind: 'resume',
    candidateId,
    locale: options.locale ?? 'en-US',
    header: structuredClone(header),
    headline: null,
    summary: [],
    sections: STARTER_SECTIONS.map((s, order) => ({
      id: newLocalId('sec'),
      kind: s.kind,
      label: s.label,
      order,
      entries: [],
      locked: false,
      hidden: false,
    })),
    style: structuredClone(options.style ?? DEFAULT_STYLE),
    sourceVersionIds: [],
  });
}

/** The line under the name of a resume made for one offer: the role and the company applied to. */
export function targetHeadlineText(role: string, company: string | null | undefined): string {
  const at = company?.trim();
  return `Application for ${role.trim()}${at ? ` at ${at}` : ''}`.slice(0, 300);
}

/**
 * The resume with its headline replaced by the target line. The line is locked, so tailoring runs keep it, and it
 * cites no claim: it states what the resume is for, not something about the candidate.
 */
export function withTargetHeadline(
  doc: ResumeDocument,
  role: string,
  company: string | null | undefined,
): ResumeDocument {
  const headline: DocumentBlock = {
    id: doc.headline?.id ?? newLocalId('blk'),
    kind: 'heading',
    text: targetHeadlineText(role, company),
    claimIds: [],
    requirementIds: [],
    locked: true,
  };
  return validateDocument<ResumeDocument>({ ...structuredClone(doc), headline });
}

/**
 * Prefix marking letter body blocks that are writing instructions, not content. Exports and the copilot
 * must treat any block starting with this prefix as unfinished (see {@link isDraftPrompt}).
 */
export const DRAFT_PROMPT_PREFIX = '[Draft prompt]';

export const LETTER_DRAFT_PROMPTS: readonly string[] = [
  `${DRAFT_PROMPT_PREFIX} Write your opening: name the role you are applying for and one specific, true reason this role and company interest you.`,
  `${DRAFT_PROMPT_PREFIX} Connect your most relevant experience to the role's key requirements. Use only facts from your confirmed profile; do not add metrics you cannot source.`,
  `${DRAFT_PROMPT_PREFIX} Add a second example (a project, responsibility or skill) that addresses another requirement, again drawn from your own evidence.`,
  `${DRAFT_PROMPT_PREFIX} Close by summarising what you would bring and inviting a conversation. Keep it brief.`,
];

export function isDraftPrompt(text: string): boolean {
  return text.trimStart().startsWith(DRAFT_PROMPT_PREFIX);
}

/**
 * A cover letter scaffold derived from a resume: same candidate, locale, sender contact and style. The
 * body contains clearly labelled draft prompts (instructions for the writer), never fabricated content.
 */
export function createLetterFromResume(
  resume: ResumeDocument,
  options: { company?: string; recipientName?: string; recipientTitle?: string; date?: string } = {},
): LetterDocument {
  const company = options.company?.trim() || undefined;
  const recipientName = options.recipientName?.trim() || undefined;
  const recipientTitle = options.recipientTitle?.trim() || undefined;
  const salutation = recipientName
    ? `Dear ${recipientName},`
    : company
      ? `Dear ${company} hiring team,`
      : 'Dear Hiring Manager,';
  const body: DocumentBlock[] = LETTER_DRAFT_PROMPTS.map((text) => ({
    id: newLocalId('blk'),
    kind: 'paragraph',
    text,
    claimIds: [],
    requirementIds: [],
    locked: false,
  }));
  const recipient: LetterDocument['recipient'] = {};
  if (recipientName) recipient.name = recipientName;
  if (recipientTitle) recipient.title = recipientTitle;
  if (company) recipient.company = company;
  const letter: LetterDocument = {
    schemaVersion: 1,
    kind: 'letter',
    candidateId: resume.candidateId,
    locale: resume.locale,
    sender: structuredClone(resume.header),
    recipient,
    salutation,
    body,
    closing: resume.locale === 'en-US' ? 'Sincerely,' : 'Kind regards,',
    signature: resume.header.fullName,
    style: structuredClone(resume.style),
  };
  if (options.date?.trim()) letter.date = options.date.trim();
  return validateDocument(letter);
}
