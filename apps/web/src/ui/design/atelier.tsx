'use client';

import {
  applySectionLayout,
  designParseWarnings,
  type SectionLayoutItem,
  sectionLayoutOf,
  styleDiff,
  templateStyle,
} from '@resume-studio/documents';
import type { AnyDocument, ResumeStyle } from '@resume-studio/domain';
import { ArrowLeft, CircleCheck, LoaderCircle, RotateCcw, Save } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { PaperTabs } from '@/ui/copilot/common';
import { InlineError, Note } from '@/ui/feedback';
import { ContactSheet, type PresetView, type Source } from './contact-sheet';
import { PresetsPanel } from './presets-panel';
import { ReconstructPanel } from './reconstruct-panel';
import { StyleControls } from './style-controls';

interface PreviewData {
  html: string;
  pages: number;
  warnings: string[];
  overflow: Array<{ blockId?: string; reason?: string }>;
  pageSize: { widthMm: number; heightMm: number };
  changes: Array<{ token: string; before: unknown; after: unknown }>;
}

const TABS = [
  { id: 'style', label: 'Style' },
  { id: 'compare', label: 'Contact sheet' },
  { id: 'reconstruct', label: 'Reconstruct' },
  { id: 'presets', label: 'Presets' },
] as const;
type TabId = (typeof TABS)[number]['id'];

const GAP_MM = 8;
const PX_PER_MM = 96 / 25.4;

export interface AtelierProps {
  documentId: string;
  candidateId: string;
  title: string;
  content: AnyDocument;
  revision: number;
  status: 'draft' | 'approved' | 'archived';
  canWrite: boolean;
}

/**
 * Design atelier: one document, every style token, live preview rendered by the same renderer as the PDF.
 * Style never changes content. Section order and visibility are layout only. Saving applies to the draft and
 * invalidates a previous approval of the old design.
 */
