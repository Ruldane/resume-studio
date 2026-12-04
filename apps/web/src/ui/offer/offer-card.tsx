'use client';

import type { OfferCard as OfferCardData, OfferSkillRow, OfferSkillStatus } from '@resume-studio/services';
import {
  ArrowRightLeft,
  CircleCheck,
  CircleDashed,
  CircleHelp,
  CircleOff,
  ExternalLink,
  LoaderCircle,
  Play,
  Plus,
  TriangleAlert,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';
import { countGaps } from '@/ui/tremplin/format';
import { TremplinGapPlan } from '@/ui/tremplin/gap-plan';

const STATUS: Record<OfferSkillStatus, { icon: typeof CircleCheck; cls: string }> = {
  have_confirmed: { icon: CircleCheck, cls: 'stamp-success' },
  have_unconfirmed: { icon: CircleHelp, cls: 'stamp-warning' },
  transferable: { icon: ArrowRightLeft, cls: 'stamp-accent' },
  partial: { icon: CircleDashed, cls: 'stamp-warning' },
  conflicting: { icon: TriangleAlert, cls: 'stamp-copper' },
  missing: { icon: CircleOff, cls: 'stamp-danger' },
  not_matched: { icon: CircleDashed, cls: 'stamp-muted' },
};

const SUMMARY_ORDER: Array<[OfferSkillStatus, string]> = [
  ['have_confirmed', 'confirmed'],
  ['have_unconfirmed', 'unconfirmed'],
  ['transferable', 'transferable'],
  ['partial', 'partial'],
  ['conflicting', 'in conflict'],
  ['missing', 'missing'],
  ['not_matched', 'not matched yet'],
];

const MISSING_HINT: Record<NonNullable<OfferSkillRow['missingKind']>, string> = {
  confirmed_absent: 'You confirmed you do not have this.',
  no_evidence: 'Nothing in your evidence mentions it yet. That is not the same as not having it.',
};

export interface ExperienceOption {
  id: string;
  label: string;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="eyebrow">{label}</dt>
      <dd className="mt-0.5 break-words text-[15px]">{children}</dd>
    </div>
  );
}
const NotStated = () => <span className="text-muted">Not stated</span>;

