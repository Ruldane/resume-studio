import type { ReactNode } from 'react';

/**
 * The one page header of the desk: eyebrow (mono metadata), serif title, optional lede, actions on the right.
 * Every main page opens with it so titles share a size, a baseline and a left edge.
 */
export function PageHeader({
  eyebrow,
  title,
  lede,
  actions,
  children,
  titleId,
  rule = true,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  lede?: ReactNode;
  actions?: ReactNode;
  /** Extra content under the lede (facts, status controls). */
  children?: ReactNode;
  titleId?: string;
  /** Hairline under the header (off when a tab strip follows). */
  rule?: boolean;
}) {
  return (
    <header className={rule ? 'page-header' : 'page-header page-header-open'}>
      <div className="page-header-main">
        {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
        <h1 id={titleId} className="page-title">
          {title}
        </h1>
        {lede ? <p className="page-lede">{lede}</p> : null}
        {children}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </header>
  );
}
