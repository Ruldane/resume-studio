'use client';

import type { ResumeStyle } from '@resume-studio/domain';
import { Bookmark, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError } from '@/ui/feedback';
import type { PresetView } from './contact-sheet';

/** Design presets saved per workspace: full style tokens, never content. */
export function PresetsPanel({
  presets,
  style,
  canWrite,
  onApply,
  onChanged,
}: {
  presets: PresetView[];
  style: ResumeStyle;
  canWrite: boolean;
  onApply: (s: ResumeStyle) => void;
  onChanged: () => void;
}) {
  const uid = useId();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api('/design/presets', { body: { name, style } });
      setName('');
      onChanged();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'The preset could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setError(null);
    try {
      await api(`/design/presets/${id}`, { method: 'DELETE' });
      onChanged();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'The preset could not be deleted.');
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Presets keep a design (template, fonts, spacing, margins, accent) for every candidate in this
        workspace. They never carry resume text.
      </p>
      {canWrite && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) void save();
          }}
        >
          <div className="min-w-[200px] flex-1">
            <label className="label" htmlFor={`${uid}-name`}>
              Save the current design as
            </label>
            <input
              id={`${uid}-name`}
              className="field"
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="For example: Engineering, one column"
            />
          </div>
          <button type="submit" className="btn btn-outline" disabled={busy || !name.trim()}>
            <Bookmark size={16} aria-hidden /> Save preset
          </button>
        </form>
      )}
      {error && <InlineError>{error}</InlineError>}
      {presets.length === 0 ? (
        <p className="border-t hairline pt-3 text-sm text-muted">
          No presets yet. Adjust the design, name it above and it appears here for every document.
        </p>
      ) : (
        <ul aria-label="Saved presets" className="divide-y divide-line border-y hairline">
          {presets.map((p) => (
            <li key={p.id} className="flex items-center gap-2 py-2">
              <span
                aria-hidden
                className="h-5 w-5 shrink-0 rounded-sm border hairline"
                style={{ background: p.style.accentColor }}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{p.name}</span>
                <span className="block truncate text-[11px] text-muted capitalize">
                  {p.style.templateId} · {p.style.paper} · {p.style.fontSizePt}pt
                </span>
              </span>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => onApply(p.style)}>
                Apply to preview
              </button>
              {canWrite && (
                <button
                  type="button"
                  className="btn btn-ghost btn-icon btn-sm"
                  aria-label={`Delete preset ${p.name}`}
                  onClick={() => void remove(p.id)}
                >
                  <Trash2 size={14} aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
