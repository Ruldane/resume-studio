'use client';

import {
  applyDensity,
  applyTypographyPair,
  DENSITIES,
  matchDensity,
  matchTypographyPair,
  type SectionLayoutItem,
  TEMPLATE_CATALOG,
  TYPOGRAPHY_PAIRS,
  templateStyle,
} from '@resume-studio/documents';
import { DocumentFont, type ResumeStyle } from '@resume-studio/domain';
import { ArrowDown, ArrowUp, Eye, EyeOff, Layers } from 'lucide-react';

const FONT_LABEL: Record<DocumentFont, string> = {
  'source-serif-4': 'Source Serif 4',
  'source-sans-3': 'Source Sans 3',
  'ibm-plex-sans': 'IBM Plex Sans',
  'ibm-plex-serif': 'IBM Plex Serif',
};

function Range({
  label,
  unit,
  min,
  max,
  step,
  value,
  onChange,
  id,
}: {
  label: string;
  unit?: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (v: number) => void;
  id: string;
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <label className="label" htmlFor={id}>
          {label}
        </label>
        <span className="numeral text-xs text-muted">
          {Math.round(value * 100) / 100}
          {unit}
        </span>
      </div>
      <input
        id={id}
        type="range"
        className="h-6 w-full accent-[var(--color-accent)]"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="border-t hairline pt-4 first:border-t-0 first:pt-0">
      <legend className="eyebrow mb-2">{title}</legend>
      <div className="space-y-3">{children}</div>
    </fieldset>
  );
}

/** Tiny page sketch for a template swatch (decorative; the name and note carry the meaning). */
function Sketch({ two }: { two: boolean }) {
  return (
    <svg viewBox="0 0 40 52" className="h-14 w-11 shrink-0 text-ink" aria-hidden>
      <rect
        x=".5"
        y=".5"
        width="39"
        height="51"
        fill="var(--paper)"
        stroke="currentColor"
        strokeOpacity=".35"
      />
      <rect x="4" y="5" width="18" height="2.4" fill="currentColor" />
      {two ? (
        <>
          <rect x="3" y="12" width="9" height="36" fill="var(--accent)" fillOpacity=".12" />
          {[14, 19, 24, 29, 34, 39].map((y) => (
            <rect key={y} x="15" y={y} width="21" height="1.4" fill="currentColor" fillOpacity=".45" />
          ))}
        </>
      ) : (
        [13, 18, 23, 28, 33, 38, 43].map((y) => (
          <rect key={y} x="4" y={y} width="32" height="1.4" fill="currentColor" fillOpacity=".45" />
        ))
      )}
    </svg>
  );
}

