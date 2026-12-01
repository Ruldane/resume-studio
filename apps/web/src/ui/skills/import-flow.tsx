'use client';

import * as Tabs from '@radix-ui/react-tabs';
import {
  CircleCheck,
  FileArchive,
  FileText,
  GitBranch,
  LoaderCircle,
  PackageSearch,
  ShieldAlert,
} from 'lucide-react';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';
import { type Finding, FindingList, shortHash } from './common';

interface PreviewSkill {
  name: string;
  dir: string;
  contentHash: string;
  manifest: { name: string; description: string };
  license: { spdx: string | null; declared?: string; source: string };
  files: Array<{ path: string; kind: string; size: number }>;
  scripts: string[];
  sizeBytes: number;
  requestedPermissions: string[];
  unmappedTools: string[];
  aliases: string[];
  validation: { valid: boolean; errors: Array<{ message: string }>; warnings: Array<{ message: string }> };
  findings: Finding[];
  status: 'quarantined' | 'disabled';
}

interface Preview {
  origin: {
    kind: string;
    url?: string;
    ref?: string;
    sha?: string;
    archiveSha256?: string;
    filename?: string;
  };
  packName: string;
  preview: {
    skills: PreviewSkill[];
    conflicts: Array<{ name: string; message: string }>;
    rejected: Array<{ path: string; reason: string }>;
    packLicense: { spdx: string | null; path: string } | null;
    counts: { discovered: number; quarantined: number; disabled: number };
  };
  existing: Array<{ dir: string; skillId: string; status: string; identical: boolean }>;
}

interface Curated {
  id: string;
  name: string;
  url: string;
  ref: string;
  license: string;
  description: string;
  available: boolean;
}

interface ImportOutcome {
  imported: Array<{ skillId: string; name: string; status: string }>;
  skipped: Array<{ name: string; reason: string }>;
}

type SourceKind = 'curated' | 'github' | 'zip' | 'markdown';

const kb = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);

