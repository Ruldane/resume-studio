import type { ResumeDocument } from '@resume-studio/domain';
import { sortedSections } from './traverse';

/**
 * Mutates `doc` (callers pass a clone): moves `sectionId` to display index `toIndex`, stores sections in
 * display order and renumbers `order` to 0..n-1. Returns false when the section is missing or the index
 * is out of range.
 */
export function moveSectionInPlace(doc: ResumeDocument, sectionId: string, toIndex: number): boolean {
  const ordered = sortedSections(doc);
  const from = ordered.findIndex((s) => s.id === sectionId);
  if (from < 0 || toIndex < 0 || toIndex >= ordered.length) return false;
  const [moved] = ordered.splice(from, 1);
  ordered.splice(toIndex, 0, moved!);
  ordered.forEach((s, i) => {
    s.order = i;
  });
  doc.sections = ordered;
  return true;
}
