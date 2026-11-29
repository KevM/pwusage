import { describe, expect, it, vi } from 'vitest';
import { createRatePlanClient, type FetchLike } from './rate-plan-client';
import type { TariffSelectionCommit } from './tariff-contract';

function respond(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function fetchReturning(status: number, body: unknown) {
  return vi.fn<FetchLike>(async () => respond(status, body));
}

const commit: TariffSelectionCommit = {
  scope: 'actual',
  candidate: { kind: 'public', label: 'abc' },
  effectiveFrom: '2025-01-01',
  effectiveTo: null,
  expectedReviewHash: 'hash-1',
  verifiedAgainstBill: false,
};

describe('rate plan client', () => {
  it('posts the exact request to the existing preview route with the session cookie', async () => {
    const fetchImpl = fetchReturning(200, { reviewHash: 'h' });
    const client = createRatePlanClient('site 1', fetchImpl);
    const { candidate, scope, effectiveFrom, effectiveTo } = commit;
    const result = await client.previewSelection({ candidate, scope, effectiveFrom, effectiveTo });
    expect(result).toEqual({ ok: true, data: { reviewHash: 'h' } });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('/api/site/site%201/tariffs/selection/preview');
    expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
    expect(JSON.parse(String(init?.body))).toEqual({ candidate, scope, effectiveFrom, effectiveTo });
  });

  it('returns a fresh review on a stale commit instead of retrying it', async () => {
    const fresh = { reviewHash: 'hash-2' };
    const fetchImpl = fetchReturning(409, { error: 'changed', code: 'REVIEW_STALE', refreshPath: '/x', preview: fresh });
    const result = await createRatePlanClient('s', fetchImpl).commitSelection(commit);
    expect(result).toEqual({ ok: false, stale: fresh });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('turns a 409 without a review, a validation error and a lost session into owner messages', async () => {
    expect(await createRatePlanClient('s', fetchReturning(409, { error: 'Choose a utility first.' })).commitSelection(commit)).toEqual({
      ok: false,
      status: 409,
      message: 'Choose a utility first.',
    });
    expect(
      await createRatePlanClient('s', fetchReturning(400, { error: 'Seasons must cover all 12 months without gaps' })).previewSelection(commit)
    ).toEqual({ ok: false, status: 400, message: 'Seasons must cover all 12 months without gaps' });
    expect(await createRatePlanClient('s', fetchReturning(401, { error: 'Unauthorized' })).commitSelection(commit)).toEqual({
      ok: false,
      status: 401,
      message: 'You no longer have access to this home. Sign in again to make changes.',
    });
  });

  it('reports a network failure without claiming a change', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await createRatePlanClient('s', fetchImpl).commitSelection(commit)).toEqual({
      ok: false,
      status: 0,
      message: "Couldn't reach PWUsage. Check your connection and try again.",
    });
  });

  it('sends only a country code and the owner source', async () => {
    const fetchImpl = fetchReturning(200, { version: 2 });
    await createRatePlanClient('s', fetchImpl).setCountry('US');
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('/api/site/s/rate-country');
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(String(init?.body))).toEqual({ countryCode: 'US', source: 'owner' });
  });

  it('asks for public plans in effect on the chosen start date', async () => {
    const fetchImpl = fetchReturning(200, { plans: [] });
    await createRatePlanClient('s', fetchImpl).loadPublicPlans('2024-03-01');
    expect(fetchImpl.mock.calls[0][0]).toBe('/api/site/s/utility/plans?effectiveDate=2024-03-01');
  });

  it('separates an unavailable Sync to Tesla from a failed check', async () => {
    const unavailable = await createRatePlanClient(
      's',
      fetchReturning(409, { error: 'unavailable', reason: 'no_difference', message: 'Tesla already has this plan.' })
    ).teslaSyncPreview();
    expect(unavailable).toEqual({ ok: false, unavailable: { reason: 'no_difference', message: 'Tesla already has this plan.' } });

    const failed = await createRatePlanClient('s', fetchReturning(500, { error: 'Could not preview Sync to Tesla.' })).teslaSyncPreview();
    expect(failed).toEqual({ ok: false, status: 500, message: 'Could not preview Sync to Tesla.' });
  });

  it.each([
    ['confirmed', { outcome: 'confirmed', timeline: { version: 2 } }],
    ['unconfirmed', { outcome: 'unconfirmed', message: "Sent to Tesla. It hasn't confirmed yet; PWUsage will check again." }],
    ['failed', { outcome: 'failed', message: "Sync to Tesla didn't finish. Try again in a moment." }],
  ])('passes the %s Sync to Tesla outcome through with the confirmed fingerprint', async (_name, body) => {
    const fetchImpl = fetchReturning(200, body);
    const result = await createRatePlanClient('s', fetchImpl).teslaSyncCommit('fp-1');
    expect(result).toEqual({ ok: true, data: body });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('/api/site/s/tariffs/tesla-sync');
    expect(JSON.parse(String(init?.body))).toEqual({ fingerprint: 'fp-1' });
  });
});
