/** Pure text helpers for the skill registry: line diff, SKILL.md serialisation and slugs. No I/O. */

export interface DiffLine {
  type: 'same' | 'add' | 'del';
  text: string;
}

const MAX_DIFF_CELLS = 4_000_000;

/** Line diff (common prefix/suffix trimmed, LCS on the middle). Very large inputs fall back to replace-all. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.replace(/\r\n?/g, '\n').split('\n');
  const b = after.replace(/\r\n?/g, '\n').split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: DiffLine[] = a.slice(0, start).map((text) => ({ type: 'same', text }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  if (midA.length * midB.length > MAX_DIFF_CELLS) {
    out.push(...midA.map((text): DiffLine => ({ type: 'del', text })));
    out.push(...midB.map((text): DiffLine => ({ type: 'add', text })));
  } else {
    const n = midA.length;
    const m = midB.length;
    const table: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i]![j] =
          midA[i] === midB[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        out.push({ type: 'same', text: midA[i]! });
        i++;
        j++;
      } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
        out.push({ type: 'del', text: midA[i++]! });
      } else {
        out.push({ type: 'add', text: midB[j++]! });
      }
    }
    while (i < n) out.push({ type: 'del', text: midA[i++]! });
    while (j < m) out.push({ type: 'add', text: midB[j++]! });
  }
  out.push(...a.slice(endA).map((text): DiffLine => ({ type: 'same', text })));
  return out;
}

export interface SkillFrontmatterInput {
  name: string;
  description: string;
  license?: string;
  compatibility?: string;
  allowedTools?: string[];
  metadata?: Record<string, string>;
}

/** Serialises the portable frontmatter keys. Strings are emitted as JSON scalars, which are valid YAML. */
export function buildSkillMarkdown(fm: SkillFrontmatterInput, body: string): string {
  const q = (v: string) => JSON.stringify(v);
  const lines = ['---', `name: ${fm.name}`, `description: ${q(fm.description)}`];
  if (fm.license) lines.push(`license: ${q(fm.license)}`);
  if (fm.compatibility) lines.push(`compatibility: ${q(fm.compatibility)}`);
  if (fm.allowedTools && fm.allowedTools.length > 0)
    lines.push(`allowed-tools: ${q(fm.allowedTools.join(' '))}`);
  const meta = Object.entries(fm.metadata ?? {});
  if (meta.length > 0) {
    lines.push('metadata:');
    for (const [k, v] of meta) lines.push(`  ${q(k)}: ${q(v)}`);
  }
  lines.push('---', '');
  return `${lines.join('\n')}\n${body.replace(/^\n+/, '')}`.replace(/\n*$/, '\n');
}

export function slugify(input: string, max = 64): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
}
