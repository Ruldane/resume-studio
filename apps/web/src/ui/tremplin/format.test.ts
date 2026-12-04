import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api';
import {
  countGaps,
  describeSync,
  describeSyncSources,
  formFromLink,
  gapStatusMessage,
  isDirty,
  isUnavailable,
  planSave,
  safeExternalUrl,
  TREMPLIN_DEFAULTS,
  type TremplinLink,
} from './format';

const link: TremplinLink = {
  url: 'http://host.docker.internal:8000/mcp',
  hostHeader: '127.0.0.1:8000',
  appUrl: 'http://127.0.0.1:5173',
  tokenMask: 'tr_…a1b2',
  lastSyncAt: null,
  lastSync: null,
  lastError: null,
  configured: true,
};

describe('planSave', () => {
  it('prefills the documented defaults when there is no link', () => {
    expect(formFromLink(null)).toEqual({ ...TREMPLIN_DEFAULTS, token: '' });
  });

  it('requires a token for a first connection and sends everything', () => {
    const form = formFromLink(null);
    expect(planSave(form, null)).toMatchObject({ ok: false, reason: expect.stringContaining('token') });
    const r = planSave({ ...form, token: '  secret  ' }, null);
    expect(r).toEqual({ ok: true, payload: { ...TREMPLIN_DEFAULTS, token: 'secret' } });
  });

  it('never sends the token unless a new one was typed', () => {
    const form = { ...formFromLink(link), url: 'https://tremplin.example/mcp' };
    const r = planSave(form, link);
    expect(r).toEqual({ ok: true, payload: { url: 'https://tremplin.example/mcp' } });
    expect(JSON.stringify(r)).not.toContain('token');
  });

  it('sends nothing when nothing changed', () => {
    expect(planSave(formFromLink(link), link)).toEqual({ ok: false, reason: null });
  });

  it('rejects non-http URLs', () => {
    expect(planSave({ ...formFromLink(link), url: 'javascript:alert(1)' }, link)).toMatchObject({
      ok: false,
    });
    expect(planSave({ ...formFromLink(link), appUrl: 'not a url' }, link)).toMatchObject({ ok: false });
  });
});

describe('isDirty', () => {
  it('is true for a new link, and for a typed token on an existing one', () => {
    expect(isDirty(formFromLink(null), null)).toBe(true);
    expect(isDirty(formFromLink(link), link)).toBe(false);
    expect(isDirty({ ...formFromLink(link), token: 'x' }, link)).toBe(true);
  });
});

describe('sync wording', () => {
  const counts = {
    created: 3,
    linked: 5,
    skippedRejected: 0,
    items: { quiz: 2, study: 1, program: 0, skippedCv: 4 },
  };
  it('describes new, known and skipped resume-derived items', () => {
    expect(describeSync(counts)).toBe(
      '3 new proposed facts · 5 already known · 4 resume-derived items skipped',
    );
    expect(
      describeSync({ ...counts, created: 1, skippedRejected: 2, items: { ...counts.items, skippedCv: 1 } }),
    ).toBe(
      '1 new proposed fact · 5 already known · 1 resume-derived item skipped · 2 previously rejected, not proposed again',
    );
  });
  it('describes sources', () => {
    expect(describeSyncSources(counts.items)).toBe('2 quiz results · 1 study session · 0 programmes');
  });
});

describe('gap planning', () => {
  it('maps both statuses to the specified copy', () => {
    expect(gapStatusMessage('proposed')).toBe('Proposal waiting for your validation in Tremplin');
    expect(gapStatusMessage('gap_pending')).toBe(
      'Tremplin is still analysing this offer — open it in Tremplin to plan the gaps',
    );
  });
  it('counts only the requirements the backend plans (missing, partial, transferable)', () => {
    const rows = [
      'have_confirmed',
      'missing',
      'partial',
      'have_unconfirmed',
      'not_matched',
      'transferable',
    ].map((status) => ({ status }));
    expect(countGaps(rows)).toBe(3);
    expect(countGaps([])).toBe(0);
  });
});

describe('helpers', () => {
  it('treats a missing route as unavailable, not as an error', () => {
    expect(isUnavailable(new ApiError(404, 'not_found', 'nope'))).toBe(true);
    expect(isUnavailable(new ApiError(500, 'error', 'boom'))).toBe(false);
    expect(isUnavailable(new Error('x'))).toBe(false);
  });
  it('only allows http(s) external links', () => {
    expect(safeExternalUrl('http://127.0.0.1:5173/postings/1')).toBe('http://127.0.0.1:5173/postings/1');
    expect(safeExternalUrl('javascript:alert(1)')).toBeNull();
    expect(safeExternalUrl('')).toBeNull();
  });
});
