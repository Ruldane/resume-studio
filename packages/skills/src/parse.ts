import { parseDocument } from 'yaml';

export const MAX_FRONTMATTER_BYTES = 16 * 1024;

export type ParsedSkillMd =
  | { ok: true; frontmatter: Record<string, unknown>; body: string; frontmatterText: string }
  | { ok: false; errors: string[]; body: string };

/**
 * Splits a SKILL.md into YAML frontmatter and Markdown body. The YAML is parsed strictly: duplicate keys,
 * aliases (billion-laughs) and non-mapping documents are rejected, and the frontmatter is capped at 16 KiB.
 */
export function parseSkillMd(input: string): ParsedSkillMd {
  const text = input.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  if (!text.startsWith('---\n')) {
    return {
      ok: false,
      errors: ['SKILL.md must start with a YAML frontmatter block delimited by ---'],
      body: text,
    };
  }
  const rest = text.slice(4);
  const closing = /^---[ \t]*$/m.exec(rest);
  if (!closing) return { ok: false, errors: ['SKILL.md frontmatter is not closed with ---'], body: text };
  const frontmatterText = rest.slice(0, closing.index);
  const body = rest.slice(closing.index + closing[0].length).replace(/^\n/, '');
  if (new TextEncoder().encode(frontmatterText).byteLength > MAX_FRONTMATTER_BYTES) {
    return { ok: false, errors: [`Frontmatter exceeds ${MAX_FRONTMATTER_BYTES} bytes`], body };
  }
  if (frontmatterText.trim() === '') return { ok: false, errors: ['Frontmatter is empty'], body };
  const doc = parseDocument(frontmatterText, { uniqueKeys: true, strict: true, prettyErrors: false });
  if (doc.errors.length > 0) {
    return {
      ok: false,
      errors: doc.errors.map((e) => `Invalid YAML frontmatter: ${e.message.split('\n')[0]}`),
      body,
    };
  }
  let value: unknown;
  try {
    value = doc.toJS({ maxAliasCount: 0 });
  } catch (error) {
    return { ok: false, errors: [`Invalid YAML frontmatter: ${(error as Error).message}`], body };
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, errors: ['Frontmatter must be a YAML mapping'], body };
  }
  return { ok: true, frontmatter: value as Record<string, unknown>, body, frontmatterText };
}