export function OfferCard({
  card,
  experiences,
  canWrite,
}: {
  card: OfferCardData;
  experiences: ExperienceOption[];
  canWrite: boolean;
}) {
  const router = useRouter();
  const [openId, setOpenId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function runMatching() {
    setBusy(true);
    setError(null);
    try {
      await api(`/applications/${card.applicationId}/matches`, { body: {} });
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Matching failed.');
    } finally {
      setBusy(false);
    }
  }

  const { matrix, summary, facts, posting } = card;
  const groups = [
    { key: 'must', title: 'Must have', rows: matrix.rows.filter((r) => r.priority === 'must') },
    { key: 'nice', title: 'Nice to have', rows: matrix.rows.filter((r) => r.priority === 'nice') },
  ].filter((g) => g.rows.length > 0);

  return (
    <section aria-labelledby="offer-h" className="sheet mt-6 p-5 sm:p-6">
      <p className="eyebrow">Offer overview</p>
      <h2 id="offer-h" className="mt-1 text-[22px] font-semibold leading-tight">
        {card.company || 'Employer not stated'}
        <span className="font-normal text-muted"> · {card.title || 'Untitled role'}</span>
      </h2>

      <dl className="mt-4 grid gap-x-8 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        <Fact label="Company">{card.company || <NotStated />}</Fact>
        <Fact label="Job title">{card.title || <NotStated />}</Fact>
        <Fact label="Posting">
          {posting.kind === 'link' && posting.url ? (
            <a
              href={posting.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex max-w-full items-center gap-1 font-semibold text-accent underline underline-offset-2"
            >
              <span className="truncate">{posting.host}</span>
              <ExternalLink size={13} aria-hidden className="shrink-0" />
              <span className="sr-only">(opens the original posting in a new tab)</span>
            </a>
          ) : (
            <span>Pasted text</span>
          )}
        </Fact>
        <Fact label="Location">{facts.location ?? <NotStated />}</Fact>
        <Fact label="Work mode">{facts.workMode ?? <NotStated />}</Fact>
        <Fact label="Contract">{facts.contract ?? <NotStated />}</Fact>
        <Fact label="Seniority">{facts.seniority ?? <NotStated />}</Fact>
        {facts.salary && <Fact label="Salary stated">{facts.salary}</Fact>}
      </dl>

      <div className="mt-6 border-t hairline pt-4">
        <p className="eyebrow">{summary.label}</p>
        <p className="mt-1 text-sm text-muted">
          <span className="numeral">{summary.counts.total}</span> skill requirements:{' '}
          <span className="numeral">{summary.counts.must}</span> must have,{' '}
          <span className="numeral">{summary.counts.nice}</span> nice to have. Copied from the posting, not
          rewritten.
        </p>
        {summary.responsibilities.length > 0 && (
          <ul className="mt-2 max-w-[78ch] list-disc space-y-1 pl-5 text-[15px]">
            {summary.responsibilities.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )}
        {summary.moreResponsibilities > 0 && (
          <p className="mt-1 text-xs text-muted">
            +{summary.moreResponsibilities} more responsibilities in the posting below.
          </p>
        )}
      </div>

      <div className="mt-6 border-t hairline pt-4">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h3 className="text-[18px] font-semibold">Skills matrix</h3>
          {canWrite && !matrix.ran && matrix.rows.length > 0 && (
            <button type="button" className="btn btn-accent btn-sm" disabled={busy} onClick={runMatching}>
              {busy ? (
                <LoaderCircle size={15} className="animate-spin" aria-hidden />
              ) : (
                <Play size={15} aria-hidden />
              )}
              Match against evidence
            </button>
          )}
        </div>
        {matrix.rows.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No skill requirements were found in this posting.</p>
        ) : (
          <>
            {matrix.ran ? (
              <p className="mt-1 text-sm text-muted">
                {SUMMARY_ORDER.filter(([k]) => matrix.counts[k] > 0)
                  .map(([k, label]) => `${matrix.counts[k]} ${label}`)
                  .join(' · ')}
                . Based on your confirmed evidence only.
              </p>
            ) : (
              <div className="mt-2 max-w-[70ch]">
                <Note tone="info" title="Not matched yet">
                  Run matching to compare each requirement with your evidence. Nothing below is assumed until
                  then.
                </Note>
              </div>
            )}
            {matrix.stale && (
              <p className="mt-1 text-sm text-warning">
                Your evidence or the requirements changed since the last matching. Re-run it from the
                requirements list below.
              </p>
            )}
            <TremplinGapPlan
              candidateId={card.candidateId}
              applicationId={card.applicationId}
              gapCount={countGaps(matrix.rows)}
              canWrite={canWrite}
            />
            {error && (
              <div className="mt-2">
                <InlineError>{error}</InlineError>
              </div>
            )}
            <p className="sr-only" role="status" aria-live="polite">
              {message}
            </p>
            {message && (
              <p className="mt-2 text-sm font-semibold text-success" aria-hidden>
                {message}
              </p>
            )}
            {groups.map((g) => (
              <div key={g.key} className="mt-5">
                <h4 className="eyebrow">
                  {g.title} <span className="numeral">({g.rows.length})</span>
                </h4>
                <ul className="mt-1 divide-y divide-line border-y hairline">
                  {g.rows.map((row) => (
                    <SkillItem
                      key={row.requirementId}
                      row={row}
                      open={openId === row.requirementId}
                      onOpen={() => setOpenId(row.requirementId)}
                      onClose={() => setOpenId(null)}
                      onAdded={(m) => {
                        setOpenId(null);
                        setMessage(m);
                        router.refresh();
                      }}
                      applicationId={card.applicationId}
                      experiences={experiences}
                      canWrite={canWrite}
                    />
                  ))}
                </ul>
              </div>
            ))}
          </>
        )}
      </div>
    </section>
  );
}

function SkillItem({
  row,
  open,
  onOpen,
  onClose,
  onAdded,
  applicationId,
  experiences,
  canWrite,
}: {
  row: OfferSkillRow;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onAdded: (message: string) => void;
  applicationId: string;
  experiences: ExperienceOption[];
  canWrite: boolean;
}) {
  const s = STATUS[row.status];
  const Icon = s.icon;
  const formId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) trigger.current?.focus();
    wasOpen.current = open;
  }, [open]);
  const shown = row.evidence.slice(0, 3);

  return (
    <li className="py-3">
      <div className="grid gap-x-6 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div className="min-w-0">
          <p className="font-semibold leading-snug break-words">{row.phrase}</p>
          {row.canonical && row.canonical.toLowerCase() !== row.phrase.toLowerCase() && (
            <p className="text-xs text-muted">Read as: {row.canonical}</p>
          )}
          {row.missingKind && <p className="mt-1 text-sm text-muted">{MISSING_HINT[row.missingKind]}</p>}
          {row.status !== 'missing' && row.status !== 'not_matched' && (
            <p className="mt-1 text-sm text-muted">{row.rationale}</p>
          )}
          {shown.length > 0 && (
            <ul className="mt-2 space-y-1 text-xs">
              {shown.map((e) => (
                <li key={e.claimId} className="break-words">
                  <span className="font-semibold">{e.label}</span>
                  <span className="text-muted">
                    {' · '}
                    {e.assertionStatus}
                    {e.sources.length > 0 && ` · ${e.sources.map((x) => x.title).join(' + ')}`}
                  </span>
                </li>
              ))}
              {row.evidence.length > shown.length && (
                <li className="text-muted">+{row.evidence.length - shown.length} more</li>
              )}
            </ul>
          )}
        </div>
        <div className="flex flex-wrap items-start gap-2 sm:flex-col sm:items-end">
          <span className={`stamp ${s.cls}`}>
            <Icon size={11} aria-hidden /> {row.statusLabel}
          </span>
          {row.action?.kind === 'confirm' && (
            <Link href={row.action.href} className="btn btn-ghost btn-sm">
              Confirm in the evidence vault
            </Link>
          )}
          {row.action?.kind === 'add_skill' && canWrite && (
            <button
              ref={trigger}
              type="button"
              className="btn btn-ghost btn-sm"
              aria-expanded={open}
              aria-controls={formId}
              onClick={open ? onClose : onOpen}
            >
              <Plus size={14} aria-hidden /> Add this skill
            </button>
          )}
        </div>
      </div>
      {open && row.action?.kind === 'add_skill' && (
        <AddSkillForm
          id={formId}
          applicationId={applicationId}
          requirementId={row.requirementId}
          suggestedName={row.action.suggestedName}
          phrase={row.phrase}
          experiences={experiences}
          onCancel={onClose}
          onAdded={onAdded}
        />
      )}
    </li>
  );
}