export function ImportFlow({ curated }: { curated: Curated[] }) {
  const [kind, setKind] = useState<SourceKind>(curated.length > 0 ? 'curated' : 'github');
  const [curatedId, setCuratedId] = useState(curated[0]?.id ?? '');
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState<'preview' | 'import' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null);

  function requestInit(extra: Record<string, unknown> = {}): {
    form?: FormData;
    json?: Record<string, unknown>;
  } {
    if (kind === 'zip') {
      const f = file.current?.files?.[0];
      if (!f) throw new ApiError(400, 'bad_request', 'Choose a ZIP file first.');
      const form = new FormData();
      form.set('file', f);
      for (const [k, v] of Object.entries(extra)) form.set(k, typeof v === 'string' ? v : JSON.stringify(v));
      return { form };
    }
    if (kind === 'markdown') return { json: { kind, text, ...extra } };
    if (kind === 'github') return { json: { kind, url: url.trim(), ...extra } };
    return { json: { kind, id: curatedId, ...extra } };
  }

  async function post<T>(
    path: string,
    init: { form?: FormData; json?: Record<string, unknown> },
  ): Promise<T> {
    if (init.json) return api<T>(path, { body: init.json });
    const res = await fetch(`/api/v1${path}`, {
      method: 'POST',
      body: init.form,
      credentials: 'same-origin',
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok)
      throw new ApiError(
        res.status,
        body.error?.code ?? 'error',
        body.error?.message ?? 'The upload failed.',
        body.error?.requestId,
      );
    return body as T;
  }

  async function doPreview() {
    setBusy('preview');
    setError(null);
    setOutcome(null);
    try {
      const p = await post<Preview>('/skills/import/preview', requestInit());
      setPreview(p);
      setPicked(
        new Set(
          p.preview.skills
            .filter((s) => !p.existing.find((e) => e.dir === s.dir)?.identical)
            .map((s) => s.dir),
        ),
      );
    } catch (e) {
      setPreview(null);
      setError(e instanceof ApiError ? e.message : 'The preview failed.');
    } finally {
      setBusy(null);
    }
  }

  async function doImport() {
    if (!preview) return;
    setBusy('import');
    setError(null);
    try {
      // GitHub imports are pinned to the commit the preview resolved, so the import matches what was reviewed.
      const extra: Record<string, unknown> = {
        select: [...picked],
        ...(preview.origin.archiveSha256 ? { expectedArchiveSha256: preview.origin.archiveSha256 } : {}),
        ...(kind === 'github' && preview.origin.sha ? { ref: preview.origin.sha } : {}),
      };
      setOutcome(await post<ImportOutcome>('/skills/import', requestInit(extra)));
      setPreview(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'The import failed.');
    } finally {
      setBusy(null);
    }
  }

  const reset = () => {
    setPreview(null);
    setOutcome(null);
    setError(null);
  };

  return (
    <div className="mt-6 space-y-6">
      <Tabs.Root
        value={kind}
        onValueChange={(v) => {
          setKind(v as SourceKind);
          reset();
        }}
      >
        <Tabs.List className="flex flex-wrap gap-1 border-b hairline" aria-label="Import source">
          {curated.length > 0 && (
            <Tabs.Trigger value="curated" className="paper-tab">
              <PackageSearch size={15} className="mr-1.5 inline" aria-hidden /> Curated
            </Tabs.Trigger>
          )}
          <Tabs.Trigger value="github" className="paper-tab">
            <GitBranch size={15} className="mr-1.5 inline" aria-hidden /> GitHub
          </Tabs.Trigger>
          <Tabs.Trigger value="zip" className="paper-tab">
            <FileArchive size={15} className="mr-1.5 inline" aria-hidden /> ZIP file
          </Tabs.Trigger>
          <Tabs.Trigger value="markdown" className="paper-tab">
            <FileText size={15} className="mr-1.5 inline" aria-hidden /> Paste SKILL.md
          </Tabs.Trigger>
        </Tabs.List>

        <div className="sheet mt-0 rounded-t-none border-t-0 p-4 sm:p-5">
          <Tabs.Content value="curated" className="space-y-3">
            {curated.map((c) => (
              <label
                key={c.id}
                className="flex cursor-pointer items-start gap-3 border border-line p-3 has-[:checked]:border-accent"
              >
                <input
                  type="radio"
                  name="curated"
                  className="mt-1"
                  checked={curatedId === c.id}
                  onChange={() => {
                    setCuratedId(c.id);
                    reset();
                  }}
                />
                <span>
                  <span className="block font-display text-[18px] font-semibold">{c.name}</span>
                  <span className="block text-sm text-muted">{c.description}</span>
                  <span className="mt-1 block font-mono text-[11px] text-muted">
                    {c.url.replace('https://', '')} @ {c.ref} · {c.license}
                    {!c.available && ' · not available on this server'}
                  </span>
                </span>
              </label>
            ))}
          </Tabs.Content>
          <Tabs.Content value="github" className="space-y-2">
            <label className="label" htmlFor="imp-url">
              Repository URL
            </label>
            <input
              id="imp-url"
              className="field"
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                reset();
              }}
              placeholder="https://github.com/owner/repo or …/tree/ref/skills"
              inputMode="url"
              autoComplete="off"
            />
            <p className="text-sm text-muted">
              The ref is resolved to an exact commit SHA and that snapshot is downloaded. Nothing is cloned or
              executed.
            </p>
          </Tabs.Content>
          <Tabs.Content value="zip" className="space-y-2">
            <label className="label" htmlFor="imp-zip">
              ZIP archive (up to 20 MB)
            </label>
            <input
              id="imp-zip"
              ref={file}
              type="file"
              accept=".zip,application/zip"
              className="field"
              onChange={(e) => {
                setFileName(e.target.files?.[0]?.name ?? '');
                reset();
              }}
            />
            {fileName && <p className="font-mono text-xs text-muted">{fileName}</p>}
          </Tabs.Content>
          <Tabs.Content value="markdown" className="space-y-2">
            <label className="label" htmlFor="imp-md">
              SKILL.md contents
            </label>
            <textarea
              id="imp-md"
              className="field min-h-[220px] font-mono text-[13px]"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                reset();
              }}
              spellCheck={false}
              placeholder={'---\nname: my-skill\ndescription: …\n---\n\n# Instructions'}
            />
          </Tabs.Content>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button type="button" className="btn btn-primary" onClick={doPreview} disabled={busy !== null}>
              {busy === 'preview' && <LoaderCircle size={16} className="animate-spin" aria-hidden />} Preview
              import
            </button>
            <p className="text-sm text-muted">
              The preview downloads and audits the skills. Nothing is saved yet.
            </p>
          </div>
        </div>
      </Tabs.Root>

      {error && <InlineError>{error}</InlineError>}

      {outcome && (
        <div className="space-y-3" role="status">
          <Note
            tone="success"
            title={`Imported ${outcome.imported.length} skill${outcome.imported.length === 1 ? '' : 's'}`}
          >
            None are enabled. Review each skill, then enable the ones you trust.{' '}
            {outcome.imported.filter((i) => i.status === 'quarantined').length > 0 &&
              `${outcome.imported.filter((i) => i.status === 'quarantined').length} were quarantined by the audit. `}
            {outcome.skipped.length > 0 && `${outcome.skipped.length} unchanged skills were skipped.`}
          </Note>
          <Link href="/skills" className="btn btn-primary">
            Go to the skill library
          </Link>
        </div>
      )}

      {preview && (
        <section aria-labelledby="preview-title" className="space-y-4">
          <div className="border-b hairline pb-3">
            <p className="eyebrow">Import preview</p>
            <h2 id="preview-title" className="font-display text-[22px] font-semibold leading-snug">
              {preview.packName}
            </h2>
            <p className="mt-1 break-words text-sm text-muted">
              {preview.preview.counts.discovered} skill{preview.preview.counts.discovered === 1 ? '' : 's'}{' '}
              found · {preview.preview.counts.quarantined} would be quarantined · pack license{' '}
              {preview.preview.packLicense?.spdx ?? 'not detected'}
            </p>
            <p className="mt-1 break-all font-mono text-[11px] text-muted">
              {preview.origin.url && `${preview.origin.url} · `}
              {preview.origin.sha && `commit ${preview.origin.sha} · `}
              {preview.origin.archiveSha256 && `archive sha256 ${shortHash(preview.origin.archiveSha256)}…`}
            </p>
          </div>

          {preview.preview.conflicts.map((c) => (
            <Note key={c.name + c.message} tone="warning" title="Conflict">
              {c.message}
            </Note>
          ))}
          {preview.preview.rejected.length > 0 && (
            <Note tone="warning" title={`${preview.preview.rejected.length} file(s) rejected`}>
              {preview.preview.rejected
                .slice(0, 4)
                .map((r) => `${r.path} (${r.reason})`)
                .join('; ')}
            </Note>
          )}

          <div className="flex flex-wrap items-center gap-3 text-sm">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setPicked(new Set(preview.preview.skills.map((s) => s.dir)))}
            >
              Select all
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPicked(new Set())}>
              Select none
            </button>
            <span className="text-muted" aria-live="polite">
              {picked.size} selected
            </span>
          </div>

          <ul className="space-y-3">
            {preview.preview.skills.map((s) => {
              const existing = preview.existing.find((e) => e.dir === s.dir);
              const blocks = s.findings.filter((f) => f.severity === 'block');
              const id = `pick-${s.contentHash.slice(0, 10)}`;
              return (
                <li key={s.dir || s.name} className="sheet p-3 sm:p-4">
                  <div className="flex items-start gap-3">
                    <input
                      id={id}
                      type="checkbox"
                      className="mt-1.5 size-4"
                      checked={picked.has(s.dir)}
                      onChange={(e) => {
                        const next = new Set(picked);
                        if (e.target.checked) next.add(s.dir);
                        else next.delete(s.dir);
                        setPicked(next);
                      }}
                    />
                    <div className="min-w-0 flex-1">
                      <label htmlFor={id} className="flex flex-wrap items-center gap-2">
                        <span className="font-display text-[18px] font-semibold">{s.name}</span>
                        {s.status === 'quarantined' ? (
                          <span className="stamp stamp-danger">
                            <ShieldAlert size={12} aria-hidden /> Would be quarantined
                          </span>
                        ) : (
                          <span className="stamp stamp-muted">Imported disabled</span>
                        )}
                        {existing && (
                          <span className="stamp stamp-copper">
                            {existing.identical ? 'Already imported' : 'New version'}
                          </span>
                        )}
                      </label>
                      <p className="mt-0.5 text-sm text-muted">{s.manifest.description}</p>
                      <p className="mt-1 font-mono text-[11px] text-muted">
                        {s.dir || '(root)'} · {kb(s.sizeBytes)} · {s.files.length} files · license{' '}
                        {s.license.spdx ?? s.license.declared ?? 'none'}
                        {s.scripts.length > 0 && ` · ${s.scripts.length} script(s), never run`}
                        {s.requestedPermissions.length > 0 &&
                          ` · requests ${s.requestedPermissions.join(', ')} (read-only grant only)`}
                      </p>
                      {s.validation.errors.length > 0 && (
                        <p className="mt-1 text-sm text-danger" role="alert">
                          Invalid: {s.validation.errors.map((e) => e.message).join('; ')}
                        </p>
                      )}
                      {s.findings.length > 0 && (
                        <details className="mt-2" open={blocks.length > 0}>
                          <summary className="cursor-pointer text-sm font-semibold">
                            {blocks.length > 0
                              ? `${blocks.length} blocking finding${blocks.length === 1 ? '' : 's'}, `
                              : ''}
                            {s.findings.length} finding{s.findings.length === 1 ? '' : 's'}
                          </summary>
                          <div className="mt-2">
                            <FindingList findings={s.findings} />
                          </div>
                        </details>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t hairline bg-canvas py-3">
            <button
              type="button"
              className="btn btn-primary"
              onClick={doImport}
              disabled={busy !== null || picked.size === 0}
            >
              {busy === 'import' ? (
                <LoaderCircle size={16} className="animate-spin" aria-hidden />
              ) : (
                <CircleCheck size={16} aria-hidden />
              )}{' '}
              Import {picked.size} skill{picked.size === 1 ? '' : 's'}
            </button>
            <p className="text-sm text-muted">Imported skills stay disabled until you enable them.</p>
          </div>
        </section>
      )}
    </div>
  );
}
