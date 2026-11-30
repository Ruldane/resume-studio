export interface ArtifactFilenameInput {
  candidateName: string;
  company?: string | undefined;
  role?: string | undefined;
  /** resume | letter | answers | packet, or any short custom label */
  kind: string;
  version: number;
  ext: string;
}

const KIND_LABELS: Record<string, string> = {
  resume: 'Resume',
  letter: 'Cover_Letter',
  cover_letter: 'Cover_Letter',
  answers: 'Application_Answers',
  packet: 'Application_Packet',
};

function part(s: string | undefined, max = 48): string {
  if (!s) return '';
  return s
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, max)
    .replace(/_+$/g, '');
}

/** Sanitised, user-editable default filename, e.g. `Avery_Lindqvist_Harbourline_Senior_AI_Engineer_Resume_v3.pdf`. */
export function artifactFilename(input: ArtifactFilenameInput): string {
  const kind = KIND_LABELS[input.kind] ?? (part(input.kind, 32) || 'Document');
  const version = Number.isFinite(input.version) && input.version > 0 ? Math.floor(input.version) : 1;
  const ext =
    input.ext
      .replace(/^\.+/, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 8) || 'bin';
  const parts = [
    part(input.candidateName) || 'Candidate',
    part(input.company),
    part(input.role),
    kind,
    `v${version}`,
  ].filter(Boolean);
  return `${parts.join('_').slice(0, 180)}.${ext}`;
}
