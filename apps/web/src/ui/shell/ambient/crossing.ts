/**
 * A crossing: something that travels from one edge to the other, rests off screen for a while, then comes back.
 * Pure and deterministic given its random source, so it is tested without WebGL.
 */
export interface Crossing {
  /** Distance travelled along the path, in pixels; negative while waiting off screen. */
  at: number;
  speed: number;
  /** Seconds left to wait before the next pass. */
  wait: number;
}

export interface CrossingRule {
  speed: [number, number];
  wait: [number, number];
}

export const between = ([lo, hi]: [number, number], r: number) => lo + (hi - lo) * r;

export function startCrossing(rule: CrossingRule, random: () => number, firstWait = 0): Crossing {
  return { at: 0, speed: between(rule.speed, random()), wait: firstWait };
}

/** Advances by `dt` seconds along a path `length` pixels long. Returns the same object, updated. */
export function stepCrossing(
  c: Crossing,
  dt: number,
  length: number,
  rule: CrossingRule,
  random: () => number,
) {
  if (c.wait > 0) {
    c.wait = Math.max(0, c.wait - dt);
    return c;
  }
  c.at += c.speed * dt;
  if (c.at > length) {
    c.at = 0;
    c.speed = between(rule.speed, random());
    c.wait = between(rule.wait, random());
  }
  return c;
}

/** True while the actor is on its way (drawn), false while it rests off screen. */
export const travelling = (c: Crossing) => c.wait === 0;
