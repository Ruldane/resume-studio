'use client';

import * as Switch from '@radix-ui/react-switch';
import { Ban, CircleCheck, CircleDashed, Lock, ShieldAlert } from 'lucide-react';
import type { ReactNode } from 'react';

export type SkillStatus = 'enabled' | 'disabled' | 'quarantined' | 'archived';

const STAMP: Record<SkillStatus, { cls: string; Icon: typeof CircleCheck; label: string }> = {
  enabled: { cls: 'stamp-success', Icon: CircleCheck, label: 'Enabled' },
  disabled: { cls: 'stamp-muted', Icon: CircleDashed, label: 'Disabled' },
  quarantined: { cls: 'stamp-danger', Icon: ShieldAlert, label: 'Quarantined' },
  archived: { cls: 'stamp-muted', Icon: Ban, label: 'Archived' },
};

/** Status as an inked stamp: icon and text, never colour alone. */
export function StatusStamp({ status }: { status: SkillStatus }) {
  const { cls, Icon, label } = STAMP[status];
  return (
    <span className={`stamp ${cls}`}>
      <Icon size={12} aria-hidden /> {label}
    </span>
  );
}

export function MandatoryStamp() {
  return (
    <span className="stamp stamp-copper" title="Mandatory policy gate: always runs and cannot be disabled">
      <Lock size={12} aria-hidden /> Mandatory gate
    </span>
  );
}

export function Toggle({
  checked,
  onCheckedChange,
  label,
  disabled,
}: {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <span className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center">
      <Switch.Root
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        aria-label={label}
        className="relative h-[22px] w-[40px] shrink-0 rounded-full border border-line-strong bg-surface transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-accent data-[state=checked]:bg-accent"
      >
        <Switch.Thumb className="block size-4 translate-x-[2px] rounded-full bg-ink transition-transform data-[state=checked]:translate-x-[20px] data-[state=checked]:bg-accent-ink" />
      </Switch.Root>
    </span>
  );
}

export function Section({
  eyebrow,
  title,
  children,
  aside,
}: {
  eyebrow?: string;
  title: string;
  children: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <section className="sheet p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          {eyebrow && <p className="eyebrow">{eyebrow}</p>}
          <h2 className="font-display text-[18px] font-semibold leading-snug">{title}</h2>
        </div>
        {aside}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

export { formatDate, shortHash } from './format';

export interface Finding {
  severity: 'block' | 'warn' | 'info';
  code: string;
  category: string;
  message: string;
  evidence: string;
  path?: string;
  line?: number;
}

const SEVERITY: Record<Finding['severity'], { cls: string; label: string }> = {
  block: { cls: 'stamp-danger', label: 'Blocks' },
  warn: { cls: 'stamp-warning', label: 'Warning' },
  info: { cls: 'stamp-muted', label: 'Info' },
};

/** Audit findings with severity, message and the evidence line that triggered them. */
export function FindingList({ findings }: { findings: Finding[] }) {
  if (findings.length === 0) return <p className="text-sm text-muted">No findings.</p>;
  return (
    <ul className="space-y-3">
      {findings.map((f, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: findings have no stable id
        <li key={`${f.code}-${i}`} className="border-l-2 border-line-strong pl-3">
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <span className={`stamp ${SEVERITY[f.severity].cls}`}>{SEVERITY[f.severity].label}</span>
            <span className="font-mono text-xs text-muted">{f.code}</span>
          </p>
          <p className="mt-1 text-sm">{f.message}</p>
          {f.evidence && (
            <p className="mt-1 break-words rounded-sm bg-canvas px-2 py-1 font-mono text-xs">
              {f.evidence}
              {f.path && (
                <span className="text-muted">
                  {' '}
                  — {f.path}
                  {f.line ? `:${f.line}` : ''}
                </span>
              )}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}
