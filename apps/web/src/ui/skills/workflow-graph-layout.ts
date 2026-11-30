import type { StepNode } from './workflow-editor';

export const NODE_W = 176;
export const NODE_H = 58;
export const COL = 230;
export const ROW = 86;
export const PAD = 24;

/** Longest-path layering: a step sits one column right of its deepest dependency. Cycles are cut defensively. */
export function layoutGraph(nodes: readonly StepNode[]) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const dep = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const n = byId.get(id);
    const d = n ? Math.max(-1, ...n.dependsOn.filter((x) => byId.has(x)).map(dep)) + 1 : 0;
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };
  const cols: string[][] = [];
  for (const n of nodes) {
    const d = dep(n.id);
    const col = cols[d] ?? [];
    cols[d] = col;
    col.push(n.id);
  }
  const pos = new Map<string, { x: number; y: number; col: number; row: number }>();
  for (const [col, ids] of cols.entries()) {
    for (const [row, id] of (ids ?? []).entries())
      pos.set(id, { x: PAD + col * COL, y: PAD + row * ROW, col, row });
  }
  const width = PAD * 2 + Math.max(1, cols.length) * COL - (COL - NODE_W);
  const height = PAD * 2 + Math.max(1, ...cols.map((c) => c?.length ?? 0)) * ROW - (ROW - NODE_H);
  return { pos, cols, width, height };
}

/** True when adding the edge `from -> to` (to depends on from) would create a cycle. */
export function wouldCycle(nodes: readonly StepNode[], from: string, to: string): boolean {
  if (from === to) return true;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const stack = [from];
  const seen = new Set<string>();
  while (stack.length) {
    const cur = stack.pop() as string;
    if (cur === to) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    stack.push(...(byId.get(cur)?.dependsOn ?? []));
  }
  return false;
}
