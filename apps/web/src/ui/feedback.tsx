import { AlertTriangle, CircleCheck, Info, OctagonAlert } from 'lucide-react';
import type { ReactNode } from 'react';

export function InlineError({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <p id={id} role="alert" className="flex items-start gap-2 text-sm font-medium text-danger">
      <OctagonAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

const NOTE = {
  info: { Icon: Info, cls: 'notice-info', label: 'Note' },
  warning: { Icon: AlertTriangle, cls: 'notice-warning', label: 'Warning' },
  danger: { Icon: OctagonAlert, cls: 'notice-danger', label: 'Blocked' },
  success: { Icon: CircleCheck, cls: 'notice-success', label: 'Done' },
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
    info: 'text-accent',
    warning: 'text-warning',
    danger: 'text-danger',
    success: 'text-success',
  }[tone];
  return (
    <div className={`notice ${cls}`} role={tone === 'danger' ? 'alert' : undefined}>
      <Icon size={18} className={`mt-0.5 shrink-0 ${iconColor}`} aria-label={label} />
      <div className="min-w-0 text-sm">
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
    <div className="empty">
      {eyebrow && <p className="eyebrow mb-3">{eyebrow}</p>}
      <h3 className="section-title">{title}</h3>
      {children && <div className="mt-2 text-sm text-muted">{children}</div>}
      {action && <div className="mt-6 flex justify-center gap-2">{action}</div>}
    </div>
  );
}
