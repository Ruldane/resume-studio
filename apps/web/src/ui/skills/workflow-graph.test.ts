import { describe, expect, it } from 'vitest';
import type { StepNode } from './workflow-editor';
import { layoutGraph, wouldCycle } from './workflow-graph-layout';

const node = (id: string, dependsOn: string[] = []): StepNode => ({
  id,
  kind: 'model',
  operation: 'free_text',
  skillVersionIds: [],
  dependsOn,
  inputMapping: {},
  timeoutMs: 60_000,
  maxAttempts: 1,
  optional: false,
  onFailure: 'stop',
});

describe('workflow graph layout', () => {
  const nodes = [node('a'), node('b', ['a']), node('c', ['a']), node('d', ['b', 'c'])];

  it('places independent steps in the same column and joins to the right of both branches', () => {
    const { pos } = layoutGraph(nodes);
    expect(pos.get('a')?.col).toBe(0);
    expect(pos.get('b')?.col).toBe(1);
    expect(pos.get('c')?.col).toBe(1);
    expect(pos.get('b')?.row).not.toBe(pos.get('c')?.row);
    expect(pos.get('d')?.col).toBe(2);
  });

  it('does not loop forever on a cyclic graph (the server rejects it, the editor still renders)', () => {
    const cyclic = [node('x', ['y']), node('y', ['x'])];
    expect(layoutGraph(cyclic).pos.size).toBe(2);
  });
});

describe('connection guard', () => {
  const nodes = [node('a'), node('b', ['a']), node('c', ['b'])];

  it('refuses edges that would create a cycle or a self dependency', () => {
    expect(wouldCycle(nodes, 'c', 'a')).toBe(true); // a would depend on c, which depends on a
    expect(wouldCycle(nodes, 'a', 'a')).toBe(true);
  });

  it('allows forward edges', () => {
    expect(wouldCycle(nodes, 'a', 'c')).toBe(false);
  });
});
