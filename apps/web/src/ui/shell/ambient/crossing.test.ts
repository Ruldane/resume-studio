import { describe, expect, it } from 'vitest';
import { startCrossing, stepCrossing, travelling } from './crossing';

const rule = { speed: [50, 50] as [number, number], wait: [3, 3] as [number, number] };
const half = () => 0.5;

describe('crossing', () => {
  it('waits, travels the whole path at its speed, then rests before the next pass', () => {
    const c = startCrossing(rule, half, 1);
    stepCrossing(c, 0.5, 200, rule, half);
    expect(travelling(c)).toBe(false);
    stepCrossing(c, 0.5, 200, rule, half);
    expect(travelling(c)).toBe(true);
    stepCrossing(c, 2, 200, rule, half);
    expect(c.at).toBe(100);
    stepCrossing(c, 2.5, 200, rule, half);
    expect(c).toMatchObject({ at: 0, wait: 3 });
    expect(travelling(c)).toBe(false);
  });

  it('picks the speed and the rest within the rule', () => {
    const wide = { speed: [10, 30] as [number, number], wait: [2, 6] as [number, number] };
    const c = startCrossing(wide, () => 1);
    expect(c.speed).toBe(30);
    stepCrossing(c, 10, 100, wide, () => 0);
    expect(c).toMatchObject({ speed: 10, wait: 2 });
  });
});
