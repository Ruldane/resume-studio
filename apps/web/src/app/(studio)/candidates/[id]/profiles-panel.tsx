'use client';

import { LoaderCircle, Pencil, Plus, Star } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError } from '@/ui/feedback';

interface Profile {
  id: string;
  title: string;
  positioning: string;
  targetRoles: string[];
  emphasizedSkills: string[];
  isDefault: boolean;
  revision: number;
}

const splitList = (v: FormDataEntryValue | null) =>
  String(v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

function ProfileForm({
  initial,
  onSubmit,
  onCancel,
  submitLabel,
}: {
  initial?: Partial<Profile>;
  onSubmit: (f: FormData) => Promise<void>;
  onCancel: () => void;
  submitLabel: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const uid = initial?.id ?? 'new';
  return (
    <form
      action={async (f) => {
        setBusy(true);
        setError(null);
        try {
          await onSubmit(f);
        } catch (e) {
          setError(e instanceof ApiError ? e.message : 'Could not save the profile.');
        } finally {
          setBusy(false);
        }
      }}
      className="space-y-3 border-l-2 border-accent pl-4 py-1"
    >
      <div>
        <label className="label" htmlFor={`pt-${uid}`}>
          Lens title
        </label>
        <input
          id={`pt-${uid}`}
          name="title"
          required
          maxLength={120}
          defaultValue={initial?.title}
          className="field"
          placeholder="e.g. AI Engineer"
        />
      </div>
      <div>
        <label className="label" htmlFor={`pp-${uid}`}>
          Positioning
        </label>
        <textarea
          id={`pp-${uid}`}
          name="positioning"
          rows={3}
          maxLength={2000}
          defaultValue={initial?.positioning}
          className="field resize-y"
        />
      </div>
      <div>
        <label className="label" htmlFor={`pr-${uid}`}>
          Target roles (comma-separated)
        </label>
        <input
          id={`pr-${uid}`}
          name="targetRoles"
          defaultValue={initial?.targetRoles?.join(', ')}
          className="field"
        />
      </div>
      <div>
        <label className="label" htmlFor={`ps-${uid}`}>
          Emphasized skills (comma-separated)
        </label>
        <input
          id={`ps-${uid}`}
          name="emphasizedSkills"
          defaultValue={initial?.emphasizedSkills?.join(', ')}
          className="field"
        />
      </div>
      {error && <InlineError>{error}</InlineError>}
      <div className="flex gap-2">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
          {busy && <LoaderCircle size={14} className="animate-spin" aria-hidden />} {submitLabel}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function ProfilesPanel({ candidateId, initial }: { candidateId: string; initial: Profile[] }) {
  const router = useRouter();
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const done = () => {
    setEditing(null);
    router.refresh();
  };

  return (
    <div className="mt-5">
      <ul className="divide-y divide-line border-y hairline">
        {initial.map((p) => (
          <li key={p.id} className="py-4">
            {editing === p.id ? (
              <ProfileForm
                initial={p}
                submitLabel="Save lens"
                onCancel={() => setEditing(null)}
                onSubmit={async (f) => {
                  await api(`/profiles/${p.id}`, {
                    method: 'PATCH',
                    body: {
                      revision: p.revision,
                      title: f.get('title'),
                      positioning: f.get('positioning'),
                      targetRoles: splitList(f.get('targetRoles')),
                      emphasizedSkills: splitList(f.get('emphasizedSkills')),
                    },
                  });
                  done();
                }}
              />
            ) : (
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold flex items-center gap-2">
                    {p.title}
                    {p.isDefault && <span className="stamp stamp-accent">Default</span>}
                  </p>
                  {p.positioning && <p className="mt-1 text-sm text-muted">{p.positioning}</p>}
                  {p.emphasizedSkills.length > 0 && (
                    <p className="mt-2 flex flex-wrap gap-1.5">
                      {p.emphasizedSkills.map((s) => (
                        <span key={s} className="text-xs border hairline rounded-sm px-1.5 py-0.5">
                          {s}
                        </span>
                      ))}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0">
                  {!p.isDefault && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon btn-sm"
                      aria-label={`Make ${p.title} the default lens`}
                      title="Make default"
                      onClick={async () => {
                        try {
                          await api(`/profiles/${p.id}`, {
                            method: 'PATCH',
                            body: { revision: p.revision, isDefault: true },
                          });
                          router.refresh();
                        } catch (e) {
                          setError(e instanceof ApiError ? e.message : 'Could not update.');
                        }
                      }}
                    >
                      <Star size={15} aria-hidden />
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm"
                    aria-label={`Edit ${p.title}`}
                    onClick={() => setEditing(p.id)}
                  >
                    <Pencil size={15} aria-hidden />
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
      {error && (
        <div className="mt-3">
          <InlineError>{error}</InlineError>
        </div>
      )}
      <div className="mt-4">
        {editing === 'new' ? (
          <ProfileForm
            submitLabel="Add lens"
            onCancel={() => setEditing(null)}
            onSubmit={async (f) => {
              await api(`/candidates/${candidateId}/profiles`, {
                body: {
                  title: f.get('title'),
                  positioning: f.get('positioning'),
                  targetRoles: splitList(f.get('targetRoles')),
                  emphasizedSkills: splitList(f.get('emphasizedSkills')),
                },
              });
              done();
            }}
          />
        ) : (
          <button type="button" className="btn btn-outline btn-sm" onClick={() => setEditing('new')}>
            <Plus size={15} aria-hidden /> Add a career lens
          </button>
        )}
      </div>
    </div>
  );
}
