'use client';

import { TEMPLATE_CATALOG } from '@resume-studio/documents';
import type { ResumeStyle, TemplateId } from '@resume-studio/domain';
import { AlertTriangle, CircleCheck, GitCompareArrows, LoaderCircle, OctagonAlert } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';
import { type PageSize, PageThumb } from './page-thumb';

export interface PresetView {
  id: string;
  name: string;
  style: ResumeStyle;
}

interface VersionRow {
  id: string;
  versionNumber: number;
  label: string | null;
  reason: string;
  createdAt: string;
}

export type Source =
  | { type: 'current' }
  | { type: 'version'; versionId: string }
  | { type: 'template'; templateId: TemplateId }
  | { type: 'style'; style: ResumeStyle };

interface Candidate {
  key: string;
  label: string;
  hint: string;
  source: Source;
}

interface Entry {
  label: string;
  html: string;
  pages: number;
  pageSize: PageSize;
  wordCount: number;
  templateId: TemplateId;
  designWarnings: string[];
  layoutWarnings: string[];
  overflow: unknown[];
  evidence: { blocksWithClaims: number; blocks: number };
  parse: {
    status: 'pass' | 'warn' | 'fail';
    recall: number;
    expectedTokenCount: number;
    matchedTokenCount: number;
    criticalMissing: Array<{ label: string }>;
    orderWarnings: string[];
    warnings: string[];
    failures: string[];
  };
  delta: {
    pages: number;
    words: number;
    recall: number;
    evidenceLinkedBlocks: number;
    sameContentAsFirst: boolean;
    styleChanges: Array<{ token: string; before: unknown; after: unknown }>;
  } | null;
  wordDiff: string | null;
  source: Source;
}

const STATUS = {
  pass: { Icon: CircleCheck, label: 'Text extracts cleanly', cls: 'text-success' },
  warn: { Icon: AlertTriangle, label: 'Extracts with warnings', cls: 'text-warning' },
  fail: { Icon: OctagonAlert, label: 'Extraction check failed', cls: 'text-danger' },
} as const;

const sign = (n: number) => (n > 0 ? `+${n}` : String(n));

/**
 * Comparison contact sheet: 2 to 4 variants rendered with the same HTML renderer as the PDF, each with facts and
 * deltas against the first one. Never a score; every number shows what it counts.
 */
