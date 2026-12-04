'use client';

import {
  addBlock,
  addBullet,
  addEntry,
  addSection,
  moveBlock,
  moveEntry,
  moveSection,
  removeBlock,
  removeEntry,
  removeSection,
  renameSection,
  setLocked,
  toggleSectionHidden,
  updateBlockText,
  updateEntryFields,
  updateHeader,
  updateLetterFields,
} from '@resume-studio/documents';
import type {
  AnyDocument,
  DocumentBlock,
  LetterDocument,
  ResumeDocument,
  ResumeEntry,
  ResumeSection,
  SectionKind,
} from '@resume-studio/domain';
import { ArrowDown, ArrowUp, ChevronRight, Eye, EyeOff, Lock, LockOpen, Plus, Trash2 } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { InlineError } from '@/ui/feedback';
import { DateField, GrowingText, TextField, useBufferedValue } from './fields';
import { useEditor } from './store';

const ENTRY_KIND_FOR: Record<SectionKind, ResumeEntry['kind']> = {
  experience: 'experience',
  projects: 'project',
  skills: 'skill_group',
  education: 'education',
  certifications: 'certification',
  languages: 'language',
  publications: 'publication',
  custom: 'custom',
};

function IconBtn({
  label,
  onClick,
  children,
  disabled,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="btn btn-ghost btn-icon btn-sm text-muted hover:text-ink"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

function useEdit() {
  const apply = useEditor((s) => s.apply);
  const [error, setError] = useState<string | null>(null);
  const run = (fn: (d: AnyDocument) => AnyDocument, key?: string) => setError(apply(fn, key));
  return { run, error, clear: () => setError(null) };
}

function BlockEditor({
  block,
  label,
  onRemove,
  onMove,
  multiline = true,
}: {
  block: DocumentBlock;
  label: string;
  onRemove?: () => void;
  onMove?: (dir: 'up' | 'down') => void;
  multiline?: boolean;
}) {
  const { run, error } = useEdit();
  const selected = useEditor((s) => s.selectedId === block.id);
  const select = useEditor((s) => s.select);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [selected]);
  return (
    <div
      ref={ref}
      data-block={block.id}
      className={`group relative rounded-sm ${selected ? 'ring-2 ring-accent/50 ring-offset-2 ring-offset-surface' : ''}`}
    >
      <div className="flex items-start gap-1">
        <div className="flex-1 min-w-0">
          <GrowingText
            aria-label={label}
            value={block.text}
            readOnly={block.locked}
            onFocus={() => select(block.id)}
            onChange={(e) =>
              run(
                (d) =>
                  updateBlockText(
                    d,
                    block.id,
                    multiline ? e.target.value : e.target.value.replace(/\n/g, ' '),
                  ),
                `t:${block.id}`,
              )
            }
            className={block.locked ? 'bg-canvas text-muted' : ''}
          />
        </div>
        <div className="flex flex-col opacity-60 group-hover:opacity-100 group-focus-within:opacity-100">
          <IconBtn
            label={block.locked ? 'Unlock block' : 'Lock block'}
            onClick={() => run((d) => setLocked(d, { kind: 'block', id: block.id }, !block.locked))}
          >
            {block.locked ? <Lock size={14} aria-hidden /> : <LockOpen size={14} aria-hidden />}
          </IconBtn>
          {onMove && (
            <>
              <IconBtn label="Move up" onClick={() => onMove('up')} disabled={block.locked}>
                <ArrowUp size={14} aria-hidden />
              </IconBtn>
              <IconBtn label="Move down" onClick={() => onMove('down')} disabled={block.locked}>
                <ArrowDown size={14} aria-hidden />
              </IconBtn>
            </>
          )}
          {onRemove && (
            <IconBtn label="Delete" onClick={onRemove} disabled={block.locked}>
              <Trash2 size={14} aria-hidden />
            </IconBtn>
          )}
        </div>
      </div>
      {error && <InlineError>{error}</InlineError>}
    </div>
  );
}

function EntryEditor({
  section,
  entry,
  index,
  count,
}: {
  section: ResumeSection;
  entry: ResumeEntry;
  index: number;
  count: number;
}) {
  const { run, error } = useEdit();
  const selectedInside = useEditor(
    (s) =>
      s.selectedId === entry.id ||
      entry.bullets.some((b) => b.id === s.selectedId) ||
      entry.description.some((b) => b.id === s.selectedId),
  );
  const [open, setOpen] = useState(index === 0 && section.kind === 'experience');
  useEffect(() => {
    if (selectedInside) setOpen(true);
  }, [selectedInside]);
  const f = (patch: Parameters<typeof updateEntryFields>[2], key: string) =>
    run((d) => updateEntryFields(d as ResumeDocument, entry.id, patch), `e:${entry.id}:${key}`);
  const isList = entry.kind === 'skill_group' || entry.kind === 'language';
  const dated = !isList;

  return (
    <li className="border-t hairline first:border-t-0">
      <div className="flex items-center gap-1 py-2">
        <button
          type="button"
          className="flex flex-1 min-w-0 items-center gap-2 text-left py-1"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <ChevronRight
            size={15}
            className={`shrink-0 text-muted transition-transform ${open ? 'rotate-90' : ''}`}
            aria-hidden
          />
          <span className="min-w-0">
            <span className="block text-sm font-semibold truncate">{entry.title || 'Untitled entry'}</span>
            {(entry.organization || entry.subtitle) && (
              <span className="block text-xs text-muted truncate">
                {entry.organization ?? entry.subtitle}
              </span>
            )}
          </span>
          {entry.locked && <Lock size={13} className="text-copper shrink-0" aria-label="Locked" />}
        </button>
        <IconBtn
          label={entry.locked ? 'Unlock entry' : 'Lock entry'}
          onClick={() => run((d) => setLocked(d, { kind: 'entry', id: entry.id }, !entry.locked))}
        >
          {entry.locked ? <Lock size={14} aria-hidden /> : <LockOpen size={14} aria-hidden />}
        </IconBtn>
        <IconBtn
          label="Move entry up"
          disabled={index === 0}
          onClick={() => run((d) => moveEntry(d as ResumeDocument, entry.id, 'up'))}
        >
          <ArrowUp size={14} aria-hidden />
        </IconBtn>
        <IconBtn
          label="Move entry down"
          disabled={index === count - 1}
          onClick={() => run((d) => moveEntry(d as ResumeDocument, entry.id, 'down'))}
        >
          <ArrowDown size={14} aria-hidden />
        </IconBtn>
      </div>
      {open && (
        <div className="pb-4 pl-6 space-y-3">
          <fieldset disabled={entry.locked} className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <TextField
                label={
                  entry.kind === 'experience'
                    ? 'Actual job title'
                    : entry.kind === 'education'
                      ? 'Degree / qualification'
                      : 'Title'
                }
                value={entry.title}
                onChange={(v) => f({ title: v }, 'title')}
              />
            </div>
            {entry.kind !== 'skill_group' && entry.kind !== 'language' && (
              <>
                <TextField
                  label={entry.kind === 'project' ? 'Context (optional)' : 'Organization'}
                  value={entry.organization ?? ''}
                  onChange={(v) => f({ organization: v || undefined }, 'org')}
                />
                <TextField
                  label="Location"
                  value={entry.location ?? ''}
                  onChange={(v) => f({ location: v || undefined }, 'loc')}
                />
                <div className="sm:col-span-2">
                  <TextField
                    label="Subtitle (e.g. project type, stack)"
                    value={entry.subtitle ?? ''}
                    onChange={(v) => f({ subtitle: v || undefined }, 'sub')}
                  />
                </div>
                <div className="sm:col-span-2">
                  <TextField
                    label="Link"
                    type="url"
                    value={entry.url ?? ''}
                    onChange={(v) => f({ url: v || undefined }, 'url')}
                    placeholder="https://"
                  />
                </div>
              </>
            )}
            {dated && (
              <>
                <DateField
                  label="Start"
                  value={entry.start}
                  onChange={(v) => f({ start: v ?? undefined }, 'start')}
                />
                <DateField
                  label="End"
                  value={entry.end}
                  allowPresent
                  onChange={(v) => f({ end: v }, 'end')}
                />
              </>
            )}
            {isList && (
              <div className="sm:col-span-2">
                <TextField
                  label="Items (comma-separated)"
                  normalise={(v) =>
                    v
                      .split(',')
                      .map((x) => x.trim())
                      .filter(Boolean)
                      .join(', ')
                  }
                  value={entry.items.join(', ')}
                  onChange={(v) =>
                    f(
                      {
                        items: v
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean),
                      },
                      'items',
                    )
                  }
                />
              </div>
            )}
          </fieldset>
          {!isList && (
            <div>
              <p className="label">Points</p>
              <ol className="space-y-2">
                {entry.bullets.map((b, i) => (
                  <li key={b.id}>
                    <BlockEditor
                      block={b}
                      label={`Point ${i + 1} of ${entry.title}`}
                      onMove={(dir) => run((d) => moveBlock(d, b.id, dir))}
                      onRemove={() => run((d) => removeBlock(d, b.id))}
                    />
                  </li>
                ))}
              </ol>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled={entry.locked}
                  onClick={() =>
                    run(
                      (d) =>
                        addBullet(d as ResumeDocument, section.id, entry.id, entry.bullets.at(-1)?.id ?? null)
                          .doc,
                    )
                  }
                >
                  <Plus size={14} aria-hidden /> Add point
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={entry.locked}
                  onClick={() => run((d) => removeEntry(d as ResumeDocument, entry.id))}
                >
                  <Trash2 size={14} aria-hidden /> Remove entry
                </button>
              </div>
            </div>
          )}
          {isList && (
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={entry.locked}
              onClick={() => run((d) => removeEntry(d as ResumeDocument, entry.id))}
            >
              <Trash2 size={14} aria-hidden /> Remove group
            </button>
          )}
          {error && <InlineError>{error}</InlineError>}
        </div>
      )}
    </li>
  );
}

