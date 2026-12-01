'use client';

import {
  formatMonthYear,
  PROFILE_SECTION_LABELS,
  type ProfileCertification,
  type ProfileDocument,
  type ProfileEducation,
  type ProfileExperience,
  type ProfileLanguage,
  type ProfileLink,
  type ProfileProject,
  type ProfileSection,
  type ProfileSkill,
} from '@resume-studio/domain';
import {
  ArrowDown,
  ArrowUp,
  GitBranch,
  Link2,
  LoaderCircle,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, useId, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';
import { ImportDialog, type Mode } from '../evidence/import-dialog';

export interface ProfileViewData {
  revision: number;
  displayName: string;
  headline: string | null;
  profile: ProfileDocument;
  recognisedSkills: Record<string, string>;
  claimCounts: { confirmed: number; retired: number };
}

type Entry = { id: string } & Record<string, unknown>;
type Op =
  | { op: 'header'; header: Record<string, unknown> }
  | { op: 'upsert'; section: ProfileSection; entry: Record<string, unknown> }
  | { op: 'delete'; section: ProfileSection; id: string }
  | { op: 'reorder'; section: ProfileSection; ids: string[] };

const SECTIONS: ProfileSection[] = [
  'links',
  'experience',
  'education',
  'skills',
  'certifications',
  'projects',
  'languages',
];

const SINGULAR: Record<ProfileSection, string> = {
  links: 'link',
  experience: 'experience',
  education: 'education',
  skills: 'skill',
  certifications: 'certification',
  projects: 'project',
  languages: 'language',
};

const EMPTY_TEXT: Record<ProfileSection, string> = {
  links: 'Add your GitHub, LinkedIn, portfolio or personal website.',
  experience: 'Add the roles you have held, with the skills you used in each.',
  education: 'Add degrees and other formal education.',
  skills: 'Add skills in your own words, for example "LangChain". They are matched to job requirements.',
  certifications: 'Add certifications with the issuer and date.',
  projects: 'Add projects you built, with a link and the skills they used.',
  languages: 'Add the languages you speak and your level.',
};

const LINK_KIND_LABEL: Record<string, string> = {
  github: 'GitHub',
  linkedin: 'LinkedIn',
  portfolio: 'Portfolio',
  website: 'Personal website',
  other: 'Other',
};
const LEVEL_LABEL: Record<string, string> = {
  beginner: 'Beginner',
  intermediate: 'Intermediate',
  advanced: 'Advanced',
  expert: 'Expert',
};

const splitComma = (v: string) =>
  v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
const splitLines = (v: string) =>
  v
    .split('\n')
    .map((s) => s.replace(/^[-•*]\s*/, '').trim())
    .filter(Boolean);
const joinDot = (parts: Array<string | undefined | null | false>) => parts.filter(Boolean).join(' · ');
const isHttp = (u: string) => /^https?:\/\//i.test(u);

function entryName(section: ProfileSection, e: Entry): string {
  switch (section) {
    case 'links':
      return String(e.label || LINK_KIND_LABEL[String(e.kind)] || e.url);
    case 'experience':
      return `${e.title} at ${e.company}`;
    case 'education':
      return `${e.degree}, ${e.institution}`;
    case 'skills':
    case 'certifications':
    case 'projects':
      return String(e.name);
    case 'languages':
      return String(e.language);
  }
}

// ───────────────────────────── small form helpers ─────────────────────────────

function Text({
  label,
  name,
  defaultValue,
  required,
  placeholder,
  hint,
  pattern,
  maxLength,
  type = 'text',
  disabled,
  list,
  inputMode,
  step,
  min,
  max,
}: {
  label: string;
  name: string;
  defaultValue?: string | number;
  required?: boolean;
  placeholder?: string;
  hint?: string;
  pattern?: string;
  maxLength?: number;
  type?: string;
  disabled?: boolean;
  list?: string;
  inputMode?: 'numeric' | 'text' | 'url';
  step?: string;
  min?: number;
  max?: number;
}) {
  const id = useId();
  return (
    <div>
      <label className="label" htmlFor={id}>
        {label}
        {required && <span className="text-danger"> *</span>}
      </label>
      <input
        id={id}
        name={name}
        type={type}
        className="field"
        defaultValue={defaultValue}
        required={required}
        placeholder={placeholder}
        pattern={pattern}
        maxLength={maxLength}
        disabled={disabled}
        list={list}
        inputMode={inputMode}
        step={step}
        min={min}
        max={max}
        aria-describedby={hint ? `${id}-hint` : undefined}
      />
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-xs text-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

function Area({
  label,
  name,
  defaultValue,
  rows = 4,
  hint,
  maxLength,
}: {
  label: string;
  name: string;
  defaultValue?: string;
  rows?: number;
  hint?: string;
  maxLength?: number;
}) {
  const id = useId();
  return (
    <div>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <textarea
        id={id}
        name={name}
        rows={rows}
        maxLength={maxLength}
        defaultValue={defaultValue}
        className="field resize-y"
        aria-describedby={hint ? `${id}-hint` : undefined}
      />
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-xs text-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

/** Moves focus into a form when it opens (a stable callback ref runs once, on mount). */
function focusFirstField(form: HTMLFormElement | null) {
  form?.querySelector<HTMLElement>('input:not([disabled]), select, textarea')?.focus();
}

const MONTH_PATTERN = '\\d{4}(-(0[1-9]|1[0-2]))?';
const MONTH_HINT = 'YYYY or YYYY-MM, for example 2021-03.';

// ───────────────────────────── entry forms ─────────────────────────────

function EntryForm({
  section,
  entry,
  experiences,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  section: ProfileSection;
  entry?: Entry;
  experiences: ProfileExperience[];
  busy: boolean;
  error: string | null;
  onSubmit: (entry: Record<string, unknown>) => void;
  onCancel: () => void;
}) {
  const [current, setCurrent] = useState(Boolean(entry?.current));
  const g = (k: string) => entry?.[k] as string | undefined;
  const list = (k: string) => (entry?.[k] as string[] | undefined) ?? [];

  function build(f: FormData): Record<string, unknown> {
    const s = (k: string) => String(f.get(k) ?? '').trim();
    const opt = (k: string) => s(k) || undefined;
    const base = entry ? { id: entry.id } : {};
    switch (section) {
      case 'links':
        return { ...base, kind: s('kind'), label: s('label'), url: s('url') };
      case 'experience':
        return {
          ...base,
          company: s('company'),
          title: s('title'),
          location: opt('location'),
          start: s('start'),
          current: f.get('current') === 'on',
          end: f.get('current') === 'on' ? undefined : opt('end'),
          bullets: splitLines(s('bullets')),
          skills: splitComma(s('skills')),
        };
      case 'education':
        return {
          ...base,
          institution: s('institution'),
          degree: s('degree'),
          field: opt('field'),
          start: opt('start'),
          end: opt('end'),
          details: opt('details'),
        };
      case 'skills':
        return {
          ...base,
          name: s('name'),
          level: opt('level'),
          years: s('years') === '' ? undefined : Number(s('years')),
          usedIn: f.getAll('usedIn').map(String),
        };
      case 'certifications':
        return { ...base, name: s('name'), issuer: opt('issuer'), date: opt('date'), url: opt('url') };
      case 'projects':
        return {
          ...base,
          name: s('name'),
          url: opt('url'),
          description: opt('description'),
          skills: splitComma(s('skills')),
        };
      case 'languages':
        return { ...base, language: s('language'), proficiency: opt('proficiency') };
    }
  }

  const label = `${entry ? 'Edit' : 'Add'} ${SINGULAR[section]}`;
  return (
    <form
      ref={focusFirstField}
      aria-label={label}
      action={(f) => onSubmit(build(f))}
      className="grid gap-4 border-l-2 border-accent bg-surface pl-4 pr-3 py-4 sm:grid-cols-2"
    >
      {section === 'links' && (
        <>
          <div>
            <label className="label" htmlFor="pf-kind">
              Type
            </label>
            <select id="pf-kind" name="kind" className="field" defaultValue={g('kind') ?? 'github'}>
              {Object.entries(LINK_KIND_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <Text
            label="Label (optional)"
            name="label"
            defaultValue={g('label')}
            maxLength={80}
            placeholder="e.g. My GitHub"
          />
          <div className="sm:col-span-2">
            <Text
              label="URL"
              name="url"
              type="url"
              required
              defaultValue={g('url')}
              maxLength={2048}
              placeholder="https://github.com/your-name"
              hint="Must start with https:// or http://. Nothing is fetched from this link unless you choose to import it."
            />
          </div>
        </>
      )}

      {section === 'experience' && (
        <>
          <Text label="Job title" name="title" required defaultValue={g('title')} maxLength={160} />
          <Text label="Company" name="company" required defaultValue={g('company')} maxLength={160} />
          <Text label="Location" name="location" defaultValue={g('location')} maxLength={160} />
          <div />
          <Text
            label="Start"
            name="start"
            required
            defaultValue={g('start')}
            pattern={MONTH_PATTERN}
            placeholder="2021-03"
            hint={MONTH_HINT}
            inputMode="numeric"
          />
          <div>
            <Text
              label="End"
              name="end"
              defaultValue={g('end')}
              pattern={MONTH_PATTERN}
              placeholder="2024-06"
              disabled={current}
              hint={current ? 'Not needed for a current role.' : MONTH_HINT}
              inputMode="numeric"
            />
            <label className="mt-2 flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                name="current"
                checked={current}
                onChange={(ev) => setCurrent(ev.target.checked)}
              />
              I currently work here
            </label>
          </div>
          <div className="sm:col-span-2">
            <Area
              label="What you did"
              name="bullets"
              rows={5}
              defaultValue={list('bullets').join('\n')}
              hint="One achievement or responsibility per line, in your own words. Only state what is true."
            />
          </div>
          <div className="sm:col-span-2">
            <Text
              label="Skills used"
              name="skills"
              defaultValue={list('skills').join(', ')}
              hint="Comma-separated, for example: Python, LangChain, Terraform."
            />
          </div>
        </>
      )}

      {section === 'education' && (
        <>
          <Text label="Degree or program" name="degree" required defaultValue={g('degree')} maxLength={200} />
          <Text
            label="Institution"
            name="institution"
            required
            defaultValue={g('institution')}
            maxLength={200}
          />
          <Text label="Field of study" name="field" defaultValue={g('field')} maxLength={200} />
          <div />
          <Text
            label="Start"
            name="start"
            defaultValue={g('start')}
            pattern={MONTH_PATTERN}
            hint={MONTH_HINT}
            inputMode="numeric"
          />
          <Text
            label="End"
            name="end"
            defaultValue={g('end')}
            pattern={MONTH_PATTERN}
            hint={MONTH_HINT}
            inputMode="numeric"
          />
          <div className="sm:col-span-2">
            <Area
              label="Details (optional)"
              name="details"
              rows={3}
              defaultValue={g('details')}
              maxLength={1000}
            />
          </div>
        </>
      )}

      {section === 'skills' && (
        <>
          <div className="sm:col-span-2">
            <Text
              label="Skill"
              name="name"
              required
              defaultValue={g('name')}
              maxLength={80}
              hint="Any wording works, for example LangChain. It is kept exactly as you write it."
            />
          </div>
          <div>
            <label className="label" htmlFor="pf-level">
              Level (optional)
            </label>
            <select id="pf-level" name="level" className="field" defaultValue={g('level') ?? ''}>
              <option value="">Not stated</option>
              {Object.entries(LEVEL_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <Text
            label="Years of experience (optional)"
            name="years"
            type="number"
            defaultValue={entry?.years as number | undefined}
            step="0.5"
            min={0}
            max={60}
          />
          {experiences.length > 0 && (
            <fieldset className="sm:col-span-2">
              <legend className="label">Where you used it (optional)</legend>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {experiences.map((x) => (
                  <label key={x.id} className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      name="usedIn"
                      value={x.id}
                      className="mt-1"
                      defaultChecked={list('usedIn').includes(x.id)}
                    />
                    <span>
                      {x.title}, {x.company}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
        </>
      )}

      {section === 'certifications' && (
        <>
          <div className="sm:col-span-2">
            <Text label="Certification" name="name" required defaultValue={g('name')} maxLength={200} />
          </div>
          <Text label="Issuing organization" name="issuer" defaultValue={g('issuer')} maxLength={160} />
          <Text
            label="Date"
            name="date"
            defaultValue={g('date')}
            pattern={MONTH_PATTERN}
            hint={MONTH_HINT}
            inputMode="numeric"
          />
          <div className="sm:col-span-2">
            <Text
              label="Credential URL (optional)"
              name="url"
              type="url"
              defaultValue={g('url')}
              maxLength={2048}
              placeholder="https://"
            />
          </div>
        </>
      )}

      {section === 'projects' && (
        <>
          <Text label="Project name" name="name" required defaultValue={g('name')} maxLength={160} />
          <Text
            label="URL (optional)"
            name="url"
            type="url"
            defaultValue={g('url')}
            maxLength={2048}
            placeholder="https://"
          />
          <div className="sm:col-span-2">
            <Area
              label="Description"
              name="description"
              rows={4}
              defaultValue={g('description')}
              maxLength={2000}
            />
          </div>
          <div className="sm:col-span-2">
            <Text
              label="Skills used"
              name="skills"
              defaultValue={list('skills').join(', ')}
              hint="Comma-separated."
            />
          </div>
        </>
      )}

      {section === 'languages' && (
        <>
          <Text label="Language" name="language" required defaultValue={g('language')} maxLength={60} />
          <Text
            label="Proficiency"
            name="proficiency"
            defaultValue={g('proficiency')}
            maxLength={60}
            list="pf-levels"
            placeholder="e.g. Native or bilingual"
          />
          <datalist id="pf-levels">
            <option value="Native or bilingual" />
            <option value="Full professional" />
            <option value="Professional working" />
            <option value="Limited working" />
            <option value="Elementary" />
          </datalist>
        </>
      )}

      {error && (
        <div className="sm:col-span-2">
          <InlineError>{error}</InlineError>
        </div>
      )}
      <div className="sm:col-span-2 flex flex-wrap justify-end gap-2">
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy && <LoaderCircle size={16} className="animate-spin" aria-hidden />} Save {SINGULAR[section]}
        </button>
      </div>
    </form>
  );
}

// ───────────────────────────── entry summaries ─────────────────────────────

function ExternalLink({ url, children }: { url: string; children?: ReactNode }) {
  if (!isHttp(url)) return <span className="break-all">{url}</span>;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="break-all underline underline-offset-4 hover:text-accent"
    >
      {children ?? url}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

function Summary({ section, entry, view }: { section: ProfileSection; entry: Entry; view: ProfileViewData }) {
  switch (section) {
    case 'links': {
      const l = entry as unknown as ProfileLink;
      return (
        <>
          <p className="font-semibold">
            {l.label || LINK_KIND_LABEL[l.kind]}{' '}
            <span className="stamp stamp-muted ml-1">{LINK_KIND_LABEL[l.kind]}</span>
          </p>
          <p className="text-sm text-muted">
            <ExternalLink url={l.url} />
          </p>
        </>
      );
    }
    case 'experience': {
      const x = entry as unknown as ProfileExperience;
      return (
        <>
          <p className="numeral text-xs text-muted">
            {formatMonthYear(x.start)} – {x.current ? 'Present' : formatMonthYear(x.end)}
            {x.location && ` · ${x.location}`}
          </p>
          <h3 className="mt-0.5 text-[18px] font-semibold">{x.title}</h3>
          <p className="text-sm text-muted">{x.company}</p>
          {x.bullets.length > 0 && (
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
              {x.bullets.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          )}
          {x.skills.length > 0 && (
            <p className="mt-2 text-sm">
              <span className="eyebrow mr-2">Skills used</span>
              {x.skills.join(', ')}
            </p>
          )}
        </>
      );
    }
    case 'education': {
      const x = entry as unknown as ProfileEducation;
      const dates = [formatMonthYear(x.start), formatMonthYear(x.end)].filter(Boolean).join(' – ');
      return (
        <>
          {dates && <p className="numeral text-xs text-muted">{dates}</p>}
          <h3 className="mt-0.5 text-[18px] font-semibold">
            {x.degree}
            {x.field && `, ${x.field}`}
          </h3>
          <p className="text-sm text-muted">{x.institution}</p>
          {x.details && <p className="mt-1 text-sm">{x.details}</p>}
        </>
      );
    }
    case 'skills': {
      const x = entry as unknown as ProfileSkill;
      const where = x.usedIn
        .map((id) => view.profile.experience.find((e) => e.id === id))
        .filter((e): e is ProfileExperience => Boolean(e));
      const recognised = view.recognisedSkills[x.id];
      return (
        <>
          <p className="font-semibold">
            {x.name}
            {(x.level || x.years !== undefined) && (
              <span className="ml-2 text-sm font-normal text-muted">
                {joinDot([x.level && LEVEL_LABEL[x.level], x.years !== undefined && `${x.years} years`])}
              </span>
            )}
          </p>
          {recognised && recognised.toLowerCase() !== x.name.toLowerCase() && (
            <p className="text-xs text-muted">Matched to the skill "{recognised}" in job requirements.</p>
          )}
          {where.length > 0 && (
            <p className="text-sm text-muted">Used at {where.map((w) => w.company).join(', ')}</p>
          )}
        </>
      );
    }
    case 'certifications': {
      const x = entry as unknown as ProfileCertification;
      return (
        <>
          <p className="font-semibold">{x.name}</p>
          <p className="text-sm text-muted">
            {joinDot([x.issuer, x.date && formatMonthYear(x.date)])}
            {x.url && (
              <>
                {x.issuer || x.date ? ' · ' : ''}
                <ExternalLink url={x.url}>Credential</ExternalLink>
              </>
            )}
          </p>
        </>
      );
    }
    case 'projects': {
      const x = entry as unknown as ProfileProject;
      return (
        <>
          <p className="font-semibold">{x.name}</p>
          {x.description && <p className="text-sm">{x.description}</p>}
          {x.url && (
            <p className="text-sm text-muted">
              <ExternalLink url={x.url} />
            </p>
          )}
          {x.skills.length > 0 && (
            <p className="text-sm text-muted">
              <span className="eyebrow mr-2">Skills</span>
              {x.skills.join(', ')}
            </p>
          )}
        </>
      );
    }
    case 'languages': {
      const x = entry as unknown as ProfileLanguage;
      return (
        <p className="font-semibold">
          {x.language}
          {x.proficiency && <span className="ml-2 text-sm font-normal text-muted">{x.proficiency}</span>}
        </p>
      );
    }
  }
}

// ───────────────────────────── editor ─────────────────────────────

export function ProfileEditor({
  candidateId,
  initial,
  fallbackLocation,
  canWrite,
  isDemo,
}: {
  candidateId: string;
  initial: ProfileViewData;
  fallbackLocation?: string;
  canWrite: boolean;
  isDemo: boolean;
}) {
  const [view, setView] = useState(initial);
  const [editing, setEditing] = useState<{ section: ProfileSection; id: string | 'new' } | 'header' | null>(
    null,
  );
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [status, setStatus] = useState('');
  const [importer, setImporter] = useState<{ mode: Mode; url: string } | null>(null);

  const { profile } = view;
  const location = profile.header.location ?? fallbackLocation;
  const focusLater = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.focus());

  async function commit(ops: Op[], message: string, focusId?: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const next = await api<ProfileViewData & { displayName: string; headline: string | null }>(
        `/candidates/${candidateId}/profile`,
        {
          method: 'PATCH',
          headers: { 'if-match': `"${view.revision}"` },
          body: { ops },
        },
      );
      setView(next);
      setStale(false);
      setStatus(message);
      setEditing(null);
      setConfirmDelete(null);
      if (focusId) focusLater(focusId);
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'stale_revision') setStale(true);
      setError(e instanceof ApiError ? e.message : 'Could not save. Nothing was changed.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function reload() {
    setBusy(true);
    try {
      const next = await api<ProfileViewData>(`/candidates/${candidateId}/profile`);
      setView(next);
      setStale(false);
      setError(null);
      setEditing(null);
      setStatus('Profile reloaded with the latest saved version.');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not reload the profile.');
    } finally {
      setBusy(false);
    }
  }

  const list = (s: ProfileSection) => profile[s] as unknown as Entry[];

  function move(section: ProfileSection, index: number, dir: -1 | 1) {
    const ids = list(section).map((e) => e.id);
    const to = index + dir;
    if (to < 0 || to >= ids.length) return;
    [ids[index], ids[to]] = [ids[to]!, ids[index]!];
    const name = entryName(section, list(section)[index]!);
    void commit(
      [{ op: 'reorder', section, ids }],
      `Moved ${name} ${dir < 0 ? 'up' : 'down'}.`,
      `move-${dir < 0 ? 'up' : 'down'}-${list(section)[index]!.id}`,
    );
  }

  const hasEvidence = view.claimCounts.confirmed > 0;

  return (
    <div>
      {/* ── masthead ── */}
      <header className="border-b hairline pb-6">
        <p className="eyebrow">Profile {isDemo && '· synthetic'}</p>
        {editing === 'header' ? (
          <form
            ref={focusFirstField}
            aria-label="Edit profile header"
            action={(f) => {
              const s = (k: string) => String(f.get(k) ?? '').trim();
              void commit(
                [
                  {
                    op: 'header',
                    header: {
                      displayName: s('displayName'),
                      headline: s('headline') || null,
                      location: s('location') || null,
                      about: s('about') || null,
                    },
                  },
                ],
                'Header saved.',
                'edit-header',
              );
            }}
            className="mt-3 grid gap-4 sm:grid-cols-2"
          >
            <Text
              label="Full name"
              name="displayName"
              required
              defaultValue={view.displayName}
              maxLength={160}
            />
            <Text
              label="Headline"
              name="headline"
              defaultValue={view.headline ?? ''}
              maxLength={240}
              placeholder="e.g. Backend engineer moving into applied AI"
            />
            <Text label="Location" name="location" defaultValue={location ?? ''} maxLength={160} />
            <div className="sm:col-span-2">
              <Area
                label="About"
                name="about"
                rows={5}
                maxLength={3000}
                defaultValue={profile.header.about}
                hint="A short summary in your own words. It is stored on your profile but is not turned into evidence claims."
              />
            </div>
            {error && (
              <div className="sm:col-span-2">
                <InlineError>{error}</InlineError>
              </div>
            )}
            <div className="sm:col-span-2 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setEditing(null);
                  setError(null);
                  focusLater('edit-header');
                }}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy && <LoaderCircle size={16} className="animate-spin" aria-hidden />} Save header
              </button>
            </div>
          </form>
        ) : (
          <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <h1 className="text-[36px] sm:text-[48px] leading-[1.04] font-semibold">{view.displayName}</h1>
              {view.headline && (
                <p className="mt-2 text-lg text-muted font-display italic">{view.headline}</p>
              )}
              {location && (
                <p className="mt-3 flex items-center gap-1.5 text-sm text-muted">
                  <MapPin size={14} aria-hidden /> {location}
                </p>
              )}
              {profile.header.about && (
                <p className="mt-4 max-w-[68ch] whitespace-pre-line text-[15px] leading-relaxed">
                  {profile.header.about}
                </p>
              )}
              {!view.headline && !location && !profile.header.about && canWrite && (
                <p className="mt-3 text-sm text-muted max-w-[60ch]">
                  Add a headline, your location and a short summary. Then fill in your experience, skills and
                  links below.
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {canWrite && (
                <button
                  id="edit-header"
                  type="button"
                  className="btn btn-outline"
                  onClick={() => {
                    setEditing('header');
                    setError(null);
                  }}
                >
                  <Pencil size={15} aria-hidden /> Edit header
                </button>
              )}
              <Link href={`/candidates/${candidateId}/evidence`} className="btn btn-ghost">
                Evidence vault
              </Link>
            </div>
          </div>
        )}
        <nav aria-label="Profile sections" className="mt-5 flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {SECTIONS.map((s) => (
            <a
              key={s}
              href={`#sec-${s}`}
              className="text-muted underline-offset-4 hover:text-ink hover:underline"
            >
              {PROFILE_SECTION_LABELS[s]}
              <span className="numeral ml-1 text-xs">{list(s).length}</span>
            </a>
          ))}
        </nav>
      </header>

      <div className="mt-5 grid gap-3">
        <Note tone="info" title="This is your own statement">
          {hasEvidence ? (
            <>
              Everything you save here becomes confirmed, candidate-attested evidence (
              {view.claimCounts.confirmed} fact{view.claimCounts.confirmed === 1 ? '' : 's'} so far) that
              tailoring, matching and the advisor can use. Only write what is true. Editing or deleting an
              entry updates or retires its evidence; facts from other sources are never touched.
            </>
          ) : (
            <>
              Everything you save here becomes confirmed, candidate-attested evidence that tailoring, matching
              and the advisor can use. Only write what is true. Facts from other sources are never touched.
            </>
          )}
        </Note>
        {stale && (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-3 border-l-2 border-warning pl-3 py-1 text-sm"
          >
            <span>
              This profile was changed elsewhere (another tab or an agent). Reload to see the latest version
              before editing again.
            </span>
            <button type="button" className="btn btn-outline btn-sm" onClick={reload} disabled={busy}>
              <RefreshCw size={14} aria-hidden /> Reload latest
            </button>
          </div>
        )}
        {!canWrite && (
          <Note tone="warning" title="Read-only">
            Your role cannot edit this profile.
          </Note>
        )}
        {error && editing === null && <InlineError>{error}</InlineError>}
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {status}
      </p>

      {/* ── sections ── */}
      {SECTIONS.map((section) => {
        const entries = list(section);
        const adding = typeof editing === 'object' && editing?.section === section && editing.id === 'new';
        return (
          <section
            key={section}
            id={`sec-${section}`}
            aria-labelledby={`h-${section}`}
            className="mt-10 scroll-mt-20"
          >
            <div className="flex flex-wrap items-end justify-between gap-3 border-b hairline pb-2">
              <h2 id={`h-${section}`} className="text-[24px] font-semibold">
                {PROFILE_SECTION_LABELS[section]}
              </h2>
              {canWrite && !adding && (
                <button
                  id={`add-${section}`}
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => {
                    setEditing({ section, id: 'new' });
                    setError(null);
                    setConfirmDelete(null);
                  }}
                >
                  <Plus size={15} aria-hidden /> Add {SINGULAR[section]}
                </button>
              )}
            </div>

            {adding && (
              <div className="mt-4">
                <EntryForm
                  section={section}
                  experiences={profile.experience}
                  busy={busy}
                  error={error}
                  onCancel={() => {
                    setEditing(null);
                    setError(null);
                    focusLater(`add-${section}`);
                  }}
                  onSubmit={(entry) =>
                    commit(
                      [{ op: 'upsert', section, entry }],
                      `${SINGULAR[section]} added.`,
                      `add-${section}`,
                    )
                  }
                />
              </div>
            )}

            {entries.length === 0 && !adding ? (
              <p className="py-5 text-sm text-muted">{EMPTY_TEXT[section]}</p>
            ) : (
              <ul className="divide-y divide-line">
                {entries.map((entry, i) => {
                  const isEditing =
                    typeof editing === 'object' && editing?.section === section && editing.id === entry.id;
                  const name = entryName(section, entry);
                  return (
                    <li key={entry.id} className="py-4">
                      {isEditing ? (
                        <EntryForm
                          section={section}
                          entry={entry}
                          experiences={profile.experience}
                          busy={busy}
                          error={error}
                          onCancel={() => {
                            setEditing(null);
                            setError(null);
                            focusLater(`edit-${entry.id}`);
                          }}
                          onSubmit={(next) =>
                            commit(
                              [{ op: 'upsert', section, entry: next }],
                              `${name} saved.`,
                              `edit-${entry.id}`,
                            )
                          }
                        />
                      ) : (
                        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
                          <div className="min-w-0">
                            <Summary section={section} entry={entry} view={view} />
                            {section === 'links' && canWrite && (
                              <p className="mt-2 flex flex-wrap gap-2">
                                {entry.kind === 'github' && (
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    onClick={() =>
                                      setImporter({ mode: 'github', url: githubSeed(String(entry.url)) })
                                    }
                                  >
                                    <GitBranch size={14} aria-hidden /> Import from GitHub
                                  </button>
                                )}
                                {entry.kind === 'linkedin' && (
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    onClick={() => setImporter({ mode: 'linkedin', url: '' })}
                                  >
                                    <Link2 size={14} aria-hidden /> Import LinkedIn export or paste
                                  </button>
                                )}
                              </p>
                            )}
                          </div>
                          {canWrite && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              {confirmDelete === entry.id ? (
                                <>
                                  <span className="text-xs text-muted max-w-[28ch]">
                                    Delete {name}? Its evidence is retired.
                                  </span>
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    onClick={() => {
                                      setConfirmDelete(null);
                                      focusLater(`delete-${entry.id}`);
                                    }}
                                  >
                                    Keep
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-danger btn-sm"
                                    disabled={busy}
                                    onClick={() =>
                                      commit(
                                        [{ op: 'delete', section, id: entry.id }],
                                        `${name} deleted.`,
                                        `add-${section}`,
                                      )
                                    }
                                  >
                                    {busy && <LoaderCircle size={14} className="animate-spin" aria-hidden />}{' '}
                                    Delete entry
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    id={`move-up-${entry.id}`}
                                    type="button"
                                    className="btn btn-ghost btn-icon btn-sm"
                                    aria-label={`Move ${name} up`}
                                    disabled={i === 0 || busy}
                                    onClick={() => move(section, i, -1)}
                                  >
                                    <ArrowUp size={16} aria-hidden />
                                  </button>
                                  <button
                                    id={`move-down-${entry.id}`}
                                    type="button"
                                    className="btn btn-ghost btn-icon btn-sm"
                                    aria-label={`Move ${name} down`}
                                    disabled={i === entries.length - 1 || busy}
                                    onClick={() => move(section, i, 1)}
                                  >
                                    <ArrowDown size={16} aria-hidden />
                                  </button>
                                  <button
                                    id={`edit-${entry.id}`}
                                    type="button"
                                    className="btn btn-outline btn-sm"
                                    aria-label={`Edit ${name}`}
                                    onClick={() => {
                                      setEditing({ section, id: entry.id });
                                      setError(null);
                                    }}
                                  >
                                    <Pencil size={14} aria-hidden /> Edit
                                  </button>
                                  <button
                                    id={`delete-${entry.id}`}
                                    type="button"
                                    className="btn btn-ghost btn-icon btn-sm"
                                    aria-label={`Delete ${name}`}
                                    onClick={() => setConfirmDelete(entry.id)}
                                  >
                                    <Trash2 size={16} aria-hidden />
                                  </button>
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}

      <ImportDialog
        candidateId={candidateId}
        open={importer !== null}
        initialMode={importer?.mode ?? 'paste'}
        initialGithubUrl={importer?.url ?? ''}
        onClose={() => setImporter(null)}
        onImported={() => setStatus('Source imported. Review the proposed facts in the evidence vault.')}
      />
    </div>
  );
}

/** A repository URL is used as is; a profile URL such as github.com/name is completed by the user. */
function githubSeed(url: string): string {
  try {
    const u = new URL(url);
    const segs = u.pathname.split('/').filter(Boolean);
    if (u.hostname.toLowerCase() === 'github.com' && segs.length >= 2)
      return `https://github.com/${segs[0]}/${segs[1]}`;
    if (u.hostname.toLowerCase() === 'github.com' && segs.length === 1)
      return `https://github.com/${segs[0]}/`;
  } catch {
    // fall through
  }
  return '';
}
