import type {
  InterviewFields,
  InterviewFormat,
  InterviewKind,
  InterviewOutcome,
  InterviewStatus,
} from '@resume-studio/domain';

export { INTERVIEW_KIND_LABEL } from '@resume-studio/domain';

export interface LoggedInterview extends InterviewFields {
  id: string;
  applicationId: string;
  jobTitle: string;
  company: string;
  createdAt: string;
  updatedAt: string;
}

export const FORMAT_LABEL: Record<InterviewFormat, string> = {
  video: 'Video call',
  phone: 'Phone',
  onsite: 'On site',
  async: 'Async (recorded or written)',
  other: 'Other',
};

export const STATUS_LABEL: Record<InterviewStatus, { label: string; stamp: string }> = {
  planned: { label: 'Planned', stamp: 'stamp-accent' },
  done: { label: 'Done', stamp: 'stamp-success' },
  cancelled: { label: 'Cancelled', stamp: 'stamp-muted' },
  rescheduled: { label: 'Rescheduled', stamp: 'stamp-warning' },
  no_show: { label: 'Did not happen', stamp: 'stamp-muted' },
};

export const OUTCOME_LABEL: Record<InterviewOutcome, { label: string; stamp: string }> = {
  pending: { label: 'Waiting for news', stamp: 'stamp-muted' },
  passed: { label: 'Passed', stamp: 'stamp-success' },
  not_passed: { label: 'Not passed', stamp: 'stamp-danger' },
  unknown: { label: 'Unknown', stamp: 'stamp-muted' },
  withdrew: { label: 'I withdrew', stamp: 'stamp-copper' },
};

export const WENT_LABEL = { well: 'Went well', ok: 'So-so', poorly: 'Went poorly' } as const;

const pad = (n: number) => String(n).padStart(2, '0');

/** ISO time to the value of an `<input type="datetime-local">`, in the browser's time zone. */
export function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A datetime-local value to ISO 8601 with the browser's offset, e.g. 2026-12-11T14:00:00+01:00. */
export function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:00${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

export function whenLabel(iso: string | null): string {
  if (!iso) return 'No date yet';
  return new Date(iso).toLocaleString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** One item per non-empty line. */
export const lines = (text: string) =>
  text
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

/** "Name, role" per line, as typed in the form. */
export function parsePeople(text: string) {
  return lines(text).map((l) => {
    const [name, ...role] = l.split(',');
    return { name: (name ?? '').trim().slice(0, 120), role: role.join(',').trim().slice(0, 120) };
  });
}

export const kindTitle = (
  i: Pick<InterviewFields, 'kind' | 'title' | 'round'>,
  labels: Record<InterviewKind, string>,
) => `${i.round ? `Round ${i.round} · ` : ''}${i.title || labels[i.kind]}`;
