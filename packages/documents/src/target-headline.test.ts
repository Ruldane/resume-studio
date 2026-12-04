import { buildDemoResume as demoResume } from '@resume-studio/test-fixtures';
import { describe, expect, it } from 'vitest';
import { targetHeadlineText, withTargetHeadline } from './create';

describe('target headline', () => {
  it('names the role and the company of the offer', () => {
    expect(targetHeadlineText('Applied AI Engineer', 'Lumenvale Analytics')).toBe(
      'Application for Applied AI Engineer at Lumenvale Analytics',
    );
    expect(targetHeadlineText('  Data Engineer ', null)).toBe('Application for Data Engineer');
    expect(targetHeadlineText('Data Engineer', '   ')).toBe('Application for Data Engineer');
  });

  it('replaces the headline with a locked line that claims nothing, and leaves the rest alone', () => {
    const base = demoResume();
    const next = withTargetHeadline(base, 'Applied AI Engineer', 'Lumenvale Analytics');
    expect(next.headline).toEqual({
      id: base.headline?.id,
      kind: 'heading',
      text: 'Application for Applied AI Engineer at Lumenvale Analytics',
      claimIds: [],
      requirementIds: [],
      locked: true,
    });
    expect(next.summary).toEqual(base.summary);
    expect(next.sections).toEqual(base.sections);
    expect(base.headline?.text).not.toMatch(/^Application for/);
  });

  it('adds the line when the resume has no headline', () => {
    const base = { ...demoResume(), headline: null };
    const next = withTargetHeadline(base, 'Applied AI Engineer', 'Lumenvale Analytics');
    expect(next.headline?.text).toBe('Application for Applied AI Engineer at Lumenvale Analytics');
    expect(next.headline?.locked).toBe(true);
  });
});
