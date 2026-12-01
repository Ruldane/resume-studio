import { describe, expect, it } from 'vitest';
import { shouldSyncCandidate, switchDestination } from './candidate-sync';

describe('shouldSyncCandidate', () => {
  const base = { viewedId: 'b', cookieId: 'a', knownIds: ['a', 'b'], alreadySynced: null };
  it('syncs when the viewed candidate differs from the cookie', () => {
    expect(shouldSyncCandidate(base)).toBe(true);
  });
  it('does nothing when they already match or the cookie is empty and matches', () => {
    expect(shouldSyncCandidate({ ...base, cookieId: 'b' })).toBe(false);
  });
  it('syncs when there is no cookie yet', () => {
    expect(shouldSyncCandidate({ ...base, cookieId: null })).toBe(true);
  });
  it('never writes the cookie for a candidate outside the user list', () => {
    expect(shouldSyncCandidate({ ...base, viewedId: 'x' })).toBe(false);
  });
  it('tries once per viewed candidate so it cannot loop', () => {
    expect(shouldSyncCandidate({ ...base, alreadySynced: 'b' })).toBe(false);
  });
});

describe('switchDestination', () => {
  it('stays when nothing candidate-bound is open or the same candidate is chosen', () => {
    expect(switchDestination({ pathname: '/desk', viewedId: null, newId: 'b' })).toBeNull();
    expect(switchDestination({ pathname: '/candidates/a/profile', viewedId: 'a', newId: 'a' })).toBeNull();
  });
  it('maps a candidate page to the same page of the other candidate', () => {
    expect(switchDestination({ pathname: '/candidates/a/profile', viewedId: 'a', newId: 'b' })).toBe(
      '/candidates/b/profile',
    );
    expect(switchDestination({ pathname: '/candidates/a', viewedId: 'a', newId: 'b' })).toBe('/candidates/b');
  });
  it('opens the Desk for pages that belong to the previous candidate', () => {
    expect(switchDestination({ pathname: '/applications/123', viewedId: 'a', newId: 'b' })).toBe('/desk');
    expect(switchDestination({ pathname: '/documents/9', viewedId: 'a', newId: 'b' })).toBe('/desk');
    expect(switchDestination({ pathname: '/companies/acme', viewedId: 'a', newId: 'b' })).toBe('/desk');
  });
  it('does not confuse an id prefix with another candidate id', () => {
    expect(switchDestination({ pathname: '/candidates/a1/profile', viewedId: 'a', newId: 'b' })).toBe(
      '/desk',
    );
  });
});