export function ContactSheet({
  documentId,
  presets,
  onUse,
}: {
  documentId: string;
  presets: PresetView[];
  /** Called with a template or preset variant; the atelier turns it into the working style. */
  onUse: (source: Source) => void;
}) {
  const uid = useId();
  const [versions, setVersions] = useState<VersionRow[]>([]);
  const [picked, setPicked] = useState<string[]>(['current', 'tpl:ledger', 'tpl:index']);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ items: VersionRow[] } | VersionRow[]>(`/documents/${documentId}/versions`)
      .then((r) => setVersions(Array.isArray(r) ? r : r.items))
      .catch(() => setVersions([]));
  }, [documentId]);

  const candidates: Candidate[] = [
    {
      key: 'current',
      label: 'Current draft',
      hint: 'What the editor holds now',
      source: { type: 'current' },
    },
    ...TEMPLATE_CATALOG.map<Candidate>((t) => ({
      key: `tpl:${t.id}`,
      label: `Template: ${t.name}`,
      hint: t.singleColumn ? 'Single column' : 'Two columns',
      source: { type: 'template', templateId: t.id },
    })),
    ...presets.map<Candidate>((p) => ({
      key: `preset:${p.id}`,
      label: `Preset: ${p.name}`,
      hint: 'Saved in this workspace',
      source: { type: 'style', style: p.style },
    })),
    ...versions.slice(0, 8).map<Candidate>((v) => ({
      key: `ver:${v.id}`,
      label: `Version ${v.versionNumber}${v.label ? `: ${v.label}` : ''}`,
      hint: new Date(v.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }),
      source: { type: 'version', versionId: v.id },
    })),
  ];

  function toggle(key: string) {
    setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : p.length >= 4 ? p : [...p, key]));
  }

  async function compare() {
    setBusy(true);
    setError(null);
    try {
      const chosen = picked.map((k) => candidates.find((c) => c.key === k)!).filter(Boolean);
      const res = await api<{ entries: Entry[] }>('/design/contact-sheet', {
        body: {
          documentId,
          variants: chosen.map((c) => ({ label: c.label, source: c.source })),
        },
      });
      setEntries(res.entries);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'The comparison could not be rendered.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <fieldset>
        <legend className="eyebrow">Pick 2 to 4 designs to compare</legend>
        <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
          {candidates.map((c) => {
            const on = picked.includes(c.key);
            const full = !on && picked.length >= 4;
            return (
              <li key={c.key}>
                <label
                  className={`flex min-h-[44px] items-center gap-2 rounded-sm border px-2.5 py-1.5 text-sm ${on ? 'border-accent bg-accent/5' : 'hairline'} ${full ? 'opacity-50' : 'cursor-pointer hover:bg-canvas'}`}
                >
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={full}
                    onChange={() => toggle(c.key)}
                    aria-describedby={`${uid}-${c.key}`}
                  />
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">{c.label}</span>
                    <span id={`${uid}-${c.key}`} className="block text-[11px] text-muted">
                      {c.hint}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || picked.length < 2}
            onClick={() => void compare()}
          >
            {busy ? (
              <LoaderCircle size={16} className="animate-spin" aria-hidden />
            ) : (
              <GitCompareArrows size={16} aria-hidden />
            )}
            Compare {picked.length} designs
          </button>
          <p className="text-xs text-muted" aria-live="polite">
            {picked.length < 2 ? 'Pick at least two.' : 'Each design is rendered and checked on the server.'}
          </p>
        </div>
      </fieldset>

      {error && <InlineError>{error}</InlineError>}
      {busy && !entries && <div className="skeleton h-56" aria-hidden />}

      {entries && (
        <section aria-label="Comparison results" className="grid gap-4 xl:grid-cols-2">
          {entries.map((e, i) => {
            const st = STATUS[e.parse.status];
            const warnings = [...new Set([...e.designWarnings, ...e.layoutWarnings, ...e.parse.warnings])];
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: one comparison result per slot, in order; two slots can share a label
              <article key={`${e.label}-${i}`} className="sheet space-y-3 p-3" aria-label={e.label}>
                <header className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="eyebrow">{i === 0 ? 'Baseline' : `Variant ${i + 1}`}</p>
                    <h3 className="truncate text-base font-semibold">{e.label}</h3>
                  </div>
                  <span className="stamp stamp-muted capitalize">{e.templateId}</span>
                </header>
                <div className="flex gap-2 overflow-x-auto pb-1 scroll-quiet">
                  {Array.from({ length: Math.min(e.pages, 2) }, (_, p) => (
                    <PageThumb
                      // biome-ignore lint/suspicious/noArrayIndexKey: fixed small page list
                      key={p}
                      html={e.html}
                      size={e.pageSize}
                      page={p}
                      width={170}
                      label={`${e.label}, page ${p + 1} of ${e.pages}`}
                    />
                  ))}
                  {e.pages > 2 && <span className="self-center text-xs text-muted">+{e.pages - 2} more</span>}
                </div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm sm:grid-cols-4">
                  <div>
                    <dt className="eyebrow">Pages</dt>
                    <dd className="numeral">
                      {e.pages}
                      {e.delta && e.delta.pages !== 0 && (
                        <span className="text-xs text-muted"> ({sign(e.delta.pages)})</span>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt className="eyebrow">Words</dt>
                    <dd className="numeral">
                      {e.wordCount}
                      {e.delta && e.delta.words !== 0 && (
                        <span className="text-xs text-muted"> ({sign(e.delta.words)})</span>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt className="eyebrow">Text recall</dt>
                    <dd className="numeral" title="Expected words found in the extracted PDF text">
                      {e.parse.matchedTokenCount}/{e.parse.expectedTokenCount}
                    </dd>
                  </div>
                  <div>
                    <dt className="eyebrow">Evidence-linked</dt>
                    <dd className="numeral" title="Content blocks that cite confirmed evidence">
                      {e.evidence.blocksWithClaims}/{e.evidence.blocks}
                      {e.delta && e.delta.evidenceLinkedBlocks !== 0 && (
                        <span className="text-xs text-muted"> ({sign(e.delta.evidenceLinkedBlocks)})</span>
                      )}
                    </dd>
                  </div>
                </dl>
                <p className={`flex items-center gap-1.5 text-sm ${st.cls}`}>
                  <st.Icon size={15} aria-hidden /> {st.label}
                  {e.overflow.length > 0 && <span className="text-danger"> · content overflows</span>}
                </p>
                {e.parse.criticalMissing.length > 0 && (
                  <p className="text-sm text-danger">
                    Missing in the extracted text: {e.parse.criticalMissing.map((m) => m.label).join(', ')}
                  </p>
                )}
                {warnings.length > 0 && (
                  <ul className="space-y-1 border-l-2 border-warning pl-3 text-xs text-muted">
                    {warnings.slice(0, 4).map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                )}
                {e.delta && (
                  <p className="text-xs text-muted">
                    {e.delta.sameContentAsFirst
                      ? 'Content is identical to the baseline; only the design differs.'
                      : 'Content differs from the baseline.'}{' '}
                    {e.delta.styleChanges.length > 0 &&
                      `Design changes: ${e.delta.styleChanges
                        .slice(0, 5)
                        .map((c) => c.token)
                        .join(', ')}${e.delta.styleChanges.length > 5 ? '…' : ''}.`}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  {e.source.type !== 'version' && (
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      onClick={() => onUse(e.source)}
                      disabled={e.source.type === 'current'}
                    >
                      Use this design
                    </button>
                  )}
                  {e.wordDiff && (
                    <a className="btn btn-ghost btn-sm" href={e.wordDiff} target="_blank" rel="noreferrer">
                      Word diff (JSON)
                    </a>
                  )}
                </div>
              </article>
            );
          })}
        </section>
      )}
      {entries && (
        <Note>
          Page counts, text recall and evidence links are facts about these exact renders. They are not a
          score and not a prediction of how any employer system will read the file.
        </Note>
      )}
    </div>
  );
}
