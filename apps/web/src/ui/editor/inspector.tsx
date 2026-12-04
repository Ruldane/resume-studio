'use client';

import {
  type ContentChange,
  checkDocument,
  type DocumentDiff,
  type DocumentFinding,
} from '@resume-studio/documents';
import { type AnyDocument, DocumentFont, ResumeStyle, type TemplateId } from '@resume-studio/domain';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  FileCheck2,
  History,
  Info,
  Palette,
  RotateCcw,
  Stamp,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';
import type { PreviewData } from './preview';
import { useEditor } from './store';

/* ───────────────────────────── Checks ───────────────────────────── */

const SEV_ICON = { blocker: AlertOctagon, warning: AlertTriangle, info: Info } as const;
const SEV_CLASS = { blocker: 'text-danger', warning: 'text-warning', info: 'text-muted' } as const;

export function ChecksPanel({ preview }: { preview: PreviewData | null }) {
  const doc = useEditor((s) => s.doc);
  const select = useEditor((s) => s.select);
  const findings = useMemo(() => (doc ? checkDocument(doc) : []), [doc]);
  const counts = { blocker: 0, warning: 0, info: 0 };
  for (const f of findings) counts[f.severity]++;
  const layout = [
    ...(preview?.warnings ?? []),
    ...(preview?.overflow ?? []).map((o) => o.message ?? 'Some content does not fit on the page.'),
  ];

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Deterministic checks of structure and layout. They never score the candidate; each one says what to
        fix.
      </p>
      <dl className="grid grid-cols-3 gap-2 text-center">
        {(['blocker', 'warning', 'info'] as const).map((s) => (
          <div key={s} className="sheet py-2">
            <dt className="eyebrow">
              {s === 'blocker' ? 'Blocking' : s === 'warning' ? 'Warnings' : 'Notes'}
            </dt>
            <dd className={`numeral text-xl ${counts[s] ? SEV_CLASS[s] : 'text-muted'}`}>{counts[s]}</dd>
          </div>
        ))}
      </dl>
      {findings.length === 0 && layout.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-success">
          <CheckCircle2 size={16} aria-hidden /> No structural issues found.
        </p>
      ) : (
        <ul className="space-y-1.5" aria-label="Findings">
          {findings.map((f) => (
            <FindingRow
              key={f.id}
              f={f}
              onLocate={() => select(f.blockId ?? f.entryId ?? f.sectionId ?? null)}
            />
          ))}
          {layout.map((w) => (
            <li key={w} className="flex gap-2 rounded-sm border hairline p-2 text-sm">
              <AlertTriangle size={15} className="mt-0.5 shrink-0 text-warning" aria-hidden />
              <span>
                <span className="eyebrow mr-1">Layout</span>
                {w}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function FindingRow({ f, onLocate }: { f: DocumentFinding; onLocate: () => void }) {
  const Icon = SEV_ICON[f.severity];
  const locatable = Boolean(f.blockId || f.entryId || f.sectionId);
  return (
    <li className="flex gap-2 rounded-sm border hairline p-2 text-sm">
      <Icon size={15} className={`mt-0.5 shrink-0 ${SEV_CLASS[f.severity]}`} aria-label={f.severity} />
      <span className="flex-1">{f.message}</span>
      {locatable && (
        <button type="button" className="btn btn-ghost btn-sm !px-1.5 text-accent" onClick={onLocate}>
          Locate <ArrowRight size={13} aria-hidden />
        </button>
      )}
    </li>
  );
}

/* ───────────────────────────── Design ───────────────────────────── */

const TEMPLATES: { id: TemplateId; name: string; note: string }[] = [
  { id: 'ledger', name: 'Ledger', note: 'Single column, ruled headings. Safest for parsers.' },
  { id: 'fieldnotes', name: 'Field Notes', note: 'Serif headings, generous rhythm. Single column.' },
  { id: 'index', name: 'Index', note: 'Compact dates in a margin gutter. Single column.' },
  { id: 'contour', name: 'Contour', note: 'Two columns with a side band. Check parsing on export.' },
];
const FONT_LABEL: Record<DocumentFont, string> = {
  'source-serif-4': 'Source Serif 4',
  'source-sans-3': 'Source Sans 3',
  'ibm-plex-sans': 'IBM Plex Sans',
  'ibm-plex-serif': 'IBM Plex Serif',
};

function TemplateThumb({ id }: { id: TemplateId }) {
  const two = id === 'contour';
  return (
    <svg viewBox="0 0 42 56" className="h-14 w-auto" aria-hidden>
      <rect width="42" height="56" fill="#fff" stroke="currentColor" strokeOpacity=".15" />
      {two && <rect x="0" y="0" width="13" height="56" fill="var(--color-accent)" fillOpacity=".12" />}
      <rect x={two ? 16 : 5} y="5" width="18" height="3" fill="currentColor" fillOpacity=".8" />
      {[14, 26, 38].map((y) => (
        <g key={y}>
          <rect
            x={two ? 16 : id === 'index' ? 13 : 5}
            y={y}
            width="10"
            height="1.6"
            fill="var(--color-accent)"
          />
          {id !== 'fieldnotes' && (
            <rect
              x={two ? 16 : 5}
              y={y + 2.6}
              width={two ? 21 : 32}
              height=".5"
              fill="currentColor"
              fillOpacity=".3"
            />
          )}
          {id === 'index' && (
            <rect x="5" y={y + 4} width="5" height="1" fill="currentColor" fillOpacity=".4" />
          )}
          <rect
            x={two ? 16 : id === 'index' ? 13 : 5}
            y={y + 4}
            width={two ? 20 : id === 'index' ? 24 : 32}
            height="1"
            fill="currentColor"
            fillOpacity=".35"
          />
          <rect
            x={two ? 16 : id === 'index' ? 13 : 5}
            y={y + 6.5}
            width={two ? 17 : id === 'index' ? 20 : 28}
            height="1"
            fill="currentColor"
            fillOpacity=".35"
          />
        </g>
      ))}
      {two &&
        [14, 20, 26].map((y) => (
          <rect key={y} x="3" y={y} width="7" height="1" fill="currentColor" fillOpacity=".35" />
        ))}
    </svg>
  );
}

export function DesignPanel() {
  const doc = useEditor((s) => s.doc);
  const documentId = useEditor((s) => s.documentId);
  const apply = useEditor((s) => s.apply);
  const [error, setError] = useState<string | null>(null);
  if (!doc) return null;
  const st = doc.style;
  const set = (patch: Partial<ResumeStyle>, key?: string) =>
    setError(
      apply(
        (d: AnyDocument) => ({ ...d, style: ResumeStyle.parse({ ...d.style, ...patch }) }),
        key && `style:${key}`,
      ),
    );

  return (
    <div className="space-y-5">
      <Link href={`/documents/${documentId}/design`} className="btn btn-outline w-full justify-center">
        <Palette size={16} aria-hidden /> Open the design atelier
      </Link>
      <fieldset>
        <legend className="label">Template</legend>
        <div className="grid grid-cols-2 gap-2">
          {TEMPLATES.map((t) => (
            <label
              key={t.id}
              className={`flex cursor-pointer gap-2 rounded-sm border p-2 text-ink transition-colors ${st.templateId === t.id ? 'border-accent bg-accent/5' : 'hairline hover:bg-canvas'}`}
            >
              <input
                type="radio"
                name="template"
                className="sr-only"
                checked={st.templateId === t.id}
                onChange={() => set({ templateId: t.id, columns: t.id === 'contour' ? 2 : 1 })}
              />
              <TemplateThumb id={t.id} />
              <span className="min-w-0">
                <span className="block text-sm font-semibold">{t.name}</span>
                <span className="block text-[11px] leading-snug text-muted">{t.note}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="label" htmlFor="st-paper">
            Paper
          </label>
          <select
            id="st-paper"
            className="field"
            value={st.paper}
            onChange={(e) => set({ paper: e.target.value as 'A4' | 'Letter' })}
          >
            <option value="A4">A4</option>
            <option value="Letter">US Letter</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="st-accent">
            Accent
          </label>
          <div className="flex gap-1.5">
            <input
              id="st-accent"
              type="color"
              className="h-9 w-10 rounded-sm border hairline"
              value={st.accentColor}
              onChange={(e) => set({ accentColor: e.target.value.toUpperCase() }, 'accent')}
            />
            <input
              aria-label="Accent hex"
              className="field numeral"
              value={st.accentColor}
              onChange={(e) =>
                /^#[0-9A-Fa-f]{6}$/.test(e.target.value) &&
                set({ accentColor: e.target.value.toUpperCase() }, 'accent')
              }
            />
          </div>
        </div>
        {(['headingFont', 'bodyFont'] as const).map((k) => (
          <div key={k}>
            <label className="label" htmlFor={`st-${k}`}>
              {k === 'headingFont' ? 'Heading font' : 'Body font'}
            </label>
            <select
              id={`st-${k}`}
              className="field"
              value={st[k]}
              onChange={(e) => set({ [k]: e.target.value } as Partial<ResumeStyle>)}
            >
              {DocumentFont.options.map((f) => (
                <option key={f} value={f}>
                  {FONT_LABEL[f]}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>

      <Slider
        label="Body size"
        unit="pt"
        min={8}
        max={14}
        step={0.5}
        value={st.fontSizePt}
        onChange={(v) => set({ fontSizePt: v }, 'size')}
      />
      <Slider
        label="Line height"
        min={1}
        max={1.8}
        step={0.02}
        value={st.lineHeight}
        onChange={(v) => set({ lineHeight: v }, 'lh')}
      />
      <Slider
        label="Section spacing"
        unit="mm"
        min={1}
        max={14}
        step={0.5}
        value={st.sectionSpacingMm}
        onChange={(v) => set({ sectionSpacingMm: v }, 'sp')}
      />
      <Slider
        label="Margins"
        unit="mm"
        min={8}
        max={40}
        step={1}
        value={st.marginsMm.top}
        onChange={(v) => set({ marginsMm: { top: v, right: v, bottom: v, left: v } }, 'margin')}
      />

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="label" htmlFor="st-case">
            Heading case
          </label>
          <select
            id="st-case"
            className="field"
            value={st.headingCase}
            onChange={(e) => set({ headingCase: e.target.value as ResumeStyle['headingCase'] })}
          >
            <option value="upper">UPPERCASE</option>
            <option value="title">Title Case</option>
            <option value="small-caps">Small caps</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="st-align">
            Header
          </label>
          <select
            id="st-align"
            className="field"
            value={st.headerAlign}
            onChange={(e) => set({ headerAlign: e.target.value as 'left' | 'center' })}
          >
            <option value="left">Left aligned</option>
            <option value="center">Centred</option>
          </select>
        </div>
      </div>
      <div className="flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={st.rules} onChange={(e) => set({ rules: e.target.checked })} />{' '}
          Section rules
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={st.pageNumbers}
            onChange={(e) => set({ pageNumbers: e.target.checked })}
          />{' '}
          Page numbers
        </label>
      </div>
      <Note>
        Length follows content. Nothing is cut to force a single page; reduce content deliberately if you want
        fewer pages.
      </Note>
      {error && <InlineError>{error}</InlineError>}
    </div>
  );
}

function Slider({
  label,
  unit,
  min,
  max,
  step,
  value,
  onChange,
}: {
  label: string;
  unit?: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (v: number) => void;
}) {
  const id = `sl-${label.replace(/\s+/g, '-').toLowerCase()}`;
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <label className="label" htmlFor={id}>
          {label}
        </label>
        <span className="numeral text-xs text-muted">
          {value}
          {unit}
        </span>
      </div>
      <input
        id={id}
        type="range"
        className="w-full accent-[var(--color-accent)]"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}

/* ───────────────────────────── History ───────────────────────────── */

interface VersionRow {
  id: string;
  versionNumber: number;
  reason: string;
  label: string | null;
  contentHash: string;
  createdAt: string;
}

function describeChange(c: ContentChange): string {
  switch (c.type) {
    case 'block_text_changed':
      return `Edited text in ${c.path}`;
    case 'block_added':
      return `Added a block in ${c.path}`;
    case 'block_removed':
      return `Removed a block from ${c.path}`;
    case 'block_moved':
      return `Moved a block from ${c.fromPath} to ${c.toPath}`;
    case 'entry_added':
      return `Added entry “${c.title}”`;
    case 'entry_removed':
      return `Removed entry “${c.title}”`;
    case 'entry_moved':
      return `Moved entry “${c.title}”`;
    case 'entry_field_changed':
      return `Changed ${c.field} of an entry`;
    case 'section_added':
      return `Added section “${c.label}”`;
    case 'section_removed':
      return `Removed section “${c.label}”`;
    case 'section_reordered':
      return `Reordered section “${c.label}”`;
    case 'section_renamed':
      return `Renamed section “${c.before}” to “${c.after}”`;
    case 'section_hidden_changed':
      return c.hidden ? 'Hid a section' : 'Showed a section';
    case 'header_field_changed':
      return `Changed contact ${c.field}`;
    case 'lock_changed':
      return `${c.locked ? 'Locked' : 'Unlocked'} a ${c.target}`;
    default:
      return c.type.replace(/_/g, ' ');
  }
}

export function HistoryPanel() {
  const documentId = useEditor((s) => s.documentId);
  const savedTick = useEditor((s) => s.savedTick);
  const flush = useEditor((s) => s.flush);
  const replaceFromServer = useEditor((s) => s.replaceFromServer);
  const [items, setItems] = useState<VersionRow[] | null>(null);
  const [diff, setDiff] = useState<{ v: VersionRow; d: DocumentDiff } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setItems((await api<{ items: VersionRow[] }>(`/documents/${documentId}/versions`)).items);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load versions.');
    }
  }, [documentId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload after saves
  useEffect(() => {
    void load();
  }, [load, savedTick]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted">
          Every approval and saved version is immutable. Restoring creates a new revision.
        </p>
        <button
          type="button"
          className="btn btn-outline btn-sm shrink-0"
          disabled={busy}
          onClick={() =>
            run(async () => {
              await flush();
              await api(`/documents/${documentId}/versions`, { body: { label: 'Saved version' } });
              await load();
            })
          }
        >
          <History size={14} aria-hidden /> Save version
        </button>
      </div>
      {error && <InlineError>{error}</InlineError>}
      <ol className="thread">
        {items?.map((v) => (
          <li key={v.id} className="thread-node">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-sm font-semibold">
                <span className="numeral text-muted">v{v.versionNumber}</span> {v.label ?? v.reason}
              </span>
              <time className="numeral shrink-0 text-[11px] text-muted" dateTime={v.createdAt}>
                {new Date(v.createdAt).toLocaleString('en-GB', {
                  day: 'numeric',
                  month: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </time>
            </div>
            <div className="mt-1 flex gap-1">
              <button
                type="button"
                className="btn btn-ghost btn-sm !px-1.5"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await flush();
                    setDiff({
                      v,
                      d: await api<DocumentDiff>(`/documents/${documentId}/compare?from=${v.id}`),
                    });
                  })
                }
              >
                Compare with draft
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm !px-1.5"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    if (!window.confirm(`Restore v${v.versionNumber}? Your current draft stays in history.`))
                      return;
                    await flush();
                    const r = await api<{ draftRevision: number; content: AnyDocument }>(
                      `/documents/${documentId}/restore`,
                      { body: { versionId: v.id } },
                    );
                    replaceFromServer(r.content, r.draftRevision, 'draft');
                    setDiff(null);
                  })
                }
              >
                <RotateCcw size={13} aria-hidden /> Restore
              </button>
            </div>
          </li>
        ))}
      </ol>
      {diff && (
        <section aria-label="Comparison" className="sheet p-3">
          <h3 className="eyebrow mb-2">v{diff.v.versionNumber} → current draft</h3>
          {!diff.d.hasChanges ? (
            <p className="text-sm text-muted">No differences.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {diff.d.contentChanges.map((c, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a version diff is a static, ordered list
                <li key={`${c.type}-${i}`}>
                  <span>{describeChange(c)}</span>
                  {c.type === 'block_text_changed' && (
                    <p className="mt-1 rounded-sm bg-canvas p-2 text-[13px] leading-relaxed">
                      {c.segments.map((s, j) =>
                        s.op === 'equal' ? (
                          // biome-ignore lint/suspicious/noArrayIndexKey: diff segments are static and ordered
                          <span key={j}>{s.text}</span>
                        ) : s.op === 'insert' ? (
                          // biome-ignore lint/suspicious/noArrayIndexKey: diff segments are static and ordered
                          <ins key={j} className="bg-success/15 text-success no-underline">
                            {s.text}
                          </ins>
                        ) : (
                          // biome-ignore lint/suspicious/noArrayIndexKey: diff segments are static and ordered
                          <del key={j} className="bg-danger/10 text-danger">
                            {s.text}
                          </del>
                        ),
                      )}
                    </p>
                  )}
                </li>
              ))}
              {diff.d.styleChanges.length > 0 && (
                <li className="text-muted">Design: {diff.d.styleChanges.map((s) => s.token).join(', ')}</li>
              )}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

/* ───────────────────────────── Approve & export ───────────────────────────── */

interface ParserReport {
  status: 'pass' | 'warn' | 'fail';
  recall?: number;
  failures?: string[];
  orderWarnings?: string[];
  disclaimer?: string;
  criticalMissing?: { label: string }[];
  warnings?: string[];
  pages?: number;
}
interface ArtifactRow {
  id: string;
  filename: string;
  fileType: string;
  approval: 'draft' | 'final';
  createdAt: string;
  sizeBytes: number;
  parserReport: ParserReport | null;
}

function ReportView({ r }: { r: ParserReport }) {
  const tone = r.status === 'pass' ? 'text-success' : r.status === 'warn' ? 'text-warning' : 'text-danger';
  return (
    <div className="sheet space-y-1.5 p-3 text-sm">
      <p className={`flex items-center gap-2 font-semibold ${tone}`}>
        <FileCheck2 size={15} aria-hidden /> Text verification:{' '}
        {r.status === 'pass' ? 'passed' : r.status === 'warn' ? 'passed with warnings' : 'failed'}
      </p>
      {typeof r.recall === 'number' && (
        <p className="text-muted">
          Extracted text recovered <span className="numeral text-ink">{(r.recall * 100).toFixed(1)}%</span> of
          the document’s words (threshold 98%).
        </p>
      )}
      {r.criticalMissing && r.criticalMissing.length > 0 && (
        <p className="text-danger">
          Missing after extraction: {r.criticalMissing.map((c) => c.label).join(', ')}
        </p>
      )}
      {[...(r.failures ?? []), ...(r.orderWarnings ?? []), ...(r.warnings ?? [])].map((w) => (
        <p key={w} className="text-muted">
          {w}
        </p>
      ))}
      <p className="text-[11px] text-muted">
        This checks that text survives extraction. It is not a prediction of any applicant tracking system’s
        decision.
      </p>
    </div>
  );
}

export function ExportPanel() {
  const documentId = useEditor((s) => s.documentId);
  const doc = useEditor((s) => s.doc);
  const status = useEditor((s) => s.status);
  const revision = useEditor((s) => s.revision);
  const save = useEditor((s) => s.save);
  const flush = useEditor((s) => s.flush);
  const savedTick = useEditor((s) => s.savedTick);
  const [format, setFormat] = useState<'pdf' | 'docx' | 'md' | 'txt' | 'json'>('pdf');
  const [company, setCompany] = useState('');
  const [role, setRole] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<ParserReport | null>(null);
  const [artifacts, setArtifacts] = useState<ArtifactRow[]>([]);
  const blockers = useMemo(
    () => (doc ? checkDocument(doc).filter((f) => f.severity === 'blocker').length : 0),
    [doc],
  );

  const loadArtifacts = useCallback(async () => {
    try {
      setArtifacts((await api<{ items: ArtifactRow[] }>(`/documents/${documentId}/artifacts`)).items);
    } catch {}
  }, [documentId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh when saved
  useEffect(() => {
    void loadArtifacts();
  }, [loadArtifacts, savedTick]);

  const fail = (e: unknown) => {
    if (e instanceof ApiError) {
      setError(e.message);
      const d = e.details as { report?: ParserReport } | undefined;
      if (d?.report) setReport(d.report);
    } else setError('Something went wrong.');
  };

  const approve = async () => {
    setBusy('approve');
    setError(null);
    setReport(null);
    try {
      await flush();
      const r = await api<{ versionId: string; report: ParserReport }>(`/documents/${documentId}/approve`, {
        body: { revision: useEditor.getState().revision },
      });
      setReport(r.report);
      useEditor.setState((s) => ({ status: 'approved', savedTick: s.savedTick + 1 }));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  const exportFile = async (final: boolean) => {
    setBusy(final ? 'final' : 'draft');
    setError(null);
    try {
      await flush();
      const r = await api<{ downloadUrl: string; report: ParserReport | null; filename: string }>(
        `/documents/${documentId}/export`,
        {
          body: { format, final, company: company || undefined, role: role || undefined },
        },
      );
      if (r.report) setReport(r.report);
      await loadArtifacts();
      const a = document.createElement('a');
      a.href = r.downloadUrl;
      a.download = r.filename;
      a.click();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  const approved = status === 'approved' && save === 'saved';
  return (
    <div className="space-y-5">
      <section className="space-y-2">
        <h3 className="eyebrow">Approval</h3>
        <p className="text-sm">
          {approved ? (
            <span className="stamp stamp-success">
              <Stamp size={13} aria-hidden /> Approved · revision {revision}
            </span>
          ) : (
            <span className="text-muted">
              Approval renders the real PDF, verifies its extracted text and freezes this exact revision. Any
              later edit returns the document to draft.
            </span>
          )}
        </p>
        {blockers > 0 && (
          <InlineError>{`${blockers} blocking ${blockers === 1 ? 'check' : 'checks'} must be resolved first (see Checks).`}</InlineError>
        )}
        <button
          type="button"
          className="btn btn-primary"
          disabled={!!busy || blockers > 0 || approved}
          onClick={approve}
        >
          <Stamp size={15} aria-hidden />{' '}
          {busy === 'approve' ? 'Rendering and verifying…' : approved ? 'Approved' : 'Approve this revision'}
        </button>
      </section>

      <section className="space-y-3">
        <h3 className="eyebrow">Export</h3>
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2">
            <label className="label" htmlFor="ex-format">
              Format
            </label>
            <select
              id="ex-format"
              className="field"
              value={format}
              onChange={(e) => setFormat(e.target.value as typeof format)}
            >
              <option value="pdf">PDF (verified text layer)</option>
              <option value="docx">Word (.docx)</option>
              <option value="md">Markdown</option>
              <option value="txt">Plain text</option>
              <option value="json">JSON (structured)</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="ex-company">
              Company (filename)
            </label>
            <input
              id="ex-company"
              className="field"
              value={company}
              maxLength={80}
              onChange={(e) => setCompany(e.target.value)}
            />
          </div>
          <div>
            <label className="label" htmlFor="ex-role">
              Role (filename)
            </label>
            <input
              id="ex-role"
              className="field"
              value={role}
              maxLength={80}
              onChange={(e) => setRole(e.target.value)}
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-accent"
            disabled={!!busy || !approved}
            onClick={() => exportFile(true)}
            title={approved ? '' : 'Approve this revision first'}
          >
            <Download size={15} aria-hidden /> {busy === 'final' ? 'Exporting…' : 'Export final'}
          </button>
          <button
            type="button"
            className="btn btn-outline"
            disabled={!!busy}
            onClick={() => exportFile(false)}
          >
            {busy === 'draft' ? 'Exporting…' : 'Export draft copy'}
          </button>
        </div>
        <p className="text-[12px] text-muted">
          Draft copies are labelled as drafts in their filename. Nothing is sent anywhere; files are only
          downloaded to this device.
        </p>
      </section>

      {error && <InlineError>{error}</InlineError>}
      {report && <ReportView r={report} />}

      {artifacts.length > 0 && (
        <section className="space-y-2">
          <h3 className="eyebrow">Files</h3>
          <ul className="divide-y divide-line text-sm">
            {artifacts.map((a) => (
              <li key={a.id} className="flex items-center gap-2 py-1.5">
                <span className={`stamp ${a.approval === 'final' ? 'stamp-success' : 'stamp-muted'}`}>
                  {a.approval}
                </span>
                <a
                  className="min-w-0 flex-1 truncate underline-offset-2 hover:underline"
                  href={`/api/v1/artifacts/${a.id}/download`}
                  download={a.filename}
                >
                  {a.filename}
                </a>
                <span className="numeral text-[11px] text-muted">
                  {Math.max(1, Math.round(a.sizeBytes / 1024))} KB
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
