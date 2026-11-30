/**
 * Safe rich-text subset used in document blocks (§11.1): **bold**, _italic_ and [label](https://url).
 * Stored as text with this restricted inline markup; never raw HTML.
 */
export type InlineNode =
  | { type: 'text'; text: string }
  | { type: 'bold'; children: InlineNode[] }
  | { type: 'italic'; children: InlineNode[] }
  | { type: 'link'; href: string; children: InlineNode[] };

const SAFE_LINK = /^(https?:\/\/|mailto:|tel:)/i;
const ITALIC_OPENERS = new Set([' ', '\t', '\n', '(', '[', '"', "'"]);

export function parseInline(src: string): InlineNode[] {
  const out: InlineNode[] = [];
  let buf = '';
  let i = 0;
  const flush = () => {
    if (buf) out.push({ type: 'text', text: buf });
    buf = '';
  };
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '\\' && i + 1 < src.length) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '*' && src[i + 1] === '*') {
      const end = src.indexOf('**', i + 2);
      if (end > i + 2) {
        flush();
        out.push({ type: 'bold', children: parseInline(src.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if (ch === '_') {
      const end = src.indexOf('_', i + 1);
      const prev = i === 0 ? ' ' : src[i - 1]!;
      if (end > i + 1 && ITALIC_OPENERS.has(prev)) {
        flush();
        out.push({ type: 'italic', children: parseInline(src.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    if (ch === '[') {
      const m = /^\[([^\]]{1,300})\]\(([^)\s]{1,2048})\)/.exec(src.slice(i));
      if (m && SAFE_LINK.test(m[2]!)) {
        flush();
        out.push({ type: 'link', href: m[2]!, children: parseInline(m[1]!) });
        i += m[0].length;
        continue;
      }
    }
    buf += ch;
    i += 1;
  }
  flush();
  return out;
}

function walkPlain(nodes: InlineNode[]): string {
  return nodes.map((n) => (n.type === 'text' ? n.text : walkPlain(n.children))).join('');
}

/** Plain text with markup removed (used for exports, counts and parser comparisons). */
export function inlineToPlain(src: string): string {
  return walkPlain(parseInline(src));
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function walkHtml(nodes: InlineNode[]): string {
  return nodes
    .map((n) => {
      switch (n.type) {
        case 'text':
          return escapeHtml(n.text);
        case 'bold':
          return `<strong>${walkHtml(n.children)}</strong>`;
        case 'italic':
          return `<em>${walkHtml(n.children)}</em>`;
        case 'link':
          return `<a href="${escapeHtml(n.href)}">${walkHtml(n.children)}</a>`;
        default: {
          const unreachable: never = n;
          return unreachable;
        }
      }
    })
    .join('');
}

/** Escaped HTML for the inline subset. Only https/http/mailto/tel links survive. */
export function inlineToHtml(src: string): string {
  return walkHtml(parseInline(src));
}
