import type { AnyDocument, DocumentBlock, PartialDate, ResumeDocument } from '@resume-studio/domain';
import { isDraftPrompt } from './create';

export type FindingSeverity = 'blocker' | 'warning' | 'info';

/** A deterministic finding (SPEC §14.2 shape). Never a score; always actionable and located when possible. */
export interface DocumentFinding {
  id: string;
  severity: FindingSeverity;
  code:
    | 'draft_prompt_remaining'
    | 'missing_name'
    | 'missing_contact'
    | 'empty_block'
    | 'duplicate_text'
    | 'date_order'
    | 'missing_start_date'
    | 'missing_title'
    | 'empty_section'
    | 'insecure_link'
    | 'long_block';
  message: string;
  blockId?: string;
  entryId?: string;
  sectionId?: string;
}

const LONG_BLOCK_CHARS = 420;

/** Comparable value for ordering partial dates at their shared precision. `null` = cannot compare. */
function comparable(d: PartialDate | null | undefined, precision: 'year' | 'month'): number | null {
  if (!d || d.precision === 'unknown' || d.year === undefined) return null;
  if (precision === 'year') return d.year;
  if (d.month === undefined) return null;
  return d.year * 12 + (d.month - 1);
}

function endsBeforeStart(start: PartialDate | undefined, end: PartialDate | null | undefined): boolean {
  if (!start || !end) return false;
  const fine = (x: PartialDate) => x.precision === 'month' || x.precision === 'day';
  const p: 'year' | 'month' = fine(start) && fine(end) ? 'month' : 'year';
  const a = comparable(start, p);
  const b = comparable(end, p);
  return a !== null && b !== null && b < a;
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** Structural, deterministic checks over a resume or letter. Hidden sections are excluded (not exported). */
export function checkDocument(doc: AnyDocument): DocumentFinding[] {
  const out: DocumentFinding[] = [];
  const add = (f: Omit<DocumentFinding, 'id'>) => {
    const id = `${f.code}:${f.blockId ?? f.entryId ?? f.sectionId ?? 'doc'}`;
    if (!out.some((x) => x.id === id)) out.push({ id, ...f });
  };
  const header = doc.kind === 'resume' ? doc.header : doc.sender;

  if (!header.fullName.trim())
    add({ severity: 'blocker', code: 'missing_name', message: 'Add the candidate’s full name.' });
  if (!header.email && !header.phone) {
    add({
      severity: 'warning',
      code: 'missing_contact',
      message: 'Add an email address or phone number so recruiters can reply.',
    });
  }
  for (const l of header.links) {
    if (/^http:\/\//i.test(l.url)) {
      add({
        severity: 'warning',
        code: 'insecure_link',
        message: `The link “${l.label}” uses http://; prefer https://.`,
      });
    }
  }

  const seen = new Map<string, string>();
  const checkBlock = (b: DocumentBlock, ctx: { entryId?: string; sectionId?: string }) => {
    const text = b.text.trim();
    if (isDraftPrompt(text)) {
      add({
        severity: 'blocker',
        code: 'draft_prompt_remaining',
        message: 'Replace this draft prompt with real content or delete it.',
        blockId: b.id,
        ...ctx,
      });
      return;
    }
    if (!text) {
      add({
        severity: 'warning',
        code: 'empty_block',
        message: 'This block is empty; write it or delete it.',
        blockId: b.id,
        ...ctx,
      });
      return;
    }
    if (text.length > LONG_BLOCK_CHARS) {
      add({
        severity: 'info',
        code: 'long_block',
        message: 'This block is long; consider splitting it so each point carries one idea.',
        blockId: b.id,
        ...ctx,
      });
    }
    const key = norm(text);
    const first = seen.get(key);
    if (first)
      add({
        severity: 'warning',
        code: 'duplicate_text',
        message: 'This text repeats another block word for word.',
        blockId: b.id,
        ...ctx,
      });
    else seen.set(key, b.id);
  };

  if (doc.kind === 'letter') {
    for (const b of doc.body) checkBlock(b, {});
    return out;
  }

  const resume: ResumeDocument = doc;
  if (resume.headline) checkBlock(resume.headline, {});
  for (const b of resume.summary) checkBlock(b, {});
  for (const s of resume.sections) {
    if (s.hidden) continue;
    if (s.entries.length === 0) {
      add({
        severity: 'info',
        code: 'empty_section',
        message: `The section “${s.label.trim() || 'Untitled'}” has no entries.`,
        sectionId: s.id,
      });
    }
    for (const e of s.entries) {
      const ctx = { entryId: e.id, sectionId: s.id };
      if (!e.title.trim())
        add({ severity: 'warning', code: 'missing_title', message: 'This entry has no title.', ...ctx });
      if ((e.kind === 'experience' || e.kind === 'education') && !e.start) {
        add({
          severity: 'warning',
          code: 'missing_start_date',
          message: `Add a start date for “${e.title || 'this entry'}” (year only is fine).`,
          ...ctx,
        });
      }
      if (endsBeforeStart(e.start, e.end)) {
        add({
          severity: 'warning',
          code: 'date_order',
          message: `The end date of “${e.title || 'this entry'}” is before its start date.`,
          ...ctx,
        });
      }
      for (const b of [...e.description, ...e.bullets]) checkBlock(b, ctx);
    }
  }
  return out;
}

export function hasBlockingFindings(findings: DocumentFinding[]): boolean {
  return findings.some((f) => f.severity === 'blocker');
}