function SectionEditor({ section, index, count }: { section: ResumeSection; index: number; count: number }) {
  const { run, error } = useEdit();
  const [heading, setHeading] = useBufferedValue(section.label);
  return (
    <section
      aria-label={`Section ${section.label}`}
      className={`border-t-2 ${section.hidden ? 'border-line' : 'border-ink'} pt-2`}
    >
      <div className="flex items-center gap-1">
        <input
          aria-label="Section heading"
          className="flex-1 min-w-0 bg-transparent font-display text-[17px] font-semibold py-1 px-1 -mx-1 rounded-sm hover:bg-canvas focus:bg-surface focus:outline-2 focus:outline-accent"
          value={heading}
          readOnly={section.locked}
          onChange={(e) => {
            setHeading(e.target.value);
            if (e.target.value.trim())
              run((d) => renameSection(d as ResumeDocument, section.id, e.target.value), `s:${section.id}`);
          }}
        />
        <IconBtn
          label={section.hidden ? 'Show section' : 'Hide section'}
          onClick={() => run((d) => toggleSectionHidden(d as ResumeDocument, section.id))}
        >
          {section.hidden ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
        </IconBtn>
        <IconBtn
          label={section.locked ? 'Unlock section' : 'Lock section'}
          onClick={() => run((d) => setLocked(d, { kind: 'section', id: section.id }, !section.locked))}
        >
          {section.locked ? <Lock size={14} aria-hidden /> : <LockOpen size={14} aria-hidden />}
        </IconBtn>
        <IconBtn
          label="Move section up"
          disabled={index === 0}
          onClick={() => run((d) => moveSection(d as ResumeDocument, section.id, 'up'))}
        >
          <ArrowUp size={14} aria-hidden />
        </IconBtn>
        <IconBtn
          label="Move section down"
          disabled={index === count - 1}
          onClick={() => run((d) => moveSection(d as ResumeDocument, section.id, 'down'))}
        >
          <ArrowDown size={14} aria-hidden />
        </IconBtn>
      </div>
      {section.hidden && <p className="text-xs text-muted pl-0.5">Hidden from the document and exports.</p>}
      <ul>
        {section.entries.map((e, i) => (
          <EntryEditor key={e.id} section={section} entry={e} index={i} count={section.entries.length} />
        ))}
      </ul>
      <div className="flex gap-2 pt-1 pb-3">
        <button
          type="button"
          className="btn btn-ghost btn-sm text-accent"
          disabled={section.locked}
          onClick={() =>
            run(
              (d) =>
                addEntry(
                  d as ResumeDocument,
                  section.id,
                  ENTRY_KIND_FOR[section.kind],
                  section.entries.at(-1)?.id ?? null,
                ).doc,
            )
          }
        >
          <Plus size={14} aria-hidden /> Add {section.kind === 'skills' ? 'skill group' : 'entry'}
        </button>
        {section.entries.length === 0 && (
          <button
            type="button"
            className="btn btn-ghost btn-sm text-danger"
            disabled={section.locked}
            onClick={() => run((d) => removeSection(d as ResumeDocument, section.id))}
          >
            <Trash2 size={14} aria-hidden /> Remove section
          </button>
        )}
      </div>
      {error && <InlineError>{error}</InlineError>}
    </section>
  );
}

function HeaderEditor({ doc }: { doc: ResumeDocument | LetterDocument }) {
  const { run, error } = useEdit();
  const h = doc.kind === 'resume' ? doc.header : doc.sender;
  const [open, setOpen] = useState(false);
  return (
    <div className="border-b hairline pb-3">
      <button
        type="button"
        className="flex w-full items-center gap-2 py-1 text-left"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <ChevronRight
          size={15}
          className={`text-muted transition-transform ${open ? 'rotate-90' : ''}`}
          aria-hidden
        />
        <span className="min-w-0">
          <span className="block font-display text-[18px] font-semibold truncate">{h.fullName}</span>
          <span className="block text-xs text-muted truncate">
            {[h.email, h.phone, h.location].filter(Boolean).join(' · ') || 'Contact details'}
          </span>
        </span>
      </button>
      {open && (
        <div className="grid gap-3 pt-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <TextField
              label="Full name"
              value={h.fullName}
              onChange={(v) => run((d) => updateHeader(d, { fullName: v || ' ' }), 'h:name')}
            />
          </div>
          <TextField
            label="Email"
            type="email"
            value={h.email ?? ''}
            onChange={(v) => run((d) => updateHeader(d, { email: v || undefined }), 'h:email')}
          />
          <TextField
            label="Phone"
            value={h.phone ?? ''}
            onChange={(v) => run((d) => updateHeader(d, { phone: v || undefined }), 'h:phone')}
          />
          <div className="sm:col-span-2">
            <TextField
              label="Location"
              value={h.location ?? ''}
              onChange={(v) => run((d) => updateHeader(d, { location: v || undefined }), 'h:loc')}
            />
          </div>
          <div className="sm:col-span-2 space-y-2">
            <p className="label">Links</p>
            {h.links.map((l, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: links have no id; keying by the URL remounted the field on every keystroke and dropped focus
              <div key={`link-${i}`} className="flex gap-1.5">
                <input
                  aria-label={`Link ${i + 1} label`}
                  className="field !w-[40%]"
                  value={l.label}
                  onChange={(e) =>
                    run(
                      (d) =>
                        updateHeader(d, {
                          links: h.links.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)),
                        }),
                      `h:l${i}`,
                    )
                  }
                />
                <input
                  aria-label={`Link ${i + 1} URL`}
                  className="field"
                  value={l.url}
                  onChange={(e) =>
                    run(
                      (d) =>
                        updateHeader(d, {
                          links: h.links.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)),
                        }),
                      `h:u${i}`,
                    )
                  }
                />
                <IconBtn
                  label="Remove link"
                  onClick={() => run((d) => updateHeader(d, { links: h.links.filter((_, j) => j !== i) }))}
                >
                  <Trash2 size={14} aria-hidden />
                </IconBtn>
              </div>
            ))}
            {h.links.length < 8 && (
              <button
                type="button"
                className="btn btn-ghost btn-sm text-accent"
                onClick={() =>
                  run((d) => updateHeader(d, { links: [...h.links, { label: 'Website', url: 'https://' }] }))
                }
              >
                <Plus size={14} aria-hidden /> Add link
              </button>
            )}
          </div>
        </div>
      )}
      {error && <InlineError>{error}</InlineError>}
    </div>
  );
}

