'use client';

import type { ResumeStyle } from '@resume-studio/domain';
import { FileUp, LoaderCircle } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { ApiError } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';

interface Token {
  token: string;
  value: unknown;
  confidence: 'high' | 'medium' | 'low';
  note: string;
}

export interface ReconstructResult {
  sourceId: string;
  proposalId: string | null;
  styleChanges: Array<{ token: string; before: unknown; after: unknown }>;
  report: {
    proposedStyle: Partial<ResumeStyle>;
    closestTemplate: { id: string; confidence: string; reason: string };
    tokens: Token[];
    unsupported: string[];
    warnings: string[];
    profile: { pages: number; page: { paper: string }; embeddedFonts: string[] };
  };
}

const show = (v: unknown) =>
  typeof v === 'object' && v !== null ? Object.values(v).join(' / ') : String(v ?? 'none');

/**
 * Reconstruction: upload an existing resume PDF (explicit consent), read layout hints deterministically and get a
 * proposed style. The original stays untouched and visible next to the generated preview; nothing is applied until
 * the user accepts the change in the review tray (or applies it here).
 */
export function ReconstructPanel({
  documentId,
  candidateId,
  revision,
  canWrite,
  onPreview,
}: {
  documentId: string;
  candidateId: string;
  revision: number;
  canWrite: boolean;
  /** Show the proposed style in the live preview next to the original. */
  onPreview: (patch: Partial<ResumeStyle>) => void;
}) {
  const uid = useId();
  const [file, setFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [propose, setPropose] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ReconstructResult | null>(null);
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!file) return setUrl(null);
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);

  async function run() {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.set('file', file);
      form.set('candidateId', candidateId);
      form.set('consent', consent ? 'true' : 'false');
      if (propose) {
        form.set('documentId', documentId);
        form.set('baseRevision', String(revision));
      }
      const res = await fetch('/api/v1/design/reconstruct', {
        method: 'POST',
        body: form,
        credentials: 'same-origin',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok)
        throw new ApiError(
          res.status,
          json.error?.code ?? 'error',
          json.error?.message ?? 'The file could not be analysed.',
        );
      setResult(json as ReconstructResult);
      onPreview((json as ReconstructResult).report.proposedStyle);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'The file could not be analysed. Check your connection.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Upload a PDF of an existing resume. Layout hints (page size, margins, columns, font sizes, embedded
        font names, colours) are read on this server without running anything in the file. The result is an
        approximation to review, never a pixel-exact copy, and your file is kept unchanged as a source.
      </p>
      <div className="sheet space-y-3 p-3">
        <div>
          <label className="label" htmlFor={`${uid}-file`}>
            Resume PDF (up to 10 MB)
          </label>
          <input
            id={`${uid}-file`}
            type="file"
            accept="application/pdf,.pdf"
            className="field"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setResult(null);
            }}
          />
        </div>
        <label className="flex min-h-[44px] items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={consent}
            onChange={(e) => setConsent(e.target.checked)}
          />
          <span>
            I may use this file. Store it as a source for this candidate and analyse its layout on this
            server. Nothing is sent to an AI provider.
          </span>
        </label>
        <label className="flex min-h-[44px] items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={propose}
            onChange={(e) => setPropose(e.target.checked)}
          />
          <span>Also create a reviewable change in the editor (nothing is applied until you accept it).</span>
        </label>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!canWrite || !file || !consent || busy}
          onClick={() => void run()}
        >
          {busy ? (
            <LoaderCircle size={16} className="animate-spin" aria-hidden />
          ) : (
            <FileUp size={16} aria-hidden />
          )}
          Analyse layout
        </button>
        {!canWrite && <p className="text-xs text-muted">Your account is read-only.</p>}
        {error && <InlineError>{error}</InlineError>}
      </div>

      {result && (
        <section aria-label="Reconstruction result" className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <figure className="sheet p-2">
              <figcaption className="eyebrow mb-1">Original file (unchanged)</figcaption>
              {url ? (
                <object data={url} type="application/pdf" className="h-72 w-full" aria-label="Original PDF">
                  <p className="p-3 text-sm text-muted">Your browser cannot show the PDF inline.</p>
                </object>
              ) : null}
            </figure>
            <div className="sheet p-3">
              <p className="eyebrow">Closest template</p>
              <p className="text-lg font-semibold capitalize">{result.report.closestTemplate.id}</p>
              <p className="text-sm text-muted">{result.report.closestTemplate.reason}</p>
              <p className="mt-2 text-xs text-muted">
                Confidence: {result.report.closestTemplate.confidence}. The generated preview on the right
                uses this proposal; adjust it freely before applying.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => onPreview(result.report.proposedStyle)}
                >
                  Show in preview
                </button>
                {result.proposalId && (
                  <Link className="btn btn-accent btn-sm" href={`/documents/${documentId}`}>
                    Review the proposed change
                  </Link>
                )}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[420px] text-left text-sm">
              <caption className="eyebrow pb-1 text-left">Reconstructed tokens</caption>
              <thead>
                <tr className="border-b hairline text-xs text-muted">
                  <th scope="col" className="py-1 pr-3 font-medium">
                    Token
                  </th>
                  <th scope="col" className="py-1 pr-3 font-medium">
                    Value
                  </th>
                  <th scope="col" className="py-1 pr-3 font-medium">
                    Confidence
                  </th>
                  <th scope="col" className="py-1 font-medium">
                    Note
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {result.report.tokens.map((t) => (
                  <tr key={t.token}>
                    <th scope="row" className="py-1.5 pr-3 font-mono text-xs font-medium">
                      {t.token}
                    </th>
                    <td className="py-1.5 pr-3 numeral">{show(t.value)}</td>
                    <td className="py-1.5 pr-3">
                      <span
                        className={`stamp ${t.confidence === 'high' ? 'stamp-success' : t.confidence === 'medium' ? 'stamp-accent' : 'stamp-copper'}`}
                      >
                        {t.confidence}
                      </span>
                    </td>
                    <td className="py-1.5 text-xs text-muted">{t.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <Note tone="warning" title="Could not be reconstructed">
            <ul className="list-disc pl-4">
              {result.report.unsupported.map((u) => (
                <li key={u}>{u}</li>
              ))}
              {result.report.warnings.map((u) => (
                <li key={u}>{u}</li>
              ))}
            </ul>
          </Note>
          {result.styleChanges.length === 0 && (
            <p className="text-sm text-muted">
              The proposed design matches the current style; no change was created.
            </p>
          )}
        </section>
      )}
    </div>
  );
}
