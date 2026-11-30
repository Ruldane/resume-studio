'use client';

import type { PartialDate } from '@resume-studio/domain';
import { type TextareaHTMLAttributes, useEffect, useId, useRef, useState } from 'react';

/** Textarea that grows with its content (no inner scrollbars while writing). */
export function GrowingText(props: TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: resize on value change
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [props.value]);
  return (
    <textarea
      ref={ref}
      rows={1}
      {...props}
      className={`field resize-none leading-[1.45] ${props.className ?? ''}`}
    />
  );
}

export function TextField({
  label,
  value,
  onChange,
  placeholder,
  type = 'text',
  maxLength,
  normalise,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  maxLength?: number;
  normalise?: (s: string) => string;
}) {
  const id = useId();
  const [local, setLocal] = useBufferedValue(value, normalise);
  return (
    <div>
      <label htmlFor={id} className="label">
        {label}
      </label>
      <input
        id={id}
        type={type}
        className="field"
        value={local}
        placeholder={placeholder}
        maxLength={maxLength}
        onChange={(e) => {
          setLocal(e.target.value);
          onChange(e.target.value);
        }}
      />
    </div>
  );
}

/**
 * Local buffer for inputs whose stored value is normalised (trimmed / split) on every keystroke, so the user
 * can still type a trailing space or comma. Re-syncs when the stored value changes from elsewhere (undo, restore).
 */
export function useBufferedValue(value: string, normalise: (s: string) => string = (s) => s.trim()) {
  const [local, setLocal] = useState(value);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only react to external value changes
  useEffect(() => {
    if (normalise(local) !== normalise(value)) setLocal(value);
  }, [value]);
  return [local, setLocal] as const;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Date input that keeps the precision the candidate actually knows: year only stays year only. */
export function DateField({
  label,
  value,
  onChange,
  allowPresent,
}: {
  label: string;
  value: PartialDate | null | undefined;
  onChange: (v: PartialDate | null | undefined) => void;
  allowPresent?: boolean;
}) {
  const id = useId();
  const mode =
    value === null
      ? 'present'
      : !value
        ? 'none'
        : value.precision === 'unknown'
          ? 'unknown'
          : value.precision === 'year'
            ? 'year'
            : 'month';
  const year = value && 'year' in value ? value.year : undefined;
  const month = value && 'month' in value ? value.month : undefined;
  const thisYear = new Date().getFullYear();

  const set = (m: string, y = year ?? thisYear, mo = month ?? 1) => {
    if (m === 'none') onChange(undefined);
    else if (m === 'present') onChange(null);
    else if (m === 'unknown') onChange({ precision: 'unknown' });
    else if (m === 'year') onChange({ precision: 'year', year: y });
    else onChange({ precision: 'month', year: y, month: mo });
  };

  return (
    <fieldset>
      <legend className="label">{label}</legend>
      <div className="flex gap-1.5">
        <select
          aria-label={`${label} precision`}
          className="field !w-auto"
          value={mode}
          onChange={(e) => set(e.target.value)}
        >
          <option value="none">Not set</option>
          <option value="month">Month + year</option>
          <option value="year">Year only</option>
          <option value="unknown">Unknown</option>
          {allowPresent && <option value="present">Present</option>}
        </select>
        {mode === 'month' && (
          <select
            id={`${id}-m`}
            aria-label={`${label} month`}
            className="field !w-auto"
            value={month}
            onChange={(e) => set('month', year, Number(e.target.value))}
          >
            {MONTHS.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </select>
        )}
        {(mode === 'month' || mode === 'year') && (
          <input
            aria-label={`${label} year`}
            type="number"
            min={1900}
            max={2200}
            className="field !w-[88px] numeral"
            value={year ?? ''}
            onChange={(e) => {
              const y = Number(e.target.value);
              if (y >= 1900 && y <= 2200) set(mode, y, month);
            }}
          />
        )}
      </div>
    </fieldset>
  );
}