const ADDABLE: { kind: SectionKind; label: string }[] = [
  { kind: 'experience', label: 'Experience' },
  { kind: 'projects', label: 'Projects' },
  { kind: 'skills', label: 'Skills' },
  { kind: 'education', label: 'Education' },
  { kind: 'certifications', label: 'Certifications' },
  { kind: 'languages', label: 'Languages' },
  { kind: 'publications', label: 'Publications' },
  { kind: 'custom', label: 'Custom section' },
];

function ResumeOutline({ doc }: { doc: ResumeDocument }) {
  const { run, error } = useEdit();
  const sections = [...doc.sections].sort((a, b) => a.order - b.order);
  return (
    <div className="space-y-5">
      <HeaderEditor doc={doc} />
      <div>
        <p className="label">Headline (a target headline, not a job title)</p>
        {doc.headline ? (
          <BlockEditor
            block={doc.headline}
            label="Headline"
            multiline={false}
            onRemove={() => run((d) => removeBlock(d, doc.headline!.id))}
          />
        ) : (
          <button
            type="button"
            className="btn btn-ghost btn-sm text-accent"
            onClick={() =>
              run((d) => ({
                ...(d as ResumeDocument),
                headline: {
                  id: `hl-${crypto.randomUUID().slice(0, 8)}`,
                  kind: 'heading',
                  text: '',
                  claimIds: [],
                  requirementIds: [],
                  locked: false,
                },
              }))
            }
          >
            <Plus size={14} aria-hidden /> Add headline
          </button>
        )}
      </div>
      <div>
        <p className="label">Summary</p>
        <div className="space-y-2">
          {doc.summary.map((b, i) => (
            <BlockEditor
              key={b.id}
              block={b}
              label={`Summary paragraph ${i + 1}`}
              onMove={(dir) => run((d) => moveBlock(d, b.id, dir))}
              onRemove={() => run((d) => removeBlock(d, b.id))}
            />
          ))}
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm text-accent mt-1"
          onClick={() =>
            run(
              (d) =>
                addBlock(
                  d,
                  { area: 'summary' },
                  { afterBlockId: doc.summary.at(-1)?.id ?? null, kind: 'paragraph' },
                ).doc,
            )
          }
        >
          <Plus size={14} aria-hidden /> Add summary paragraph
        </button>
      </div>
      {sections.map((s, i) => (
        <SectionEditor key={s.id} section={s} index={i} count={sections.length} />
      ))}
      <div className="border-t hairline pt-3">
        <label className="label" htmlFor="add-section">
          Add a section
        </label>
        <select
          id="add-section"
          className="field"
          value=""
          onChange={(e) => {
            const k = ADDABLE.find((a) => a.kind === e.target.value);
            if (k) run((d) => addSection(d as ResumeDocument, k.kind, k.label).doc);
          }}
        >
          <option value="">Choose a section type…</option>
          {ADDABLE.map((a) => (
            <option key={a.kind} value={a.kind}>
              {a.label}
            </option>
          ))}
        </select>
      </div>
      {error && <InlineError>{error}</InlineError>}
    </div>
  );
}