function AddSkillForm({
  id,
  applicationId,
  requirementId,
  suggestedName,
  phrase,
  experiences,
  onCancel,
  onAdded,
}: {
  id: string;
  applicationId: string;
  requirementId: string;
  suggestedName: string;
  phrase: string;
  experiences: ExperienceOption[];
  onCancel: () => void;
  onAdded: (message: string) => void;
}) {
  const uid = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const [experienceId, setExperienceId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => nameRef.current?.focus(), []);

  async function submit(form: FormData) {
    setBusy(true);
    setError(null);
    try {
      const name = String(form.get('name') ?? '').trim();
      const how = String(form.get('how') ?? '').trim();
      const years = String(form.get('years') ?? '').trim();
      const level = String(form.get('level') ?? '');
      await api(`/applications/${applicationId}/offer/skills`, {
        body: {
          requirementId,
          name,
          ...(experienceId && { experienceId }),
          ...(experienceId && how && { how }),
          ...(level && { level }),
          ...(years && { years: Number(years) }),
        },
      });
      onAdded(`Added ${name} to your Profile and re-ran matching.`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not add the skill.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      id={id}
      action={submit}
      className="mt-3 grid gap-3 border-l-2 border-accent bg-accent-soft/40 p-4"
      aria-label={`Add the skill for: ${phrase}`}
    >
      <p className="text-sm">
        <strong>Only add what is true.</strong> This is saved in your own Profile as your statement and
        becomes a confirmed fact, exactly like any Profile edit. Resume Studio never adds it for you.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor={`${uid}-name`}>
            Skill, in your own words
          </label>
          <input
            ref={nameRef}
            id={`${uid}-name`}
            name="name"
            required
            maxLength={80}
            defaultValue={suggestedName}
            className="field"
          />
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-exp`}>
            Where did you use it? (optional)
          </label>
          <select
            id={`${uid}-exp`}
            className="field"
            value={experienceId}
            onChange={(e) => setExperienceId(e.target.value)}
          >
            <option value="">Not tied to a role</option>
            {experiences.map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div>
        <label className="label" htmlFor={`${uid}-how`}>
          How did you use it? (optional)
        </label>
        <textarea
          id={`${uid}-how`}
          name="how"
          rows={3}
          maxLength={600}
          disabled={!experienceId}
          aria-describedby={`${uid}-how-hint`}
          className="field"
          placeholder={experienceId ? 'One sentence in your own words.' : 'Choose a role first.'}
        />
        <p id={`${uid}-how-hint`} className="mt-1 text-xs text-muted">
          Saved as a bullet of that role in your Profile, exactly as you write it.
        </p>
      </div>
      {experiences.length === 0 && (
        <p className="text-xs text-muted">
          Your Profile has no experience entries yet, so the skill is added without a role.
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor={`${uid}-level`}>
            Level (optional)
          </label>
          <select id={`${uid}-level`} name="level" className="field" defaultValue="">
            <option value="">Not stated</option>
            <option value="beginner">Beginner</option>
            <option value="intermediate">Intermediate</option>
            <option value="advanced">Advanced</option>
            <option value="expert">Expert</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-years`}>
            Years (optional)
          </label>
          <input
            id={`${uid}-years`}
            name="years"
            type="number"
            min={0}
            max={60}
            step={0.5}
            className="field"
          />
        </div>
      </div>
      {error && <InlineError>{error}</InlineError>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
          {busy && <LoaderCircle size={14} className="animate-spin" aria-hidden />}
          Add to my Profile
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
          <X size={14} aria-hidden /> Cancel
        </button>
      </div>
    </form>
  );
}
