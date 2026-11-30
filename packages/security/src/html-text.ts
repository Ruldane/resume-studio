/**
 * Converts untrusted HTML (job pages) to readable plain text without a DOM. Linear-time tokenizer:
 * - drops script/style/template/noscript/svg/iframe/forms, nav/footer/aside, site <header> outside main/article,
 *   comments, and elements marked hidden / aria-hidden / display:none (common prompt-injection hiding spots);
 * - keeps headings as "# Heading" lines and list items as "- item" lines, block elements as line breaks;
 * - decodes HTML entities; extracts <title>.
 * Output is plain text and must still be treated as untrusted content.
 */

export interface ReadableText {
  title: string | undefined;
  text: string;
}

const RAW_TEXT = new Set([
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
  'noscript',
  'iframe',
  'noembed',
  'noframes',
]);
const SKIP = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'math',
  'iframe',
  'object',
  'embed',
  'canvas',
  'audio',
  'video',
  'nav',
  'footer',
  'aside',
  'form',
  'button',
  'select',
  'textarea',
  'dialog',
]);
const VOID = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);
const BLOCK = new Set([
  'address',
  'article',
  'blockquote',
  'body',
  'dd',
  'details',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'header',
  'hr',
  'html',
  'main',
  'pre',
  'section',
  'summary',
  'tr',
  'caption',
]);
const PARAGRAPH = new Set(['p', 'ul', 'ol', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
  laquo: '«',
  raquo: '»',
  lsquo: '‘',
  rsquo: '’',
  sbquo: '‚',
  ldquo: '“',
  rdquo: '”',
  bdquo: '„',
  bull: '•',
  middot: '·',
  times: '×',
  divide: '÷',
  deg: '°',
  plusmn: '±',
  sect: '§',
  para: '¶',
  shy: '',
  zwj: '',
  zwnj: '',
  iexcl: '¡',
  iquest: '¿',
  rarr: '→',
  larr: '←',
  harr: '↔',
  check: '✓',
  agrave: 'à',
  aacute: 'á',
  acirc: 'â',
  auml: 'ä',
  atilde: 'ã',
  aring: 'å',
  aelig: 'æ',
  ccedil: 'ç',
  egrave: 'è',
  eacute: 'é',
  ecirc: 'ê',
  euml: 'ë',
  igrave: 'ì',
  iacute: 'í',
  icirc: 'î',
  iuml: 'ï',
  ntilde: 'ñ',
  ograve: 'ò',
  oacute: 'ó',
  ocirc: 'ô',
  ouml: 'ö',
  otilde: 'õ',
  oslash: 'ø',
  ugrave: 'ù',
  uacute: 'ú',
  ucirc: 'û',
  uuml: 'ü',
  yacute: 'ý',
  yuml: 'ÿ',
  szlig: 'ß',
  Agrave: 'À',
  Aacute: 'Á',
  Acirc: 'Â',
  Auml: 'Ä',
  Aring: 'Å',
  AElig: 'Æ',
  Ccedil: 'Ç',
  Egrave: 'È',
  Eacute: 'É',
  Ecirc: 'Ê',
  Iacute: 'Í',
  Ntilde: 'Ñ',
  Oacute: 'Ó',
  Ouml: 'Ö',
  Oslash: 'Ø',
  Uacute: 'Ú',
  Uuml: 'Ü',
};

/** Decodes named (common set), decimal and hex character references in a single pass. */
export function decodeHtmlEntities(input: string): string {
  return input.replace(
    /&(#[0-9]{1,8}|#[xX][0-9a-fA-F]{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/g,
    (m, body: string) => {
      if (body[0] === '#') {
        const cp =
          body[1] === 'x' || body[1] === 'X'
            ? Number.parseInt(body.slice(2), 16)
            : Number.parseInt(body.slice(1), 10);
        if (!Number.isFinite(cp) || cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '�';
        return String.fromCodePoint(cp);
      }
      return Object.hasOwn(NAMED, body) ? NAMED[body]! : m;
    },
  );
}

interface Tag {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  attrs: Map<string, string>;
  end: number; // index just after '>'
}

/** Parses a tag starting at html[start] === '<'. Returns null when it is not a tag (literal "<"). */
function parseTag(html: string, start: number): Tag | null {
  let i = start + 1;
  let closing = false;
  if (html[i] === '/') {
    closing = true;
    i++;
  }
  const nameStart = i;
  const first = html.charCodeAt(i);
  const isAlpha = (first >= 65 && first <= 90) || (first >= 97 && first <= 122);
  if (!isAlpha) return null;
  while (i < html.length && !/[\s/>]/.test(html[i]!)) i++;
  const name = html.slice(nameStart, i).toLowerCase();
  const attrs = new Map<string, string>();
  let selfClosing = false;
  // Attribute loop (quote-aware so '>' inside quoted values does not end the tag).
  while (i < html.length) {
    const c = html[i]!;
    if (c === '>') {
      return { name, closing, selfClosing, attrs, end: i + 1 };
    }
    if (c === '/') {
      selfClosing = html[i + 1] === '>';
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const an = i;
    while (i < html.length && !/[\s/>=]/.test(html[i]!)) i++;
    const attrName = html.slice(an, i).toLowerCase();
    while (i < html.length && /\s/.test(html[i]!)) i++;
    let value = '';
    if (html[i] === '=') {
      i++;
      while (i < html.length && /\s/.test(html[i]!)) i++;
      const q = html[i];
      if (q === '"' || q === "'") {
        const close = html.indexOf(q, i + 1);
        const stop = close < 0 ? html.length : close;
        value = html.slice(i + 1, stop);
        i = stop + 1;
      } else {
        const vs = i;
        while (i < html.length && !/[\s>]/.test(html[i]!)) i++;
        value = html.slice(vs, i);
      }
    }
    if (attrName && !attrs.has(attrName)) attrs.set(attrName, value);
  }
  return { name, closing, selfClosing, attrs, end: html.length };
}

function isHiddenByAttributes(attrs: Map<string, string>): boolean {
  if (attrs.has('hidden')) return true;
  if ((attrs.get('aria-hidden') ?? '').trim().toLowerCase() === 'true') return true;
  const style = (attrs.get('style') ?? '').toLowerCase().replace(/\s+/g, '');
  return /display:none|visibility:hidden|font-size:0(?![.\d])|opacity:0(?![.\d])/.test(style);
}

/** Finds the end of a raw-text element: the index of "</name" (case-insensitive) followed by space, "/" or ">". */
function findRawTextEnd(lower: string, from: number, name: string): number {
  const needle = `</${name}`;
  let idx = lower.indexOf(needle, from);
  while (idx >= 0) {
    const after = lower[idx + needle.length];
    if (after === undefined || after === '>' || after === '/' || /\s/.test(after)) return idx;
    idx = lower.indexOf(needle, idx + 1);
  }
  return -1;
}

export function htmlToReadableText(html: string): ReadableText {
  if (typeof html !== 'string' || html.length === 0) return { title: undefined, text: '' };
  const lower = html.toLowerCase();
  const out: string[] = [];
  let title: string | undefined;

  // Elements whose subtree is dropped: a stack of open element names (only maintained while skipping).
  const skipStack: string[] = [];
  const skipCounts = new Map<string, number>();
  let contentDepth = 0; // open <main>/<article> count, to keep article headers.

  const pushSkip = (name: string) => {
    skipStack.push(name);
    skipCounts.set(name, (skipCounts.get(name) ?? 0) + 1);
  };
  const popSkipTo = (name: string) => {
    if (!skipCounts.get(name)) return;
    while (skipStack.length > 0) {
      const top = skipStack.pop()!;
      skipCounts.set(top, skipCounts.get(top)! - 1);
      if (top === name) break;
    }
  };

  const emitText = (raw: string) => {
    if (skipStack.length > 0 || raw.length === 0) return;
    out.push(decodeHtmlEntities(raw).replace(/\s+/g, ' '));
  };

  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      emitText(html.slice(i));
      break;
    }
    if (lt > i) emitText(html.slice(i, lt));
    i = lt;

    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html[i + 1] === '!' || html[i + 1] === '?') {
      const end = html.indexOf('>', i + 2);
      i = end < 0 ? html.length : end + 1;
      continue;
    }
    const tag = parseTag(html, i);
    if (!tag) {
      emitText('<');
      i++;
      continue;
    }
    i = tag.end;
    const { name } = tag;

    if (tag.closing) {
      if (skipStack.length > 0) {
        popSkipTo(name);
        continue;
      }
      if (name === 'main' || name === 'article') contentDepth = Math.max(0, contentDepth - 1);
      if (PARAGRAPH.has(name)) out.push('\n\n');
      else if (BLOCK.has(name) || name === 'li') out.push('\n');
      continue;
    }

    // Raw-text elements: content is not markup. Consume to the matching end tag regardless of skipping.
    if (RAW_TEXT.has(name) && !tag.selfClosing) {
      const end = findRawTextEnd(lower, i, name);
      const contentEnd = end < 0 ? html.length : end;
      const content = html.slice(i, contentEnd);
      if (end < 0) i = html.length;
      else {
        const gt = html.indexOf('>', end);
        i = gt < 0 ? html.length : gt + 1;
      }
      if (name === 'title' && skipStack.length === 0 && title === undefined) {
        const t = decodeHtmlEntities(content).replace(/\s+/g, ' ').trim();
        if (t) title = t;
      }
      continue;
    }

    const isVoid = VOID.has(name) || tag.selfClosing;
    if (skipStack.length > 0) {
      if (!isVoid) pushSkip(name);
      continue;
    }
    const siteHeader = name === 'header' && contentDepth === 0;
    if (SKIP.has(name) || siteHeader || isHiddenByAttributes(tag.attrs)) {
      if (!isVoid) pushSkip(name);
      continue;
    }
    if (name === 'main' || name === 'article') contentDepth++;

    if (name === 'br') out.push('\n');
    else if (/^h[1-6]$/.test(name)) out.push(`\n\n${'#'.repeat(Number(name[1]))} `);
    else if (name === 'li') out.push('\n- ');
    else if (name === 'td' || name === 'th') out.push(' ');
    else if (name === 'img') {
      const alt = tag.attrs.get('alt');
      if (alt) out.push(` ${decodeHtmlEntities(alt).replace(/\s+/g, ' ')} `);
    } else if (PARAGRAPH.has(name)) out.push('\n\n');
    else if (BLOCK.has(name)) out.push('\n');
  }

  const lines = out
    .join('')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .map((l) => (/^(#{1,6}|-)$/.test(l) ? '' : l));
  const text = lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title, text };
}
