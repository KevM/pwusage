import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  verifySiteAccess: vi.fn(),
  isCrossOriginRequest: vi.fn(),
  getSite: vi.fn(),
  runOnboardingStepForSite: vi.fn(),
  getUserHistoryRetryAfter: vi.fn(),
  getStoredHistorySummary: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: mocks.verifySiteAccess }));
vi.mock('@/lib/request-security', () => ({ isCrossOriginRequest: mocks.isCrossOriginRequest }));
vi.mock('@/lib/observability', () => ({
  observeRoute: (_name: string, fn: (req: NextRequest, ctx: unknown) => Promise<Response>) => fn,
  setLogContext: vi.fn(),
}));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class { getSite = mocks.getSite; } }));
vi.mock('@/lib/history-onboarding-service', () => ({
  runOnboardingStepForSite: mocks.runOnboardingStepForSite,
}));
vi.mock('@/lib/history-onboarding-repo', () => ({
  HistoryOnboardingRepo: class {
    getUserHistoryRetryAfter = mocks.getUserHistoryRetryAfter;
    getStoredHistorySummary = mocks.getStoredHistorySummary;
  },
}));

import { POST } from './route';

describe('/api/site/[id]/onboarding/step', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isCrossOriginRequest.mockReturnValue(false);
    mocks.verifySiteAccess.mockResolvedValue(true);
    mocks.getSite.mockResolvedValue({ id: 's1', user_id: 'u1', timezone: 'UTC' });
    mocks.getUserHistoryRetryAfter.mockResolvedValue(null);
    mocks.getStoredHistorySummary.mockResolvedValue(null);
  });

  it('returns 529 with Retry-After header when Tesla rate limit is hit', async () => {
    const retryAt = new Date(Date.now() + 120_000);
    mocks.runOnboardingStepForSite.mockResolvedValue({
      outcome: 'rate_limited',
      retryAfterSeconds: 120,
      retryAt,
      onboarding: null,
      layout: null,
    });

    const req = new NextRequest('http://localhost/api/site/s1/onboarding/step', { method: 'POST' });
    const res = await POST(req, { params: Promise.resolve({ id: 's1' }) });
    expect(res.status).toBe(529);
    expect(res.headers.get('Retry-After')).toBe('120');
  });

  it('returns 200 with presentation on advanced step', async () => {
    mocks.runOnboardingStepForSite.mockResolvedValue({
      outcome: 'advanced',
      onboarding: null,
      layout: null,
    });

    const req = new NextRequest('http://localhost/api/site/s1/onboarding/step', { method: 'POST' });
    const res = await POST(req, { params: Promise.resolve({ id: 's1' }) });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.outcome).toBe('advanced');
    expect(json.presentation).toBeDefined();
  });

  describe('iOS request shape (real cross-origin check)', () => {
    beforeEach(async () => {
      const actual = await vi.importActual<typeof import('@/lib/request-security')>('@/lib/request-security');
      mocks.isCrossOriginRequest.mockImplementation(actual.isCrossOriginRequest);
    });

    it('accepts POST with a JSON body and no Origin header', async () => {
      mocks.runOnboardingStepForSite.mockResolvedValue({ outcome: 'advanced', onboarding: null, layout: null });
      const req = new NextRequest('http://localhost/api/site/s1/onboarding/step', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const res = await POST(req, { params: Promise.resolve({ id: 's1' }) });
      expect(res.status).not.toBe(403);
      expect(res.status).toBe(200);
    });
  });
});
