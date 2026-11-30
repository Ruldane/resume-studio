'use client';

import { checkDocument } from '@resume-studio/documents';
import type { AnyDocument } from '@resume-studio/domain';
import {
  CloudOff,
  Loader2,
  PanelRightClose,
  PanelRightOpen,
  Redo2,
  TriangleAlert,
  Undo2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { ChecksPanel, DesignPanel, ExportPanel, HistoryPanel } from './inspector';
import { LedgerPanel, ReviewPanel } from './intel-panels';
import { Outline } from './outline';
import { Preview, type PreviewData } from './preview';
import { ReviewTray, useProposals } from './review-tray';
import { discardLocalDraft, readLocalDraft, useEditor } from './store';

type InspectorTab = 'changes' | 'checks' | 'review' | 'ledger' | 'design' | 'history' | 'export';
const TAB_IDS: InspectorTab[] = ['changes', 'checks', 'review', 'ledger', 'design', 'history', 'export'];
type Pane = 'edit' | 'paper' | 'review';

export interface WorkbenchProps {
  documentId: string;
  candidateId: string;
  /** Set for tailored resumes: scopes keyword coverage to that application. */
  applicationId?: string | null;
  title: string;
  kind: 'resume' | 'letter';
  content: AnyDocument;
  revision: number;
  status: 'draft' | 'approved' | 'archived';
  candidateName: string;
  isMaster: boolean;
}

function SaveRibbon() {
  const save = useEditor((s) => s.save);
  const saveError = useEditor((s) => s.saveError);
  const lastSavedAt = useEditor((s) => s.lastSavedAt);
  const revision = useEditor((s) => s.revision);
  const status = useEditor((s) => s.status);
  const label =
    save === 'saving'
      ? 'Saving…'
      : save === 'dirty'
        ? 'Unsaved changes'
        : save === 'offline'
          ? 'Offline — kept on this device'
          : save === 'conflict'
            ? 'Conflict'
            : save === 'error'
              ? 'Not saved'
              : lastSavedAt
                ? `Saved ${new Date(lastSavedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
                : 'All changes saved';
  const Icon =
    save === 'saving'
      ? Loader2
      : save === 'offline'
        ? CloudOff
        : save === 'conflict' || save === 'error'
          ? TriangleAlert
          : null;
  return (
    <div
      className="flex items-center gap-3 border-t hairline bg-canvas px-3 py-1.5 font-mono text-[11px] text-muted"
      role="status"
      aria-live="polite"
    >
      <span
        className={`flex items-center gap-1.5 ${save === 'conflict' || save === 'error' ? 'text-danger' : ''}`}
      >
        {Icon && <Icon size={12} className={save === 'saving' ? 'animate-spin' : ''} aria-hidden />}
        {label}
      </span>
      {saveError && save !== 'saved' && <span className="hidden truncate md:inline">· {saveError}</span>}
      <span className="ml-auto">rev {revision}</span>
      <span className={status === 'approved' ? 'text-success' : ''}>
        {status === 'approved' ? 'approved' : 'draft'}
      </span>
    </div>
  );
}

function TitleField({ documentId, initial }: { documentId: string; initial: string }) {
  const [title, setTitle] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const commit = async () => {
    const t = title.trim();
    if (!t || t === saved) return setTitle(saved);
    try {
      await api(`/documents/${documentId}`, { method: 'PATCH', body: { title: t } });
      setSaved(t);
    } catch {
      setTitle(saved);
    }
  };
  return (
    <input
      aria-label="Document title"
      className="min-w-0 flex-1 truncate rounded-sm bg-transparent px-1 font-display text-[19px] font-semibold hover:bg-canvas focus:bg-surface focus:outline-2 focus:outline-accent"
      value={title}
      maxLength={160}
      onChange={(e) => setTitle(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

export function Workbench(p: WorkbenchProps) {
  const init = useEditor((s) => s.init);
  const ready = useEditor((s) => s.documentId === p.documentId && s.doc !== null);
  const undo = useEditor((s) => s.undo);
  const redo = useEditor((s) => s.redo);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const save = useEditor((s) => s.save);
  const flush = useEditor((s) => s.flush);
  const doc = useEditor((s) => s.doc);
  const [tab, setTabState] = useState<InspectorTab>('checks');
  const [tabChosen, setTabChosen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const proposals = useProposals(p.documentId);
  const pendingCount = (proposals.items ?? []).filter((x) => x.status === 'pending').length;
  const setTab = useCallback((t: InspectorTab) => {
    setTabChosen(true);
    setTabState(t);
  }, []);
  const [pane, setPane] = useState<Pane>('edit');
  const [drawer, setDrawer] = useState(false);
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [recovery, setRecovery] = useState<{ doc: AnyDocument; at: number } | null>(null);
  const onData = useCallback((d: PreviewData) => setPreview(d), []);

  useEffect(() => {
    init({ documentId: p.documentId, doc: p.content, revision: p.revision, status: p.status });
    const local = readLocalDraft(p.documentId);
    if (local && local.revision === p.revision) setRecovery({ doc: local.doc, at: local.at });
    else if (local) discardLocalDraft(p.documentId);
  }, [init, p.documentId, p.content, p.revision, p.status]);

  // Deep link: /documents/:id?tab=changes (used by the run timeline).
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const n = q.get('notice');
    if (n === 'no_provider' || n === 'forked') setNotice(n);
    const t = q.get('tab') as InspectorTab | null;
    if (t && TAB_IDS.includes(t)) {
      setTabChosen(true);
      setTabState(t);
      if (window.matchMedia('(max-width: 1023px)').matches) setPane('review');
    }
  }, []);

  // Open on the review tray when changes are waiting, unless the user already picked a tab.
  useEffect(() => {
    if (!tabChosen && pendingCount > 0) setTabState('changes');
  }, [pendingCount, tabChosen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      if (k === 's') {
        e.preventDefault();
        void flush();
      } else if (k === 'z' && !e.shiftKey && !(e.target as HTMLElement).closest('input,textarea')) {
        e.preventDefault();
        undo();
      } else if ((k === 'z' && e.shiftKey) || k === 'y') {
        if ((e.target as HTMLElement).closest('input,textarea')) return;
        e.preventDefault();
        redo();
      }
    };
    const onLeave = (e: BeforeUnloadEvent) => {
      const s = useEditor.getState().save;
      if (s === 'dirty' || s === 'saving' || s === 'offline') e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('beforeunload', onLeave);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', onLeave);
      void useEditor.getState().flush();
    };
  }, [flush, undo, redo]);

  const blockers = useMemo(
    () => (doc ? checkDocument(doc).filter((f) => f.severity === 'blocker').length : 0),
    [doc],
  );

  if (!ready) return <div className="m-8 h-40 skeleton" />;

  const tabs: { id: InspectorTab; label: string; badge?: number }[] = [
    { id: 'changes', label: 'Changes', badge: pendingCount || undefined },
    { id: 'checks', label: 'Checks', badge: blockers || undefined },
    { id: 'review', label: 'Review' },
    { id: 'ledger', label: 'Ledger' },
    { id: 'design', label: 'Design' },
    { id: 'history', label: 'History' },
    { id: 'export', label: 'Approve & export' },
  ];
  const inspector = (
    <div className="flex h-full min-h-0 flex-col">
      <div
        role="tablist"
        aria-label="Inspector"
        className="flex gap-0.5 overflow-x-auto border-b hairline px-2 pt-2"
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`panel-${t.id}`}
            className={`paper-tab whitespace-nowrap ${tab === t.id ? 'is-active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
            {t.badge ? (
              <span
                className={`ml-1 numeral rounded-full px-1.5 text-[10px] text-white ${t.id === 'changes' ? 'bg-copper' : 'bg-danger'}`}
              >
                {t.badge}
              </span>
            ) : null}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={`panel-${tab}`}
        aria-labelledby={`tab-${tab}`}
        className="scroll-quiet min-h-0 flex-1 overflow-y-auto p-4"
      >
        {tab === 'changes' && (
          <ReviewTray documentId={p.documentId} candidateId={p.candidateId} proposals={proposals} />
        )}
        {tab === 'checks' && <ChecksPanel preview={preview} />}
        {tab === 'review' && (
          <ReviewPanel documentId={p.documentId} applicationId={p.applicationId ?? null} />
        )}
        {tab === 'ledger' && <LedgerPanel documentId={p.documentId} candidateId={p.candidateId} />}
        {tab === 'design' && <DesignPanel />}
        {tab === 'history' && <HistoryPanel />}
        {tab === 'export' && <ExportPanel />}
      </div>
    </div>
  );

  return (
    <div className="flex h-[calc(100dvh-56px-68px)] flex-col sm:h-[calc(100dvh-56px)]">
      {/* desk header */}
      <div className="flex items-center gap-2 border-b hairline px-3 py-2">
        <div className="hidden min-w-0 flex-col sm:flex">
          <span className="eyebrow truncate">
            {p.kind === 'resume' ? (p.isMaster ? 'Master resume' : 'Resume') : 'Cover letter'} ·{' '}
            {p.candidateName}
          </span>
        </div>
        <TitleField documentId={p.documentId} initial={p.title} />
        <button
          type="button"
          className="btn btn-ghost btn-icon btn-sm"
          aria-label="Undo"
          title="Undo (Ctrl Z)"
          disabled={!canUndo}
          onClick={undo}
        >
          <Undo2 size={16} aria-hidden />
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-icon btn-sm"
          aria-label="Redo"
          title="Redo (Ctrl Shift Z)"
          disabled={!canRedo}
          onClick={redo}
        >
          <Redo2 size={16} aria-hidden />
        </button>
        <button
          type="button"
          className="btn btn-outline btn-sm hidden lg:inline-flex xl:hidden"
          aria-expanded={drawer}
          aria-controls="inspector-drawer"
          onClick={() => setDrawer((d) => !d)}
        >
          {drawer ? <PanelRightClose size={15} aria-hidden /> : <PanelRightOpen size={15} aria-hidden />}{' '}
          Inspector
        </button>
      </div>

      {save === 'conflict' && (
        <div
          className="flex flex-wrap items-center gap-2 border-b border-danger/30 bg-danger/5 px-4 py-2 text-sm"
          role="alert"
        >
          <TriangleAlert size={15} className="text-danger" aria-hidden />
          This document was changed in another tab or by another process. Your edits are kept on this device.
          <button
            type="button"
            className="btn btn-outline btn-sm ml-auto"
            onClick={() => window.location.reload()}
          >
            Load the latest version
          </button>
        </div>
      )}
      {notice && (
        <div
          className="flex flex-wrap items-center gap-2 border-b hairline bg-accent-soft/40 px-4 py-2 text-sm"
          role="status"
        >
          <span>
            {notice === 'no_provider'
              ? 'No AI provider is configured, so no tailoring run was started. This draft was forked from the master resume for manual editing. Connect a provider, or let an external agent propose edits, and they will appear under Changes.'
              : 'This draft was forked from the master resume for this application.'}
          </span>
          <button type="button" className="btn btn-ghost btn-sm ml-auto" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      )}
      {recovery && (
        <div
          className="flex flex-wrap items-center gap-2 border-b hairline bg-copper/10 px-4 py-2 text-sm"
          role="alert"
        >
          Unsaved edits from {new Date(recovery.at).toLocaleString('en-GB')} were found on this device.
          <div className="ml-auto flex gap-2">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                useEditor.getState().apply(() => recovery.doc);
                setRecovery(null);
              }}
            >
              Restore them
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                discardLocalDraft(p.documentId);
                setRecovery(null);
              }}
            >
              Discard
            </button>
          </div>
        </div>
      )}

      {/* small screens: one pane at a time */}
      <div role="tablist" aria-label="Workbench view" className="flex border-b hairline lg:hidden">
        {(['edit', 'paper', 'review'] as const).map((v) => (
          <button
            key={v}
            type="button"
            role="tab"
            aria-selected={pane === v}
            className={`flex-1 py-2 font-mono text-[11px] uppercase tracking-[0.08em] ${pane === v ? 'border-b-2 border-accent text-ink' : 'text-muted'}`}
            onClick={() => setPane(v)}
          >
            {v === 'edit'
              ? 'Write'
              : v === 'paper'
                ? 'Paper'
                : `Review${blockers + pendingCount ? ` · ${blockers + pendingCount}` : ''}`}
          </button>
        ))}
      </div>

      <div
        className={`relative grid min-h-0 flex-1 lg:grid-cols-[minmax(360px,420px)_minmax(0,1fr)] ${
          tab === 'changes'
            ? 'xl:grid-cols-[minmax(360px,420px)_minmax(0,1fr)_460px]'
            : 'xl:grid-cols-[minmax(360px,420px)_minmax(0,1fr)_360px]'
        }`}
      >
        <section
          aria-label="Outline editor"
          className={`scroll-quiet min-h-0 overflow-y-auto border-r hairline bg-surface p-4 ${pane === 'edit' ? '' : 'hidden'} lg:block`}
        >
          <Outline />
        </section>
        <section
          aria-label="Paper preview"
          className={`min-h-0 ${pane === 'paper' ? '' : 'hidden'} lg:block`}
        >
          <Preview onData={onData} />
        </section>
        <aside
          id="inspector-drawer"
          aria-label="Inspector"
          className={`min-h-0 border-l hairline bg-surface ${pane === 'review' ? '' : 'hidden'} ${
            drawer
              ? `lg:absolute lg:inset-y-0 lg:right-0 lg:z-20 lg:block lg:shadow-xl ${tab === 'changes' ? 'lg:w-[440px]' : 'lg:w-[380px]'}`
              : 'lg:hidden'
          } xl:static xl:block xl:w-auto xl:shadow-none`}
        >
          {inspector}
        </aside>
      </div>
      <SaveRibbon />
    </div>
  );
}