export function StyleControls({
  style,
  onChange,
  layout,
  onLayout,
  sectionLabels,
  idPrefix = 'at',
}: {
  style: ResumeStyle;
  onChange: (s: ResumeStyle) => void;
  layout: SectionLayoutItem[] | null;
  onLayout: (l: SectionLayoutItem[]) => void;
  sectionLabels: Record<string, string>;
  idPrefix?: string;
}) {
  const set = (patch: Partial<ResumeStyle>) => onChange({ ...style, ...patch });
  const pair = matchTypographyPair(style);
  const density = matchDensity(style);
  const margin = (side: 'top' | 'right' | 'bottom' | 'left') => style.marginsMm[side];
  const move = (i: number, d: -1 | 1) => {
    if (!layout) return;
    const next = [...layout];
    const j = i + d;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j]!, next[i]!];
    onLayout(next);
  };

  return (
    <div className="space-y-5">
      <Group title="Template">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
          {TEMPLATE_CATALOG.map((t) => (
            <label
              key={t.id}
              className={`flex min-h-[44px] cursor-pointer gap-2.5 rounded-sm border p-2 transition-colors focus-within:outline focus-within:outline-2 focus-within:outline-accent ${style.templateId === t.id ? 'border-accent bg-accent/5' : 'hairline hover:bg-canvas'}`}
            >
              <input
                type="radio"
                name={`${idPrefix}-template`}
                className="sr-only"
                checked={style.templateId === t.id}
                onChange={() => onChange(templateStyle(style, t.id))}
              />
              <Sketch two={!t.singleColumn} />
              <span className="min-w-0">
                <span className="block text-sm font-semibold">{t.name}</span>
                <span className="block text-[11px] leading-snug text-muted">{t.tagline}</span>
                <span
                  className={`stamp mt-1 max-w-full whitespace-normal ${t.singleColumn ? 'stamp-muted' : 'stamp-copper'}`}
                  title={t.parseNote}
                >
                  {t.singleColumn ? 'Single column' : 'Two columns: parsing caution'}
                </span>
              </span>
            </label>
          ))}
        </div>
        <p className="text-xs text-muted">
          {TEMPLATE_CATALOG.find((t) => t.id === style.templateId)?.parseNote} A compatibility label appears
          only after the export check passes on the real file.
        </p>
      </Group>

      <Group title="Typography">
        <div
          role="radiogroup"
          aria-label="Typography pair"
          className="grid grid-cols-1 gap-1.5 sm:grid-cols-2"
        >
          {TYPOGRAPHY_PAIRS.map((p) => (
            <label
              key={p.id}
              className={`flex min-h-[44px] cursor-pointer items-center gap-2 rounded-sm border px-2.5 py-1.5 text-sm focus-within:outline focus-within:outline-2 focus-within:outline-accent ${pair === p.id ? 'border-accent bg-accent/5' : 'hairline hover:bg-canvas'}`}
            >
              <input
                type="radio"
                name={`${idPrefix}-pair`}
                className="sr-only"
                checked={pair === p.id}
                onChange={() => onChange(applyTypographyPair(style, p.id))}
              />
              <span className="min-w-0">
                <span className="block font-semibold">{p.name}</span>
                <span className="block text-[11px] text-muted">
                  {FONT_LABEL[p.heading]} / {FONT_LABEL[p.body]}
                </span>
              </span>
            </label>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3">
          {(['headingFont', 'bodyFont'] as const).map((k) => (
            <div key={k}>
              <label className="label" htmlFor={`${idPrefix}-${k}`}>
                {k === 'headingFont' ? 'Heading font' : 'Body font'}
              </label>
              <select
                id={`${idPrefix}-${k}`}
                className="field"
                value={style[k]}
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
      </Group>

      <Group title="Scale and spacing">
        <Range
          id={`${idPrefix}-size`}
          label="Body size"
          unit="pt"
          min={8}
          max={14}
          step={0.5}
          value={style.fontSizePt}
          onChange={(v) => set({ fontSizePt: v })}
        />
        <div role="radiogroup" aria-label="Density" className="grid grid-cols-3 gap-1.5">
          {DENSITIES.map((d) => (
            <label
              key={d.id}
              className={`flex min-h-[44px] cursor-pointer items-center justify-center rounded-sm border text-sm focus-within:outline focus-within:outline-2 focus-within:outline-accent ${density === d.id ? 'border-accent bg-accent/5 font-semibold' : 'hairline hover:bg-canvas'}`}
            >
              <input
                type="radio"
                name={`${idPrefix}-density`}
                className="sr-only"
                checked={density === d.id}
                onChange={() => onChange(applyDensity(style, d.id))}
              />
              {d.name}
            </label>
          ))}
        </div>
        <Range
          id={`${idPrefix}-lh`}
          label="Line height"
          min={1}
          max={1.8}
          step={0.02}
          value={style.lineHeight}
          onChange={(v) => set({ lineHeight: v })}
        />
        <Range
          id={`${idPrefix}-sec`}
          label="Section spacing"
          unit="mm"
          min={1}
          max={14}
          step={0.5}
          value={style.sectionSpacingMm}
          onChange={(v) => set({ sectionSpacingMm: v })}
        />
      </Group>

      <Group title="Page and margins">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor={`${idPrefix}-paper`}>
              Paper
            </label>
            <select
              id={`${idPrefix}-paper`}
              className="field"
              value={style.paper}
              onChange={(e) => set({ paper: e.target.value as ResumeStyle['paper'] })}
            >
              <option value="A4">A4</option>
              <option value="Letter">US Letter</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor={`${idPrefix}-accent`}>
              Accent
            </label>
            <div className="flex gap-1.5">
              <input
                id={`${idPrefix}-accent`}
                type="color"
                className="h-9 w-11 rounded-sm border hairline"
                value={style.accentColor}
                onChange={(e) => set({ accentColor: e.target.value.toUpperCase() })}
              />
              <input
                aria-label="Accent colour hex"
                className="field numeral"
                value={style.accentColor}
                onChange={(e) =>
                  /^#[0-9A-Fa-f]{6}$/.test(e.target.value) &&
                  set({ accentColor: e.target.value.toUpperCase() })
                }
              />
            </div>
          </div>
        </div>
        <Range
          id={`${idPrefix}-mx`}
          label="Side margins"
          unit="mm"
          min={8}
          max={40}
          step={1}
          value={margin('left')}
          onChange={(v) => set({ marginsMm: { ...style.marginsMm, left: v, right: v } })}
        />
        <Range
          id={`${idPrefix}-my`}
          label="Top and bottom margins"
          unit="mm"
          min={8}
          max={40}
          step={1}
          value={margin('top')}
          onChange={(v) => set({ marginsMm: { ...style.marginsMm, top: v, bottom: v } })}
        />
      </Group>

      <Group title="Header and headings">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor={`${idPrefix}-align`}>
              Header layout
            </label>
            <select
              id={`${idPrefix}-align`}
              className="field"
              value={style.headerAlign}
              onChange={(e) => set({ headerAlign: e.target.value as 'left' | 'center' })}
            >
              <option value="left">Left aligned</option>
              <option value="center">Centred</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor={`${idPrefix}-case`}>
              Heading case
            </label>
            <select
              id={`${idPrefix}-case`}
              className="field"
              value={style.headingCase}
              onChange={(e) => set({ headingCase: e.target.value as ResumeStyle['headingCase'] })}
            >
              <option value="upper">UPPERCASE</option>
              <option value="title">Title Case</option>
              <option value="small-caps">Small caps</option>
            </select>
          </div>
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
          <label className="flex min-h-[44px] items-center gap-2">
            <input type="checkbox" checked={style.rules} onChange={(e) => set({ rules: e.target.checked })} />
            Section rules
          </label>
          <label className="flex min-h-[44px] items-center gap-2">
            <input
              type="checkbox"
              checked={style.pageNumbers}
              onChange={(e) => set({ pageNumbers: e.target.checked })}
            />
            Page numbers
          </label>
        </div>
      </Group>

      {layout && (
        <Group title="Section order and visibility">
          <ol className="divide-y divide-line border-y hairline" aria-label="Sections in page order">
            {layout.map((l, i) => (
              <li key={l.id} className="flex items-center gap-1 py-1">
                <Layers size={14} className="shrink-0 text-muted" aria-hidden />
                <span
                  className={`min-w-0 flex-1 truncate text-sm ${l.hidden ? 'text-muted line-through' : ''}`}
                >
                  {sectionLabels[l.id] ?? 'Section'}
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon btn-sm"
                  aria-label={`Move ${sectionLabels[l.id] ?? 'section'} up`}
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                >
                  <ArrowUp size={14} aria-hidden />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon btn-sm"
                  aria-label={`Move ${sectionLabels[l.id] ?? 'section'} down`}
                  disabled={i === layout.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDown size={14} aria-hidden />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon btn-sm"
                  aria-pressed={l.hidden}
                  aria-label={`${l.hidden ? 'Show' : 'Hide'} ${sectionLabels[l.id] ?? 'section'}`}
                  onClick={() =>
                    onLayout(layout.map((x) => (x.id === l.id ? { ...x, hidden: !x.hidden } : x)))
                  }
                >
                  {l.hidden ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
                </button>
              </li>
            ))}
          </ol>
          <p className="text-xs text-muted">
            Hiding a section only leaves it out of the layout; its content stays in the document.
          </p>
        </Group>
      )}
    </div>
  );
}
