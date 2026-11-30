'use client';

import { Minus, Plus, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError } from '@/ui/feedback';
import { useEditor } from './store';

interface BlockBox {
  blockId: string;
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface PreviewData {
  html: string;
  pages: number;
  blockMap: BlockBox[];
  overflow: { blockId?: string; reason?: string; message?: string }[];
  warnings: string[];
  pageSize: { widthMm: number; heightMm: number };
  contentHash?: string;
  revision?: number;
}

/** Must match the renderer's `@media screen` layout: 8mm body padding, 8mm gap after each page, pages centred. */
const GAP_MM = 8;
const PX_PER_MM = 96 / 25.4;

/**
 * Paper preview: the exact static paged HTML the PDF is printed from, shown in a script-less sandboxed iframe.
 * A transparent overlay built from the renderer's block map makes each block clickable (click-to-locate).
 */
export function Preview({ onData }: { onData?: (d: PreviewData) => void }) {
  const documentId = useEditor((s) => s.documentId);
  const savedTick = useEditor((s) => s.savedTick);
  const selectedId = useEditor((s) => s.selectedId);
  const select = useEditor((s) => s.select);
  const [data, setData] = useState<PreviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const [fitScale, setFitScale] = useState(0.8);
  const frameBox = useRef<HTMLDivElement>(null);
  const reqId = useRef(0);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    setLoading(true);
    try {
      const d = await api<PreviewData>(`/documents/${documentId}/preview`);
      if (id !== reqId.current) return;
      setData(d);
      setError(null);
      onData?.(d);
    } catch (e) {
      if (id !== reqId.current) return;
      setError(e instanceof ApiError ? e.message : 'The preview could not be rendered.');
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, [documentId, onData]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch after every successful save
  useEffect(() => {
    if (documentId) void load();
  }, [documentId, savedTick]);

  const pageW = (data?.pageSize.widthMm ?? 210) + 2 * GAP_MM;
  const totalH = GAP_MM + (data?.pages ?? 1) * ((data?.pageSize.heightMm ?? 297) + GAP_MM);

  useEffect(() => {
    const el = frameBox.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const avail = el.clientWidth - 24;
      setFitScale(Math.max(0.3, Math.min(1.4, avail / (pageW * PX_PER_MM))));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [pageW]);

  const scale = zoom === 'fit' ? fitScale : zoom;
  const step = (d: number) =>
    setZoom(Math.max(0.4, Math.min(2, Math.round(((zoom === 'fit' ? fitScale : zoom) + d) * 10) / 10)));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b hairline px-3 py-1.5 text-xs">
        <span className="eyebrow">Paper</span>
        <span className="numeral text-muted" aria-live="polite">
          {data ? `${data.pages} ${data.pages === 1 ? 'page' : 'pages'}` : '—'}
        </span>
        {loading && <span className="text-muted">Rendering…</span>}
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            aria-label="Zoom out"
            onClick={() => step(-0.1)}
          >
            <Minus size={14} aria-hidden />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm numeral !px-2"
            onClick={() => setZoom('fit')}
            title="Fit width"
          >
            {zoom === 'fit' ? 'Fit' : `${Math.round(scale * 100)}%`}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            aria-label="Zoom in"
            onClick={() => step(0.1)}
          >
            <Plus size={14} aria-hidden />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            aria-label="Re-render preview"
            onClick={() => void load()}
          >
            <RefreshCw size={14} aria-hidden />
          </button>
        </div>
      </div>
      {error && (
        <div className="p-3">
          <InlineError>{error}</InlineError>
        </div>
      )}
      <div ref={frameBox} className="desk-paper scroll-quiet relative min-h-0 flex-1 overflow-auto">
        {data && (
          <div
            className="relative mx-auto"
            style={{
              width: pageW * PX_PER_MM * scale,
              height: totalH * PX_PER_MM * scale,
              opacity: loading ? 0.75 : 1,
              transition: 'opacity 160ms',
            }}
          >
            <div
              className="absolute left-0 top-0 origin-top-left"
              style={{ width: pageW * PX_PER_MM, height: totalH * PX_PER_MM, transform: `scale(${scale})` }}
            >
              <iframe
                title="Document preview"
                sandbox=""
                srcDoc={data.html}
                className="block border-0"
                style={{ width: pageW * PX_PER_MM, height: totalH * PX_PER_MM, background: 'transparent' }}
                tabIndex={-1}
              />
              <div className="absolute inset-0" aria-hidden>
                {data.blockMap.map((b) => {
                  const top = GAP_MM + (b.page - 1) * ((data.pageSize.heightMm ?? 297) + GAP_MM) + b.y;
                  const sel =
                    selectedId !== null && b.blockId.replace(/^(section|entry|items):/, '') === selectedId;
                  return (
                    <button
                      key={`${b.blockId}-${b.page}-${b.y}`}
                      type="button"
                      tabIndex={-1}
                      onClick={() => select(b.blockId.replace(/^(section|entry|items):/, ''))}
                      className={`absolute rounded-[2px] transition-colors ${sel ? 'bg-accent/12 outline-2 outline-accent' : 'hover:bg-accent/8 hover:outline hover:outline-1 hover:outline-accent/40'}`}
                      style={{
                        left: (GAP_MM + b.x) * PX_PER_MM,
                        top: top * PX_PER_MM,
                        width: b.w * PX_PER_MM,
                        height: b.h * PX_PER_MM,
                      }}
                    />
                  );
                })}
              </div>
            </div>
          </div>
        )}
        {!data && !error && <div className="m-8 mx-auto h-[70%] w-[60%] skeleton" />}
      </div>
    </div>
  );
}
