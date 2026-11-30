import type { Locale, PartialDate } from '@resume-studio/domain';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Formats a partial date without inventing precision. Fixed English month abbreviations are used instead of
 * Intl so output never depends on the host ICU data (determinism).
 */
export function formatPartialDate(d: PartialDate | undefined | null, locale: Locale): string | undefined {
  if (!d || d.precision === 'unknown' || d.year === undefined) return undefined;
  if (d.precision === 'year') return String(d.year);
  const month = d.month !== undefined ? MONTHS[d.month - 1] : undefined;
  if (!month) return String(d.year);
  if (d.precision === 'month' || d.day === undefined) return `${month} ${d.year}`;
  return locale === 'en-GB' ? `${d.day} ${month} ${d.year}` : `${month} ${d.day}, ${d.year}`;
}

/** `start – end`, `start – Present` for an open range (end === null), a single date when both ends are equal. */
export function formatDateRange(
  start: PartialDate | undefined,
  end: PartialDate | null | undefined,
  locale: Locale,
): string | undefined {
  const s = formatPartialDate(start, locale);
  const e = end === null ? 'Present' : formatPartialDate(end, locale);
  if (s && e) return s === e ? s : `${s} – ${e}`;
  if (s) return s;
  if (e && e !== 'Present') return e;
  return undefined;
}

const SAFE_HREF = /^(https?:|mailto:|tel:)/i;

/** Returns the URL when it uses an allowed scheme (http, https, mailto, tel); otherwise undefined. */
export function safeHref(url: string | undefined): string | undefined {
  if (!url || !SAFE_HREF.test(url.trim())) return undefined;
  try {
    const u = new URL(url.trim());
    if (!['http:', 'https:', 'mailto:', 'tel:'].includes(u.protocol)) return undefined;
    return url.trim();
  } catch {
    return undefined;
  }
}

/** A URL without scheme, `www.` or trailing slash, for display as selectable text. */
export function displayUrl(url: string): string {
  return url
    .trim()
    .replace(/^(https?:\/\/|mailto:|tel:)/i, '')
    .replace(/^www\./i, '')
    .replace(/\/+$/, '');
}

/**
 * Visible text for a contact link. A label that already looks like an address is shown as is; a generic label
 * ("Portfolio") is followed by the address so that the URL is readable on paper and by parsers.
 */
export function contactLinkText(label: string, url: string): string {
  const l = label.trim();
  if (!l) return displayUrl(url);
  if (/[.@/]/.test(l)) return l;
  return `${l}: ${displayUrl(url)}`;
}
