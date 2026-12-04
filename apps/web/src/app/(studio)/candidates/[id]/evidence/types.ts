export interface SupportItem {
  spanId: string | null;
  snapshotId: string | null;
  sourceId: string | null;
  sourceTitle: string | null;
  sourceKind: string | null;
  relation: string;
  startOffset: number | null;
  endOffset: number | null;
  lineStart: number | null;
  path: string | null;
  excerpt: string;
}

export interface ClaimItem {
  id: string;
  entityKey: string;
  entityLabel: string;
  predicate: string;
  valueText: string;
  assertionStatus: 'proposed' | 'confirmed' | 'disputed' | 'rejected' | 'superseded';
  verification: string;
  revision: number;
  value: Record<string, unknown>;
  conflictWith: string[];
  supports: SupportItem[];
  /** Same fact found in another source, folded into this entry. */
  twinIds?: string[];
}

export interface SourceItem {
  id: string;
  kind: string;
  title: string;
  url: string | null;
  status: string;
  createdAt: string;
  claimCount: number;
  proposedCount: number;
}

export const PREDICATE_LABEL: Record<string, string> = {
  held_title: 'Title',
  employed_at: 'Employment',
  worked_on_project: 'Project',
  used_skill: 'Skill',
  achieved: 'Achievement',
  responsible_for: 'Responsibility',
  earned_degree: 'Education',
  holds_certification: 'Certification',
  speaks_language: 'Language',
  contact_detail: 'Contact or link',
  published: 'Publication',
  preference: 'Preference',
  other: 'Observation',
};

export const VERIFICATION_LABEL: Record<string, string> = {
  candidate_attested: 'Candidate-attested',
  document_supported: 'Document-supported',
  repository_observed: 'Repository-observed',
  independently_supported: 'Independently supported',
  inferred: 'Inferred',
  unknown: 'Unverified',
};

export const SOURCE_KIND_LABEL: Record<string, string> = {
  resume_pdf: 'CV · PDF',
  resume_docx: 'CV · DOCX',
  text_note: 'Text note',
  linkedin_export: 'LinkedIn export',
  linkedin_paste: 'LinkedIn paste',
  github_repository: 'GitHub repository',
  spoken_interview: 'Spoken interview',
  context_document: 'Context document',
  tremplin_learning: 'Tremplin learning record',
  manual_entry: 'Profile (self-declared)',
};