function LetterOutline({ doc }: { doc: LetterDocument }) {
  const { run, error } = useEdit();
  const lf = (patch: Parameters<typeof updateLetterFields>[1], key: string) =>
    run((d) => updateLetterFields(d as LetterDocument, patch), key);
  return (
    <div className="space-y-4">
      <HeaderEditor doc={doc} />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          label="Recipient name (only if known)"
          value={doc.recipient.name ?? ''}
          onChange={(v) => lf({ recipient: { ...doc.recipient, name: v || undefined } }, 'r:n')}
        />
        <TextField
          label="Company"
          value={doc.recipient.company ?? ''}
          onChange={(v) => lf({ recipient: { ...doc.recipient, company: v || undefined } }, 'r:c')}
        />
        <TextField
          label="Date"
          value={doc.date ?? ''}
          onChange={(v) => lf({ date: v || undefined }, 'date')}
        />
        <TextField label="Salutation" value={doc.salutation} onChange={(v) => lf({ salutation: v }, 'sal')} />
      </div>
      <div>
        <p className="label">Body</p>
        <div className="space-y-2">
          {doc.body.map((b, i) => (
            <BlockEditor
              key={b.id}
              block={b}
              label={`Paragraph ${i + 1}`}
              onMove={(dir) => run((d) => moveBlock(d, b.id, dir))}
              onRemove={() => run((d) => removeBlock(d, b.id))}
            />
          ))}
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm text-accent mt-1"
          onClick={() =>
            run(
              (d) =>
                addBlock(
                  d,
                  { area: 'letter_body' },
                  { afterBlockId: doc.body.at(-1)?.id ?? null, kind: 'paragraph' },
                ).doc,
            )
          }
        >
          <Plus size={14} aria-hidden /> Add paragraph
        </button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Closing" value={doc.closing} onChange={(v) => lf({ closing: v }, 'close')} />
        <TextField label="Signature" value={doc.signature} onChange={(v) => lf({ signature: v }, 'sig')} />
      </div>
      {error && <InlineError>{error}</InlineError>}
    </div>
  );
}

export function Outline() {
  const doc = useEditor((s) => s.doc);
  if (!doc) return null;
  return doc.kind === 'resume' ? <ResumeOutline doc={doc} /> : <LetterOutline doc={doc} />;
}