export function Atelier(p: AtelierProps) {
  const router = useRouter();
  const [tab, setTab] = useState<TabId>('style');
  const [saved, setSaved] = useState<{ content: AnyDocument; revision: number }>({
    content: p.content,
    revision: p.revision,
  });
  const [style, setStyle] = useState<ResumeStyle>(p.content.style);
  const resume = saved.content.kind === 'resume' ? saved.content : null;
  const [layout, setLayout] = useState<SectionLayoutItem[] | null>(resume ? sectionLayoutOf(resume) : null);
  const [presets, setPresets] = useState<PresetView[]>([]);
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [rendering, setRendering] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const req = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(0.6);

  const labels = useMemo(
    () => Object.fromEntries((resume?.sections ?? []).map((s) => [s.id, s.label])),
    [resume],
  );
  const baseLayout = useMemo(() => (resume ? sectionLayoutOf(resume) : null), [resume]);
  const styleChanges = useMemo(() => styleDiff(saved.content.style, style), [saved.content.style, style]);
  const layoutChanged = !!layout && JSON.stringify(layout) !== JSON.stringify(baseLayout);
  const dirty = styleChanges.length > 0 || layoutChanged;

  const loadPresets = useCallback(async () => {
    try {
      setPresets((await api<{ items: PresetView[] }>('/design/presets')).items);
    } catch {
      setPresets([]);
    }
  }, []);
  useEffect(() => {
    void loadPresets();
  }, [loadPresets]);

  // Debounced live preview. The previous render stays visible until the new one succeeds.
  useEffect(() => {
    const id = ++req.current;
    setRendering(true);
    const t = setTimeout(async () => {
      try {
        const d = await api<PreviewData>('/design/preview', {
          body: { documentId: p.documentId, style, ...(layout && { sections: layout }) },
        });
        if (id !== req.current) return;
        setPreview(d);
        setError(null);
      } catch (e) {
        if (id !== req.current) return;
        setError(e instanceof ApiError ? e.message : 'The preview could not be rendered.');
      } finally {
        if (id === req.current) setRendering(false);
      }
    }, 350);
    return () => clearTimeout(t);
  }, [p.documentId, style, layout]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const w = (preview?.pageSize.widthMm ?? 210) + 2 * GAP_MM;
      setFit(Math.max(0.3, Math.min(1.3, (el.clientWidth - 16) / (w * PX_PER_MM))));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [preview?.pageSize.widthMm]);

  async function apply() {
    setSaving(true);
    setError(null);
    try {
      let next: AnyDocument = { ...saved.content, style };
      if (layout && next.kind === 'resume') next = applySectionLayout(next, layout);
      const r = await api<{ draftRevision: number }>(`/documents/${p.documentId}`, {
        method: 'PATCH',
        body: { content: next, revision: saved.revision },
      });
      setSaved({ content: next, revision: r.draftRevision });
      setJustSaved(true);
      setTimeout(() => setJustSaved(false), 3000);
      router.refresh();
    } catch (e) {
      setError(
        e instanceof ApiError
          ? e.code === 'stale_revision'
            ? 'The document changed elsewhere. Reload the page to continue from the latest version.'
            : e.message
          : 'The design could not be saved.',
      );
    } finally {
      setSaving(false);
    }
  }

  function pickSource(source: Source) {
    if (source.type === 'template') setStyle((s) => templateStyle(s, source.templateId));
    else if (source.type === 'style') setStyle(source.style);
    setTab('style');
  }

  const warnings = [...new Set([...(preview?.warnings ?? []), ...designParseWarnings(style)])];
  const pageW = (preview?.pageSize.widthMm ?? 210) + 2 * GAP_MM;
  const totalH = GAP_MM + (preview?.pages ?? 1) * ((preview?.pageSize.heightMm ?? 297) + GAP_MM);

  return (
    <div className="mx-auto w-full max-w-[1400px] px-4 pb-24 pt-4 sm:px-6">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b hairline pb-3">
        <div className="min-w-0">
          <p className="eyebrow">Design atelier</p>
          <h1 className="font-display text-[28px] leading-[1.15]">{p.title}</h1>
          <p className="text-sm text-muted">
            Real content, real renderer. Changing the design never changes what the document says.
          </p>
        </div>
        <Link href={`/documents/${p.documentId}`} className="btn btn-ghost btn-sm">
          <ArrowLeft size={14} aria-hidden /> Back to the editor
        </Link>
      </header>

      <div className="mt-4 grid gap-6 lg:grid-cols-[minmax(340px,440px)_minmax(0,1fr)]">
        <div className="min-w-0">
          <PaperTabs tabs={TABS} active={tab} onChange={setTab} idPrefix="atelier">
            <div className="pt-4">
              {tab === 'style' && (
                <StyleControls
                  style={style}
                  onChange={setStyle}
                  layout={layout}
                  onLayout={setLayout}
                  sectionLabels={labels}
                />
              )}
              {tab === 'compare' && (
                <ContactSheet documentId={p.documentId} presets={presets} onUse={pickSource} />
              )}
              {tab === 'reconstruct' && (
                <ReconstructPanel
                  documentId={p.documentId}
                  candidateId={p.candidateId}
                  revision={saved.revision}
                  canWrite={p.canWrite}
                  onPreview={(patch) => setStyle((s) => ({ ...s, ...patch }) as ResumeStyle)}
                />
              )}
              {tab === 'presets' && (
                <PresetsPanel
                  presets={presets}
                  style={style}
                  canWrite={p.canWrite}
                  onApply={(s) => {
                    setStyle(s);
                    setTab('style');
                  }}
                  onChanged={() => void loadPresets()}
                />
              )}
            </div>
          </PaperTabs>
        </div>

        <section aria-label="Live preview" className="min-w-0 lg:sticky lg:top-4 lg:self-start">
          <div className="flex flex-wrap items-center gap-2 border-b hairline pb-2 text-xs">
            <span className="eyebrow">Paper</span>
            <span className="numeral text-muted" aria-live="polite">
              {preview ? `${preview.pages} ${preview.pages === 1 ? 'page' : 'pages'}` : '...'}
              {rendering && ' · rendering'}
            </span>
            <span className="ml-auto flex flex-wrap items-center gap-2">
              {dirty && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    setStyle(saved.content.style);
                    setLayout(baseLayout);
                  }}
                >
                  <RotateCcw size={14} aria-hidden /> Reset
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!p.canWrite || !dirty || saving}
                onClick={() => void apply()}
              >
                {saving ? (
                  <LoaderCircle size={14} className="animate-spin" aria-hidden />
                ) : (
                  <Save size={14} aria-hidden />
                )}
                Apply to document
              </button>
            </span>
          </div>
          <div aria-live="polite" className="mt-2 space-y-2">
            {justSaved && (
              <p className="flex items-center gap-1.5 text-sm text-success">
                <CircleCheck size={15} aria-hidden /> Design applied to the draft.
              </p>
            )}
            {error && <InlineError>{error}</InlineError>}
            {dirty && (
              <p className="text-xs text-muted">
                {styleChanges.length + (layoutChanged ? 1 : 0)} unsaved design{' '}
                {styleChanges.length + (layoutChanged ? 1 : 0) === 1 ? 'change' : 'changes'}
                {p.status === 'approved' && '. Applying it will require approving the document again.'}
              </p>
            )}
            {!p.canWrite && (
              <Note>Your account is read-only; you can explore designs but not apply them.</Note>
            )}
            {warnings.length > 0 && (
              <Note tone="warning" title="Design cautions">
                <ul className="list-disc pl-4">
                  {warnings.slice(0, 5).map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </Note>
            )}
            {preview && preview.overflow.length > 0 && (
              <Note tone="danger" title="Content does not fit">
                Some blocks are taller than a page and would be clipped. Change the density, margins or font
                size.
              </Note>
            )}
          </div>
          <section
            ref={box}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable region must be keyboard-focusable to scroll
            tabIndex={0}
            aria-label="Rendered page preview"
            className="desk-paper scroll-quiet relative mt-2 max-h-[78vh] min-h-[300px] overflow-auto"
          >
            {preview ? (
              <div
                className="relative mx-auto"
                style={{
                  width: pageW * PX_PER_MM * fit,
                  height: totalH * PX_PER_MM * fit,
                  opacity: rendering ? 0.8 : 1,
                  transition: 'opacity 160ms',
                }}
              >
                <iframe
                  title="Design preview, all pages"
                  sandbox=""
                  srcDoc={preview.html}
                  className="absolute left-0 top-0 block origin-top-left border-0"
                  style={{
                    width: pageW * PX_PER_MM,
                    height: totalH * PX_PER_MM,
                    transform: `scale(${fit})`,
                    background: 'transparent',
                  }}
                />
              </div>
            ) : (
              <div className="m-6 h-72 skeleton" aria-hidden />
            )}
          </section>
        </section>
      </div>
    </div>
  );
}
