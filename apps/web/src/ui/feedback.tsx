import { AlertTriangle, CircleCheck, Info, OctagonAlert } from 'lucide-react';
import type { ReactNode } from 'react';

export function InlineError({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <p id={id} role="alert" className="flex items-start gap-2 text-sm text-danger">
      <OctagonAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

const NOTE = {
  info: { Icon: Info, cls: 'border-line text-ink', label: 'Note' },
  warning: { Icon: AlertTriangle, cls: 'border-warning/50 text-ink', label: 'Warning' },
  danger: { Icon: OctagonAlert, cls: 'border-danger/50 text-ink', label: 'Blocked' },
  success: { Icon: CircleCheck, cls: 'border-success/50 text-ink', label: 'Done' },
} as const;

export function Note({
  tone = 'info',
  title,
  children,
}: {
  tone?: keyof typeof NOTE;
  title?: string;
  children: ReactNode;
}) {
  const { Icon, cls, label } = NOTE[tone];
  const iconColor = {
    info: 'text-muted',
    warning: 'text-warning',
    danger: 'text-danger',
    success: 'text-success',
  }[tone];
  return (
    <div className={`flex gap-3 border-l-2 pl-3 py-1 ${cls}`} role={tone === 'danger' ? 'alert' : undefined}>
      <Icon size={17} className={`mt-0.5 shrink-0 ${iconColor}`} aria-label={label} />
      <div className="text-sm">
        {title && <p className="font-semibold">{title}</p>}
        <div className="text-muted">{children}</div>
      </div>
    </div>
  );
}

export function EmptyState({
  eyebrow,
  title,
  children,
  action,
}: {
  eyebrow?: string;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="py-14 px-6 text-center max-w-[520px] mx-auto">
      {eyebrow && <p className="eyebrow mb-3">{eyebrow}</p>}
      <h3 className="text-[22px] font-semibold">{title}</h3>
      {children && <div className="mt-2 text-sm text-muted">{children}</div>}
      {action && <div className="mt-6 flex justify-center gap-2">{action}</div>}
    </div>
  );
}
